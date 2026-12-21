import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { yaml } from '../../src/core/formats/index.ts';
import { locate, mergeLayer } from '../../src/core/merge.ts';
import { pathKey, SourceIndex } from '../../src/core/positions.ts';
import { formatProblems } from '../../src/core/problems.ts';
import { resolveConfig } from '../../src/core/resolve.ts';
import { makeProject } from '../helpers.ts';

const merge = (baseText: string, layerText: string) => {
	const base = yaml.parse(baseText, 'app.config.yaml');
	const layer = yaml.parse(layerText, 'app.production.config.yaml');
	return mergeLayer(
		{ value: base.value, positions: locate('/x/app.config.yaml', base.positions) },
		{
			file: 'app.production.config.yaml',
			value: layer.value,
			positions: layer.positions,
			source: new SourceIndex(layerText),
		},
	);
};

describe('mergeLayer', () => {
	it('merges objects and replaces arrays and primitives', () => {
		const result = merge('db:\n  host: a\n  port: 1\ntags: [a, b, c]\n', 'db:\n  port: 2\ntags: [d]\n');
		expect(result.problems).toEqual([]);
		expect(result.value).toEqual({ db: { host: 'a', port: 2 }, tags: ['d'] });
		expect(result.positions.get(pathKey(['db', 'port']))?.file).toBe('app.production.config.yaml');
		expect(result.positions.get(pathKey(['db', 'host']))?.file).toBe('/x/app.config.yaml');
		expect(result.positions.get(pathKey(['tags', 0]))?.file).toBe('app.production.config.yaml');
		expect(result.positions.has(pathKey(['tags', 2]))).toBe(false);
	});

	it('reports a key the base does not have, on the key', () => {
		const result = merge('db:\n  host: a\n', 'db:\n  hots: b\n');
		expect(result.value).toEqual({ db: { host: 'a' } });
		expect(result.problems).toEqual([
			expect.objectContaining({
				file: 'app.production.config.yaml',
				code: 'unknown-key',
				line: 2,
				column: 3,
				length: 4,
				message: "'db.hots' is not in app.config.yaml; layers can only override existing keys",
			}),
		]);
	});

	it('reports a different type, on the value', () => {
		const result = merge('port: 1\ndb:\n  host: a\nlist: [1]\n', 'port: "1"\ndb: [x]\nlist: {a: 1}\n');
		expect(result.value).toEqual({ port: 1, db: { host: 'a' }, list: [1] });
		expect(result.problems.map((problem) => [problem.code, problem.line, problem.column, problem.message])).toEqual(
			[
				['type-mismatch', 1, 7, "Expected number at 'port' as in app.config.yaml, got string"],
				['type-mismatch', 2, 5, "Expected object at 'db' as in app.config.yaml, got array"],
				['type-mismatch', 3, 7, "Expected array at 'list' as in app.config.yaml, got object"],
			],
		);
	});
});

describe('resolveConfig', () => {
	it('layers files, reads .env and resolves placeholders', async () => {
		const root = await makeProject({
			'package.json': '{}',
			'.env': 'DB_HOST=from-env-file\nPORT=1000',
			'.env.production': 'PORT=2000',
			'app.config.yaml': 'port: ${PORT:-3000}\ndb:\n  host: ${DB_HOST}\n  pool: 5\nname: app\n',
			'app.production.config.yaml': 'db:\n  pool: 20\n',
			'app.local.config.yaml': 'name: local\n',
			'app.production.local.config.yaml': 'db:\n  host: ${DB_HOST}-local\n',
		});
		const result = resolveConfig(join(root, 'app.config.yaml'), {
			local: true,
			env: { NODE_ENV: 'production', DB_HOST: 'real' },
		});
		expect(result.problems).toEqual([]);
		expect(result.environment).toBe('production');
		expect(result.value).toEqual({ port: 2_000, db: { host: 'real-local', pool: 20 }, name: 'local' });
		expect(result.layers.map((layer) => layer.kind)).toEqual(['base', 'environment', 'local', 'environment-local']);
		expect(result.envFiles).toEqual([join(root, '.env'), join(root, '.env.production')]);
		expect(result.positions.get(pathKey(['db', 'pool']))?.file).toBe(join(root, 'app.production.config.yaml'));
		expect(result.positions.get(pathKey(['port']))?.file).toBe(join(root, 'app.config.yaml'));
	});

	it('merges the layers of a .config directory and reads .env files from the directory containing it', async () => {
		const root = await makeProject({
			'package.json': '{}',
			'.env': 'DB_HOST=root-host\nPORT=1000',
			'api/.env.production': 'PORT=2000',
			'api/.config/.env.production': 'PORT=9999',
			'api/.config/app.yaml': 'port: ${PORT:-3000}\ndb:\n  host: ${DB_HOST}\n  pool: 5\nname: app\n',
			'api/.config/app.production.yaml': 'db:\n  pool: 20\n',
			'.config/app.local.yaml': 'name: local\n',
		});
		const result = resolveConfig(join(root, 'api/.config/app.yaml'), {
			local: true,
			env: { NODE_ENV: 'production' },
		});
		expect(result.problems).toEqual([]);
		expect(result.value).toEqual({ port: 2_000, db: { host: 'root-host', pool: 20 }, name: 'local' });
		expect(result.layers.map((layer) => layer.file)).toEqual([
			join(root, 'api/.config/app.yaml'),
			join(root, 'api/.config/app.production.yaml'),
			join(root, '.config/app.local.yaml'),
		]);
		expect(result.envFiles).toEqual([join(root, '.env'), join(root, 'api/.env.production')]);
	});

	it('lets the environment option win over NODE_ENV', async () => {
		const root = await makeProject({
			'package.json': '{}',
			'app.config.toml': 'level = "info"\n',
			'app.test.config.toml': 'level = "debug"\n',
		});
		const result = resolveConfig(join(root, 'app.config.toml'), {
			env: { NODE_ENV: 'production' },
			environment: 'test',
		});
		expect(result.value).toEqual({ level: 'debug' });
	});

	it('collects every problem from every layer', async () => {
		const root = await makeProject({
			'package.json': '{}',
			'app.config.jsonc': '{ "port": 1, "url": "${URL:?URL must be set}" }',
			'app.production.config.jsonc': '{ "port": "x", "extra": true }',
		});
		const file = join(root, 'app.config.jsonc');
		const result = resolveConfig(file, { env: {}, environment: 'production' });
		expect(result.value).toEqual({ port: 1, url: '${URL:?URL must be set}' });
		expect(formatProblems(result.problems)).toBe(
			[
				`${join(root, 'app.production.config.jsonc')}:1:11 - Expected number at 'port' as in app.config.jsonc, got string (type-mismatch)`,
				`${join(root, 'app.production.config.jsonc')}:1:16 - 'extra' is not in app.config.jsonc; layers can only override existing keys (unknown-key)`,
				`${file}:1:22 - URL must be set (missing-variable)`,
			].join('\n'),
		);
	});

	it.each([
		['yaml', 'port: ${PORT:-3000}\nraw: ${PORT}\ntimeout: 30\n', 'timeout: ${TIMEOUT}\n', 10],
		['toml', 'port = "${PORT:-3000}"\nraw = "${PORT}"\ntimeout = 30\n', 'timeout = "${TIMEOUT}"\n', 12],
		['ini', 'port = ${PORT:-3000}\nraw = ${PORT}\ntimeout = 30\n', 'timeout = ${TIMEOUT}\n', 11],
	])(
		'types whole-value placeholders in %s by their default or the base key',
		async (extension, base, layer, column) => {
			const root = await makeProject({
				'package.json': '{}',
				[`app.config.${extension}`]: base,
				[`app.production.config.${extension}`]: layer,
			});
			const file = join(root, `app.config.${extension}`);
			const resolveWith = (env: Record<string, string>) =>
				resolveConfig(file, { env, environment: 'production' });

			const result = resolveWith({ PORT: '8080', TIMEOUT: '60' });
			expect(result.problems).toEqual([]);
			expect(result.value).toEqual({ port: 8_080, raw: '8080', timeout: 60 });

			expect(formatProblems(resolveWith({ PORT: 'abc', TIMEOUT: 'abc' }).problems)).toBe(
				[
					`${file}:1:${column - 3} - Expected number at 'port' from environment variable 'PORT' (placeholder-type)`,
					`${join(root, `app.production.config.${extension}`)}:1:${column} - Expected number at 'timeout' from environment variable 'TIMEOUT' (placeholder-type)`,
				].join('\n'),
			);
			expect(resolveWith({ PORT: '1' }).problems.map((problem) => problem.code)).toEqual(['missing-variable']);
		},
	);

	it('reports a missing base file', async () => {
		const root = await makeProject({ 'package.json': '{}' });
		const result = resolveConfig(join(root, 'app.config.json5'), { env: {} });
		expect(result.value).toBeUndefined();
		expect(result.problems).toEqual([expect.objectContaining({ code: 'file-not-found', line: 1, column: 1 })]);
	});

	it('reports a file it does not claim', () => {
		expect(resolveConfig('/tmp/app.json', { env: {} }).problems).toEqual([
			expect.objectContaining({ code: 'unsupported-file' }),
		]);
	});

	it('leaves the value undefined when the base file does not parse', async () => {
		const root = await makeProject({
			'package.json': '{}',
			'app.config.toml': 'a = \n',
			'app.local.config.toml': 'a = 1\n',
		});
		const result = resolveConfig(join(root, 'app.config.toml'), { env: {} });
		expect(result.value).toBeUndefined();
		expect(result.problems).toEqual([expect.objectContaining({ code: 'parse-error' })]);
		expect(result.layers).toHaveLength(2);
	});
});

describe('raw layers', () => {
	it('only resolves surviving values and reports syntax in shadowed ones', async () => {
		const root = await makeProject({
			'app.config.yaml': 'name: ${MISSING}\nport: ${OLD:-80}\nlist: ["${ABSENT}"]\nbad: ${9BAD}\n',
			'app.prod.config.yaml': 'name: fixed\nport: ${NEW}\nlist: []\nbad: valid\n',
		});
		const file = join(root, 'app.config.yaml');
		const result = resolveConfig(file, {
			env: { APP_ENV: 'prod', NODE_ENV: 'test', OLD: 'sentinel-secret', NEW: '9000' },
		});
		expect(result.value).toStrictEqual({ name: 'fixed', port: 9_000, list: [], bad: 'valid' });
		expect(result.problems).toMatchObject([{ file, code: 'invalid-placeholder', line: 4, column: 6 }]);
		expect(result.layers[1]?.value).toMatchObject({ port: '${NEW}' });
		expect(formatProblems(result.problems)).not.toContain('sentinel-secret');
	});

	it('samples the first layer to set a path, including in arrays and lenient additions', async () => {
		const root = await makeProject({
			'app.config.yaml': 'n: ${N:-0}\nlist: [true]\n',
			'app.dev.config.yaml': 'n: hello\nnewKey: ${OLD:-false}\n',
			'app.local.config.yaml': 'n: ${PORT}\nnewKey: ${ENABLED}\nlist: ["${ENABLED}"]\n',
		});
		const file = join(root, 'app.config.yaml');
		const options = { env: { APP_ENV: 'dev', PORT: '81', ENABLED: 'true' }, local: true };
		const strict = resolveConfig(file, options);
		expect(strict.problems.map((p) => p.code)).toEqual(['type-mismatch', 'unknown-key', 'unknown-key']);
		const result = resolveConfig(file, { ...options, strict: false });
		expect(result.problems).toEqual([]);
		expect(result.value).toStrictEqual({ n: 81, newKey: true, list: [true] });
		expect(result.positions.get(pathKey(['newKey']))?.file).toBe(join(root, 'app.local.config.yaml'));
	});

	it('checks placeholder kinds before literal replacements and permits kind changes in lenient mode', async () => {
		const root = await makeProject({
			'app.config.yaml': 'port: ${PORT:-80}\n',
			'app.local.config.yaml': 'port: off\nnew: {key: true}',
		});
		const file = join(root, 'app.config.yaml');
		expect(resolveConfig(file, { env: {} }).problems.map((p) => p.code)).toEqual(['type-mismatch', 'unknown-key']);
		const result = resolveConfig(file, { env: {}, strict: false });
		expect(result.problems).toEqual([]);
		expect(result.value).toEqual({ port: 'off', new: { key: true } });
	});

	it('uses explicit environment before APP_ENV and NODE_ENV and validates each selected name', async () => {
		const root = await makeProject({ 'app.config.yaml': 'name: base', 'app.qa-1_2.config.yaml': 'name: qa' });
		const file = join(root, 'app.config.yaml');
		expect(
			resolveConfig(file, { env: { APP_ENV: '../x', NODE_ENV: 'prod' }, environment: 'qa-1_2' }).value,
		).toEqual({ name: 'qa' });
		for (const bad of ['../../secret-sentinel', 'a/b', 'a\\b', 'x.y', 'x\n', '-qa', '_qa']) {
			for (const options of [
				{ environment: bad, env: {} },
				{ env: { APP_ENV: bad } },
				{ env: { NODE_ENV: bad } },
			]) {
				const result = resolveConfig(file, options);
				expect(result.problems).toMatchObject([{ code: 'invalid-environment' }]);
				expect(result.layers).toEqual([]);
				expect(result.envFiles).toEqual([]);
				expect(formatProblems(result.problems)).not.toContain('secret-sentinel');
			}
		}
	});

	it.each([
		[undefined, undefined, undefined, 'local'],
		['development', '', undefined, 'development-local'],
		['development', 'false', undefined, 'development'],
		[undefined, '1', undefined, 'base'],
		['production', undefined, undefined, 'base'],
		['local', undefined, undefined, 'base'],
		['production', '1', true, 'local'],
		['development', undefined, false, 'development'],
	] as const)('applies local policy for env %s, CI %s and local %s', async (environment, CI, local, name) => {
		const root = await makeProject({
			'app.config.yaml': 'name: base',
			'app.development.config.yaml': 'name: development',
			'app.local.config.yaml': 'name: local',
			'app.development.local.config.yaml': 'name: development-local',
		});
		const result = resolveConfig(join(root, 'app.config.yaml'), { env: { CI }, environment, local });
		expect(result.value).toEqual({ name });
	});

	it('applies mounted base and environment after locals and programmatic overrides last', async () => {
		const root = await makeProject({
			'.config/app.yaml': 'a: base\nb: base\nc: base\nport: 80',
			'.config/app.local.yaml': 'a: local\nb: local',
			'mount/app.yaml': 'a: mounted\nb: mounted\nport: ${MISSING}',
			'mount/app.dev.yaml': 'b: dev\nc: dev',
			'mount/app.local.yaml': 'a: bad',
		});
		const result = resolveConfig(join(root, '.config/app.yaml'), {
			environment: 'dev',
			local: true,
			env: { TYFIGO_CONFIG_DIR: 'missing', PORT: '9000' },
			dir: join(root, 'mount'),
			overrides: { c: 'program', port: '${PORT}' },
		});
		expect(result.problems).toEqual([]);
		expect(result.value).toEqual({ a: 'mounted', b: 'dev', c: 'program', port: 9_000 });
		expect(result.layers.map((l) => l.kind)).toEqual(['base', 'local', 'mounted', 'mounted-environment']);
	});

	it('supports a mounted-only base and reports a missing directory without printing it', async () => {
		const root = await makeProject({
			'mount/app.config.yaml': 'name: base',
			'mount/app.qa.config.yaml': 'name: qa',
		});
		const file = join(root, 'app.config.yaml');
		const result = resolveConfig(file, { env: { APP_ENV: 'qa', TYFIGO_CONFIG_DIR: join(root, 'mount') } });
		expect(result.problems).toEqual([]);
		expect(result.value).toEqual({ name: 'qa' });
		const missing = resolveConfig(file, { env: { TYFIGO_CONFIG_DIR: join(root, 'secret-sentinel') } });
		expect(missing.problems.map((p) => p.code)).toEqual(['config-dir-not-found', 'file-not-found']);
		expect(missing.problems[1]?.message).toBe(
			`Cannot find ${file}, or app.config.yaml in the mounted config directory`,
		);
		expect(formatProblems(missing.problems)).not.toContain('secret-sentinel');
	});

	it('applies packaged environment and local layers over a mounted-only base', async () => {
		const root = await makeProject({
			'app.production.config.yaml': 'name: packaged-production\nsize: packaged',
			'app.local.config.yaml': 'local: true',
			'mount/app.config.yaml': 'name: mounted\nsize: mounted\nlocal: false\ntier: mounted',
			'mount/app.production.config.yaml': 'size: mounted-production',
		});
		const file = join(root, 'app.config.yaml');
		const result = resolveConfig(file, {
			env: { APP_ENV: 'production', TYFIGO_CONFIG_DIR: join(root, 'mount') },
			local: true,
		});
		expect(result.problems).toEqual([]);
		expect(result.value).toEqual({
			name: 'packaged-production',
			size: 'mounted-production',
			local: true,
			tier: 'mounted',
		});
		expect(result.layers.map((layer) => layer.kind)).toEqual([
			'mounted',
			'environment',
			'local',
			'mounted-environment',
		]);
	});

	it('rejects oversized config and dotenv files before parsing', async () => {
		const huge = 'secret-sentinel'.repeat(80_000);
		const root = await makeProject({ 'app.config.yaml': huge, '.env': huge });
		const result = resolveConfig(join(root, 'app.config.yaml'), { env: {} });
		expect(result.problems).toMatchObject([
			{ code: 'file-too-large', file: join(root, 'app.config.yaml') },
			{ code: 'file-too-large', file: join(root, '.env') },
		]);
		expect(formatProblems(result.problems)).not.toContain('secret-sentinel');
	});
});
