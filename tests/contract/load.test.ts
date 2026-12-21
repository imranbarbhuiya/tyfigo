import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { processEnv } from '../../src/core/env.ts';
import { ConfigModuleError, ConfigValidationError, defineConfig } from '../../src/index.ts';
import { getConfigSource } from '../../src/runtime/source.ts';
import { makeProject } from '../helpers.ts';

import type { StandardSchemaV1 } from '@standard-schema/spec';

const secret = 'sentinel-secret-93be10';

/**
 * Rejects every value and repeats it in the message, like a careless custom validator.
 */
const echo: StandardSchemaV1<string, string> = {
	'~standard': {
		version: 1,
		vendor: 'test',
		validate: (value) => ({ issues: [{ message: `rejected ${String(value)}` }] }),
	},
};

const asynchronous: StandardSchemaV1<unknown, unknown> = {
	'~standard': { version: 1, vendor: 'test', validate: async (value) => ({ value }) },
};

const files = {
	'package.json': '{ "type": "module" }',
	'config/app.config.yaml': [
		'name: app',
		'server:',
		'  host: localhost',
		'  port: ${PORT:-3000}',
		'  url: http://${HOST:-localhost}:8080',
		'tags: ${TAGS:-a,b}',
		'',
	].join('\n'),
	'config/app.production.config.yaml': 'server:\n  host: 0.0.0.0\n',
	'.env': 'PORT=4000\n',
};

const errorOf = (load: () => unknown): Error => {
	try {
		load();
	} catch (error) {
		return error as Error;
	}
	throw new Error('Expected the load to throw');
};

const codes = (error: Error) => (error as ConfigModuleError).problems.map((problem) => problem.code);

afterEach(() => {
	vi.unstubAllEnvs();
});

const env = { PORT: z.coerce.number().int(), HOST: z.string(), TAGS: z.string().transform((text) => text.split(',')) };

describe('defineConfig', () => {
	it('resolves the layers, decodes declared variables and returns a frozen value with its source', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({ file: join(root, 'config/app.config.yaml'), env });
		const config = contract.loadSync({ environment: 'production', env: { PORT: '8080' } });
		expect(config).toEqual({
			name: 'app',
			server: { host: '0.0.0.0', port: 8_080, url: 'http://localhost:8080' },
			tags: ['a', 'b'],
		});
		expect(Object.isFrozen(config)).toBe(true);
		expect(Object.isFrozen((config as { tags: string[] }).tags)).toBe(true);
		const source = getConfigSource(config);
		expect(source?.environment).toBe('production');
		expect(source?.layers).toEqual([
			join(root, 'config/app.config.yaml'),
			join(root, 'config/app.production.config.yaml'),
		]);
		expect(source?.position(['server', 'host'])).toMatchObject({ line: 2, column: 9 });
	});

	it('freezes objects inside an object a schema transform froze', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			env,
			schema: z.unknown().transform(() => {
				const value = { server: { port: 1 }, tags: [{ name: 'a' }], [Symbol.for('extra')]: { a: 1 } };
				Object.defineProperty(value, 'hidden', { value: { a: 1 }, enumerable: false });
				return Object.freeze(value);
			}),
		});
		const config = contract.loadSync({ environment: 'production', env: { PORT: '8080' }, envFiles: false });
		expect(Object.isFrozen(config.server)).toBe(true);
		expect(Object.isFrozen(config.tags[0])).toBe(true);
		expect(Object.isFrozen((config as Record<symbol, unknown>)[Symbol.for('extra')])).toBe(true);
		expect(Object.isFrozen((config as unknown as { hidden: unknown }).hidden)).toBe(true);
	});

	it('accepts a file URL and rejects a relative path', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({ file: pathToFileURL(join(root, 'config/app.config.yaml')) });
		expect(contract.file).toBe(join(root, 'config/app.config.yaml'));
		expect(() => defineConfig({ file: 'config/app.config.yaml' })).toThrow(TypeError);
	});

	it('decodes a default through the variable schema and leaves embedded placeholders as strings', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({ file: join(root, 'config/app.config.yaml'), env });
		const config = contract.loadSync({ env: { HOST: 'example.com' }, envFiles: false });
		expect(config).toMatchObject({ server: { port: 3_000, url: 'http://example.com:8080' } });
	});

	it('reads .env files unless envFiles is false, without reading or writing process.env', async () => {
		const root = await makeProject(files);
		vi.stubEnv('PORT', '5000');
		const before = processEnv();
		const contract = defineConfig({ file: join(root, 'config/app.config.yaml'), env });
		expect(contract.loadSync({ env: {} })).toMatchObject({ server: { port: 4_000 } });
		expect(contract.loadSync({ env: {}, envFiles: false })).toMatchObject({ server: { port: 3_000 } });
		expect(contract.loadSync({ envFiles: false })).toMatchObject({ server: { port: 5_000 } });
		expect(processEnv()).toEqual(before);
	});

	it('loads different environments in one process', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			environments: ['test', 'production'],
		});
		const options = { env: {}, envFiles: false };
		expect(contract.loadSync({ ...options, environment: 'production' })).toMatchObject({
			server: { host: '0.0.0.0' },
		});
		expect(contract.loadSync({ ...options, environment: 'test' })).toMatchObject({ server: { host: 'localhost' } });
		expect(contract.loadSync({ env: { APP_ENV: 'production' }, envFiles: false })).toMatchObject({
			server: { host: '0.0.0.0' },
		});
		const error = errorOf(() => contract.loadSync({ ...options, environment: 'staging' }));
		expect(error).toBeInstanceOf(ConfigModuleError);
		expect(codes(error)).toEqual(['unknown-environment']);
	});

	it('applies local layers, the mounted dir and overrides in order', async () => {
		const root = await makeProject({
			...files,
			'config/app.local.config.yaml': 'name: local\nserver:\n  host: dev.local\n',
			'mount/app.config.yaml': 'server:\n  host: mounted\n',
		});
		const contract = defineConfig({ file: join(root, 'config/app.config.yaml') });
		const options = { env: {}, envFiles: false };
		expect(contract.loadSync(options)).toMatchObject({ name: 'local', server: { host: 'dev.local' } });
		expect(contract.loadSync({ ...options, local: false })).toMatchObject({ name: 'app' });
		expect(contract.loadSync({ ...options, env: { CI: 'true' } })).toMatchObject({ name: 'app' });
		expect(contract.loadSync({ ...options, dir: join(root, 'mount') })).toMatchObject({
			name: 'local',
			server: { host: 'mounted' },
		});
		expect(
			contract.loadSync({ ...options, dir: join(root, 'mount'), overrides: { server: { host: 'override' } } }),
		).toMatchObject({ server: { host: 'override', port: 3_000 } });
	});
});

describe('env decoders', () => {
	it('compares layers against the declared output kind without validating overridden variables', async () => {
		const root = await makeProject({
			'app.config.yaml': 'port: ${PORT}\ntags: ${TAGS:-none}\nopaque: ${OPAQUE}\n',
			'app.production.config.yaml': 'port: 80\ntags: [one]\nopaque: true\n',
		});
		const contract = defineConfig({ file: join(root, 'app.config.yaml'), env: { ...env, OPAQUE: echo } });
		const options = { environment: 'production', env: { PORT: 'invalid', OPAQUE: secret }, envFiles: false };
		expect(contract.loadSync(options)).toEqual({ port: 80, tags: ['one'], opaque: true });
	});

	it('still rejects a kind change for a declared numeric variable', async () => {
		const root = await makeProject({ 'app.config.yaml': 'port: ${PORT}\n' });
		const contract = defineConfig({ file: join(root, 'app.config.yaml'), env });
		const error = errorOf(() =>
			contract.loadSync({ env: { PORT: '1' }, envFiles: false, overrides: { port: 'text' } }),
		);
		expect(codes(error)).toEqual(['type-mismatch']);
		expect(error.message).toContain("Expected number at 'port'");
	});

	it('reports placeholders of undeclared variables', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({ file: join(root, 'config/app.config.yaml'), env: { PORT: env.PORT } });
		const error = errorOf(() => contract.loadSync({ env: {}, envFiles: false }));
		expect(error.message).toContain(
			"config/app.config.yaml:5:15 - Environment variable 'HOST' is not declared in the contract's env (unknown-variable)",
		);
		expect(codes(error)).toEqual(['unknown-variable', 'unknown-variable']);
	});

	it('reports an unset variable without a default, even when its schema is optional', async () => {
		const root = await makeProject({ ...files, 'config/app.config.yaml': 'dsn: ${SENTRY_DSN}\n' });
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			env: { SENTRY_DSN: z.url().optional() },
		});
		const error = errorOf(() => contract.loadSync({ env: {}, envFiles: false }));
		expect(codes(error)).toEqual(['missing-variable']);
		expect(contract.loadSync({ env: { SENTRY_DSN: 'https://sentry.example.com/1' }, envFiles: false })).toEqual({
			dsn: 'https://sentry.example.com/1',
		});
	});

	it('does not validate declared variables the config does not use', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({ file: join(root, 'config/app.config.yaml'), env: { ...env, UNUSED: echo } });
		expect(contract.loadSync({ env: { UNUSED: secret }, envFiles: false })).toMatchObject({ name: 'app' });
	});

	it('never prints the value of a variable that fails to decode', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({ file: join(root, 'config/app.config.yaml'), env: { ...env, PORT: echo } });
		const error = errorOf(() => contract.loadSync({ env: { PORT: secret }, envFiles: false }));
		expect(error).toBeInstanceOf(ConfigModuleError);
		expect(codes(error)).toEqual(['invalid-variable']);
		expect(error.message).toContain(
			"config/app.config.yaml:4:9 - Environment variable 'PORT' is invalid: rejected [redacted] (invalid-variable)",
		);
		expect(error.message).not.toContain(secret);
	});
});

describe('schemas', () => {
	const schema = z.object({
		name: z.string(),
		server: z.object({ host: z.string(), port: z.number(), url: z.string() }),
		tags: z.array(z.string()),
		extra: z.boolean().default(false),
	});

	it('merges leniently with a schema and strictly without one', async () => {
		const root = await makeProject({
			...files,
			'config/app.production.config.yaml': 'server:\n  host: [a, b]\nextra: true\n',
		});
		const file = join(root, 'config/app.config.yaml');
		const options = { environment: 'production', env: {}, envFiles: false };
		const strict = errorOf(() => defineConfig({ file, env }).loadSync(options));
		expect(codes(strict)).toEqual(['type-mismatch', 'unknown-key']);

		const lenient = errorOf(() => defineConfig({ file, env, schema }).loadSync(options));
		expect(lenient).toBeInstanceOf(ConfigValidationError);
		expect(lenient.message).toMatch(/production\.config\.yaml:2:3 - server\.host: Invalid input: expected string/u);
	});

	it('validates the decoded value and returns the schema output', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({ file: join(root, 'config/app.config.yaml'), env, schema });
		const config = await contract.load({ env: {}, envFiles: false });
		expect(config.extra).toBe(false);
		expect(config.server.port).toBe(3_000);
		expect(Object.isFrozen(config.server)).toBe(true);
		expect(getConfigSource(config)?.file).toBe(contract.file);
	});

	it('redacts substituted values in schema issues', async () => {
		const root = await makeProject(files);
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			env,
			schema: z.object({
				server: z.object({
					url: z.string().startsWith('https://', { error: (issue) => `bad url ${String(issue.input)}` }),
				}),
			}),
		});
		const error = errorOf(() => contract.loadSync({ env: { HOST: secret }, envFiles: false }));
		expect(error).toBeInstanceOf(ConfigValidationError);
		expect(error.message).toContain('server.url: bad url [redacted]');
		expect(error.message).not.toContain(secret);
	});

	it('redacts a short value only where it is a whole word', async () => {
		const root = await makeProject({ 'config/app.config.yaml': 'workers: ${WORKERS}\nname: ${NAME}\n' });
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			schema: z.object({
				workers: z.number(),
				name: z.string().refine(() => false, { error: (issue) => `name ${String(issue.input)} is taken` }),
			}),
		});
		const error = errorOf(() => contract.loadSync({ env: { WORKERS: 'x', NAME: 'nm4x' }, envFiles: false }));
		expect(error).toBeInstanceOf(ConfigValidationError);
		expect((error as ConfigValidationError).issues.map((issue) => issue.message)).toEqual([
			'Invalid input: expected number, received string',
			'name [redacted] is taken',
		]);
	});

	it('redacts short values embedded in composite placeholders', async () => {
		const root = await makeProject({
			'config/app.config.yaml': 'token: ${PREFIX}${SECRET}\ndsn: user_${PASS}\n',
		});
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			schema: z.object({
				token: z.string().refine(() => false, { error: (issue) => `token ${String(issue.input)}` }),
				dsn: z.string().refine(() => false, { error: (issue) => `dsn ${String(issue.input)}` }),
			}),
		});
		const error = errorOf(() =>
			contract.loadSync({
				env: { PREFIX: 'tok', SECRET: 'Zx9q2', PASS: 'hunt3r' },
				envFiles: false,
			}),
		);
		expect(error.message).not.toContain('tokZx9q2');
		expect(error.message).not.toContain('user_hunt3r');
		expect(error.message).toContain('token [redacted]');
		expect(error.message).toContain('dsn [redacted]');
	});

	it('passes built-in and class instances in overrides through as single values', async () => {
		class Clock {
			readonly now = 1;
		}
		const root = await makeProject({ 'config/app.config.yaml': 'name: app\n' });
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			schema: z.object({
				name: z.string(),
				created: z.date(),
				pattern: z.instanceof(RegExp),
				hosts: z.instanceof(Map),
				clock: z.instanceof(Clock),
			}),
		});
		const overrides = { created: new Date(0), pattern: /x/u, hosts: new Map([['a', 1]]), clock: new Clock() };
		const config = contract.loadSync({ env: {}, envFiles: false, overrides });
		expect(config.created).toBeInstanceOf(Date);
		expect(config.created.getTime()).toBe(0);
		expect(config.pattern).toBe(overrides.pattern);
		expect(config.hosts.get('a')).toBe(1);
		expect(config.clock).toBe(overrides.clock);
		// Freezing can't make these immutable, and they belong to the caller.
		expect(Object.isFrozen(overrides.clock)).toBe(false);
		expect(Object.isFrozen(overrides.hosts)).toBe(false);
		expect(Object.isFrozen(config)).toBe(true);
	});

	it('locates problems and schema issues in overrides by their path', async () => {
		const root = await makeProject(files);
		const file = join(root, 'config/app.config.yaml');
		const options = { env: {}, envFiles: false };
		const strict = errorOf(() =>
			defineConfig({ file, env }).loadSync({
				...options,
				overrides: JSON.parse(
					'{ "server": { "nope": 1, "port": "${MISSING_PORT}" }, "__proto__": {} }',
				) as Record<string, unknown>,
			}),
		);
		expect(strict.message.split('\n').slice(1)).toEqual([
			"overrides.__proto__ - Unsafe key '__proto__' (unsafe-key)",
			"overrides.server.nope - 'server.nope' is not in app.config.yaml; layers can only override existing keys (unknown-key)",
			"overrides.server.port - Environment variable 'MISSING_PORT' is not declared in the contract's env (unknown-variable)",
		]);
		expect((strict as ConfigModuleError).problems[0]).toMatchObject({
			file: 'overrides.__proto__',
			line: 0,
			column: 0,
		});

		const schema = z.object({ server: z.object({ port: z.number().max(10) }) });
		const issue = errorOf(() =>
			defineConfig({ file, schema }).loadSync({ ...options, overrides: { server: { port: 80 } } }),
		);
		expect((issue as ConfigValidationError).issues).toEqual([
			{
				path: ['server', 'port'],
				message: expect.stringMatching(/^Too big/u),
				location: 'overrides.server.port',
			},
		]);
	});

	it('keeps the source of a schema output that is already frozen', async () => {
		const root = await makeProject(files);
		const file = join(root, 'config/app.config.yaml');
		const schema = z.object({ name: z.string() }).transform((value) => Object.freeze({ ...value }));
		const config = defineConfig({ file, schema }).loadSync({ env: {}, envFiles: false });
		expect(Object.isFrozen(config)).toBe(true);
		expect(getConfigSource(config)?.position(['name'])).toEqual({ file, line: 1, column: 7 });
	});

	it('allows asynchronous schemas only in load', async () => {
		const root = await makeProject(files);
		const file = join(root, 'config/app.config.yaml');
		const options = { env: {}, envFiles: false };
		expect(() => defineConfig({ file, schema: asynchronous }).loadSync(options)).toThrow(
			new TypeError(`The schema for the config ${file} validates asynchronously. Use load() instead.`),
		);
		await expect(defineConfig({ file, schema: asynchronous }).load(options)).resolves.toMatchObject({
			name: 'app',
		});

		const asyncEnv = defineConfig({ file, env: { ...env, PORT: asynchronous } });
		expect(() => asyncEnv.loadSync(options)).toThrow(TypeError);
		await expect(asyncEnv.load(options)).resolves.toMatchObject({ server: { port: '3000' } });
	});
});
