import { chmod } from 'node:fs/promises';
import { join } from 'node:path';

import * as v from 'valibot';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { validationError } from './helpers.ts';

import { ConfigValidationError, loadConfig, loadConfigAsync, loadEnv, loadEnvAsync } from '../../src/index.ts';
import { resolveConfigModule } from '../../src/runtime/resolve.ts';
import { setConfigSource } from '../../src/runtime/source.ts';
import { makeProject } from '../helpers.ts';

import type { ConfigSource } from '../../src/index.ts';

const file = '/project/app.config.yaml';

const withSource = <T extends object>(value: T, positions: Record<string, readonly [number, number]>): T => {
	setConfigSource(value, {
		file,
		environment: undefined,
		layers: [file],
		envFiles: [],
		position: (path: readonly (string | number)[]) => {
			for (let depth = path.length; depth >= 0; depth--) {
				const position = positions[JSON.stringify(path.slice(0, depth))];
				if (position) return { file, line: position[0], column: position[1] };
			}
			return undefined;
		},
	});
	return value;
};

const schema = z.object({ server: z.object({ port: z.number().min(1), host: z.string() }) });

describe('loadConfig', () => {
	it('accepts a readonly, widened config import', () => {
		const imported: { readonly mode: string; readonly hosts: readonly string[] } = { mode: 'dev', hosts: [] };
		const config = loadConfig(imported, z.object({ mode: z.enum(['dev', 'prod']), hosts: z.array(z.string()) }));
		expectTypeOf(config).toEqualTypeOf<{ mode: 'dev' | 'prod'; hosts: string[] }>();
	});

	it('rejects a config whose types cannot match the schema', () => {
		// @ts-expect-error port must be a number
		expect(() => loadConfig({ server: { port: '80', host: 'a' } }, schema)).toThrow(ConfigValidationError);
	});

	it('adds file:line:column from a config import', () => {
		const config = withSource(
			{ server: { port: 0 } },
			{ '[]': [1, 1], '["server"]': [1, 1], '["server","port"]': [2, 9] },
		);
		const error = validationError(() => loadConfig(config as never, schema));
		expect(error.subject).toBe(`config ${file}`);
		expect(error.issues.map((issue) => issue.location)).toEqual([`${file}:2:9`, `${file}:1:1`]);
		expect(error.message).toBe(
			[
				`Invalid config ${file}:`,
				`  ${file}:2:9 - server.port: Too small: expected number to be >=1`,
				`  ${file}:1:1 - server.host: Invalid input: expected string, received undefined`,
			].join('\n'),
		);
	});

	it('locates issues in a real config import', async () => {
		const root = await makeProject({ 'app.config.yaml': 'server:\n  port: 0\n  host: a\n' });
		const config = resolveConfigModule(join(root, 'app.config.yaml'), { environment: 'test' });
		const error = validationError(() => loadConfig(config as never, schema));
		expect(error.issues[0]?.location).toBe(`${join(root, 'app.config.yaml')}:2:9`);
	});

	it('falls back to the file when no key has a position', () => {
		const config = withSource({ server: { port: 0, host: 'a' } }, {});
		expect(validationError(() => loadConfig(config, schema)).issues[0]?.location).toBe(file);
	});

	it('ignores a malformed source', () => {
		const config = { server: { port: 0, host: 'a' } };
		// Another copy of tyfigo shares the registry, so its sources are checked before use.
		setConfigSource(config, { file: 1 } as unknown as ConfigSource);
		const error = validationError(() => loadConfig(config, schema));
		expect(error.subject).toBe('config');
		expect(error.issues[0]?.location).toBeUndefined();
	});

	it('throws a TypeError for an async schema and validates it with loadConfigAsync', async () => {
		const unique = z.string().refine(async (value) => value !== 'taken');
		expect(() => loadConfig('free', unique)).toThrow(TypeError);
		await expect(loadConfigAsync('free', unique)).resolves.toBe('free');
		await expect(loadConfigAsync('taken', unique)).rejects.toBeInstanceOf(ConfigValidationError);
	});
});

describe('loadEnv', () => {
	it('layers .env files by the environment from NODE_ENV and searches up to the project root', async () => {
		const root = await makeProject({
			'package.json': '{}',
			'.env': 'A=env\nB=env',
			'.env.production': 'B=production',
			'packages/app/.env.local': 'C=local',
		});
		const env = loadEnv(z.object({ A: z.string(), B: z.string(), C: z.string(), NODE_ENV: z.string() }), {
			cwd: join(root, 'packages/app'),
			env: { NODE_ENV: 'production' },
		});
		expect(env).toEqual({ A: 'env', B: 'production', C: 'local', NODE_ENV: 'production' });
	});

	it('lets the real environment win and an option pick the environment', async () => {
		const cwd = await makeProject({ 'package.json': '{}', '.env.test': 'A=test\nB=test' });
		const env = loadEnv(z.object({ A: z.string(), B: z.string() }), {
			cwd,
			environment: 'test',
			env: { B: 'real' },
		});
		expect(env).toEqual({ A: 'test', B: 'real' });
	});

	it('reports an unreadable .env file with the schema issues', async () => {
		const cwd = await makeProject({ 'package.json': '{}', '.env': 'A=1' });
		await chmod(join(cwd, '.env'), 0o000);
		const error = validationError(() => loadEnv(z.object({ A: z.string() }), { cwd, env: {} }));
		expect(error.issues.map((issue) => [issue.path, issue.location])).toEqual([
			[[], `${join(cwd, '.env')}:1:1`],
			[['A'], undefined],
		]);
	});

	it('validates an async schema with loadEnvAsync', async () => {
		const cwd = await makeProject({ 'package.json': '{}', '.env': 'A=1' });
		const env = z.object({ A: z.string().refine(async (value) => value === '1') });
		expect(() => loadEnv(env, { cwd, env: {} })).toThrow(TypeError);
		await expect(loadEnvAsync(env, { cwd, env: {} })).resolves.toEqual({ A: '1' });
	});
});

describe('validation redaction', () => {
	const secret = 'secret-sentinel-000';
	const echo = z
		.string()
		.superRefine((value, context) =>
			context.addIssue({ code: 'custom', message: `invalid ${value} and ${value}` }),
		);

	it('redacts all substituted strings inside an issue and preserves the source location', async () => {
		const root = await makeProject({
			'.env': `TOKEN=${secret}`,
			'app.config.yaml': 'url: https://${USER}:${TOKEN}@example.org',
		});
		const file = join(root, 'app.config.yaml');
		const config = resolveConfigModule(file, { env: { USER: 'sentinel-user' } }) as { url: string };
		const schema = z.object({ url: echo });
		const error = validationError(() => loadConfig(config, schema));
		expect(error.issues).toEqual([
			{ path: ['url'], message: 'invalid [redacted] and [redacted]', location: `${file}:1:6` },
		]);
		expect(error.message).not.toContain(secret);
		expect(JSON.stringify(error)).not.toContain(secret);
		await expect(loadConfigAsync(config, schema)).rejects.toThrow(error.message);
	});

	it('redacts dotenv and real environment values in sync and async validation', async () => {
		const cwd = await makeProject({ '.env': `TOKEN=${secret}` });
		const schema = z.object({ TOKEN: echo, SHORT: echo });
		const options = { cwd, env: { SHORT: 'secret-sentinel' } };
		const error = validationError(() => loadEnv(schema, options));
		expect(error.issues.map((issue) => issue.message)).toEqual([
			'invalid [redacted] and [redacted]',
			'invalid [redacted] and [redacted]',
		]);
		expect(error.message).not.toContain(secret);
		await expect(loadEnvAsync(schema, options)).rejects.toThrow(error.message);
	});

	it('redacts every value when an issue path is nested or absent', () => {
		const longSecret = 'mysql://admin:s3cr3tpassw0rd@db/x';
		const shortSecret = 's3cr3t';
		const schema = z.object({ TOKEN: z.string(), OTHER: z.string() }).superRefine((value, context) => {
			context.addIssue({
				code: 'custom',
				path: ['nested', 'TOKEN'],
				message: `received ${value.TOKEN} and ${value.OTHER} and ${longSecret}`,
			});
		});
		const error = validationError(() =>
			loadEnv(schema, { env: { TOKEN: longSecret, OTHER: shortSecret }, envFiles: false }),
		);
		const message = error.issues[0]?.message ?? '';
		expect(message).not.toContain(longSecret);
		expect(message).not.toContain(shortSecret);
		expect(message).toContain('[redacted]');
	});

	it('redacts transformed and forwarded issue messages', () => {
		const secret = 'mysql://admin:s3cr3tpassw0rd@db/x';
		const schema = v.pipe(
			v.object({ TOKEN: v.string(), OTHER: v.string() }),
			v.transform((value) => ({ db: { url: value.TOKEN }, other: value.OTHER })),
			v.forward(
				v.check(
					() => false,
					(issue) => `forwarded ${String(issue.input.db.url)} ${issue.input.other}`,
				),
				['db', 'url'],
			),
		);
		const error = validationError(() => loadEnv(schema, { env: { TOKEN: secret, OTHER: 'x' }, envFiles: false }));
		expect(error.message).not.toContain(secret);
		expect(error.message).not.toContain('x');
	});
});

it('redacts only the values of the variables an issue is about, and short values only as whole words', () => {
	const schema = z.object({
		PORT: z
			.string()
			.refine(() => false, { error: (issue) => `expected 1 to 5 digits, received ${String(issue.input)}` }),
	});
	const error = validationError(() =>
		loadEnv(schema, { env: { PORT: 'x', SHLVL: '1', CI: 'true' }, envFiles: false }),
	);
	expect(error.issues.map((issue) => issue.message)).toEqual(['expected 1 to 5 digits, received [redacted]']);
});

it('sanitizes thrown and rejected validation messages', async () => {
	const options = { env: { TOKEN: 'tyfigo-sentinel' }, envFiles: false };
	const standard = {
		version: 1,
		vendor: 'test',
		validate: () => {
			throw new Error(`failed ${options.env.TOKEN}`);
		},
	} as const;
	expect(() => loadEnv({ '~standard': standard }, options)).toThrow('failed [redacted]');
	await expect(
		loadEnvAsync({ '~standard': { ...standard, validate: async () => standard.validate() } }, options),
	).rejects.toThrow('failed [redacted]');
});
