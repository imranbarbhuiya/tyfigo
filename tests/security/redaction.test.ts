import { join } from 'node:path';
import { inspect } from 'node:util';

import { Effect, Schema } from 'effect';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createRedactor } from '../../src/core/redact.ts';
import { loadEnv as loadEnvEffect } from '../../src/effect.ts';
import { ConfigModuleError, defineConfig, loadConfig, loadEnv, loadEnvAsync } from '../../src/index.ts';
import { resolveConfigModule } from '../../src/runtime/resolve.ts';
import { imports, tyfigo } from '../cli/helpers.ts';
import { makeProject } from '../helpers.ts';

import type { StandardSchemaV1 } from '@standard-schema/spec';

const long = 'Sentinel-Long-Secret-7c1f';
const short = 'k7Qz9'; // 5 characters
const shortest = 'zq8x'; // 4 characters
const seven = 'p4ssw0r'; // 7 characters
const url = 'postgres://admin:Pw-Sentinel-31@db.internal/app';
const sentinels = [long, short, shortest, seven, url];

/**
 * Every way an error reaches a user: its message, `String()`, Node's printing of an uncaught error (which includes own
 * properties such as `input` and `cause`), and JSON.
 */
const surfaces = (error: unknown): string => {
	const own =
		typeof error === 'object' && error !== null
			? Object.fromEntries(Object.getOwnPropertyNames(error).map((name) => [name, (error as never)[name]]))
			: {};
	return [
		error instanceof Error ? error.message : '',
		String(error),
		inspect(error, { depth: 10 }),
		JSON.stringify(own, (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value)),
	].join('\n');
};

const expectNoSecret = (text: string) => {
	for (const secret of sentinels) expect(text).not.toContain(secret);
	expect(text).toContain('[redacted]');
};

const thrown = (run: () => unknown): unknown => {
	try {
		run();
	} catch (error) {
		return error;
	}
	throw new Error('Expected a throw');
};

const rejected = async (run: () => Promise<unknown>): Promise<unknown> =>
	run().then(
		() => thrown(() => undefined),
		(error: unknown) => error,
	);

/**
 * Rejects every value and repeats it in the message, like a careless custom validator.
 */
const echo = (prefix: string): StandardSchemaV1<string, string> => ({
	'~standard': {
		version: 1,
		vendor: 'test',
		validate: (value) => ({ issues: [{ message: `${prefix} ${String(value)}` }] }),
	},
});

const env = (variables: Record<string, string>) => ({ env: variables, envFiles: false });

const toBadUrl = (value: string) => new URL(value.replace('://', '//'));

describe('the redaction policy', () => {
	const redact = createRedactor([long, short, '  Padded-Secret-99  ', 'x', '1', 'true', 'en', '1234567', '12345678']);

	it('redacts values of 8 or more characters anywhere, and their case-changed and trimmed forms', () => {
		expect(redact(`a${long}b ${long.toUpperCase()} ${long.toLowerCase()} Padded-Secret-99`)).toBe(
			'a[redacted]b [redacted] [redacted] [redacted]',
		);
		expect(redact('id 12345678')).toBe('id [redacted]');
	});

	it('redacts values of 4 to 7 characters as whole tokens only', () => {
		expect(redact(`got ${short}, not x${short}`)).toBe(`got [redacted], not x${short}`);
	});

	it('never treats values of 3 characters or less, booleans or plain integers up to 7 characters as secrets', () => {
		expect(redact('expected 1 x when true in en, max 1234567')).toBe('expected 1 x when true in en, max 1234567');
	});

	it('redacts a quoted slice of 6 or more characters of a long value', () => {
		expect(redact(`received "${long.slice(3, 9)}" and '${long.slice(-7)}'`)).toBe(
			'received "[redacted]" and \'[redacted]\'',
		);
		expect(redact(`received "${long.slice(0, 5)}"`)).toBe(`received "${long.slice(0, 5)}"`);
		expect(redact(`can't use '${long.slice(0, 6)}'`)).toBe("can't use '[redacted]'");
	});
});

describe('loadEnv', () => {
	it('redacts renamed and nested outputs', () => {
		const schema = v.pipe(
			v.object({ TOKEN: v.string() }),
			v.transform((value) => ({ db: { url: value.TOKEN } })),
			v.check(
				() => false,
				(issue) => `bad ${JSON.stringify(issue.input)}`,
			),
		);
		expectNoSecret(surfaces(thrown(() => loadEnv(schema, env({ TOKEN: url })))));
	});

	it('redacts a short secret reported under the path of another variable', () => {
		const schema = z
			.object({ A: z.string() })
			.transform((value) => ({ TOKEN: value.A }))
			.pipe(
				z.object({
					TOKEN: z.string().refine(() => false, { error: (issue) => `value ${String(issue.input)}` }),
				}),
			);
		for (const secret of [short, shortest, seven]) {
			// TOKEN is also a variable, so the issue path alone would point at the wrong value.
			const error = thrown(() => loadEnv(schema, env({ A: secret, TOKEN: 'unrelated' })));
			expect((error as Error).message).toContain('TOKEN: value [redacted]');
			expect(surfaces(error)).not.toContain(secret);
		}
	});

	it('redacts cross-field messages and custom paths', () => {
		const schema = z.object({ USER: z.string(), PASS: z.string() }).superRefine((value, context) => {
			context.addIssue({
				code: 'custom',
				path: ['nested', 'deep'],
				message: `${value.USER} cannot use ${value.PASS}`,
			});
		});
		const error = thrown(() => loadEnv(schema, env({ USER: long, PASS: short })));
		expect((error as Error).message).toContain('nested.deep: [redacted] cannot use [redacted]');
		expectNoSecret(surfaces(error));
	});

	it('redacts partial slices printed by startsWith and endsWith', () => {
		const schema = v.object({
			URL: v.pipe(v.string(), v.startsWith('mysql://'), v.endsWith('.example.org/app')),
		});
		const error = thrown(() => loadEnv(schema, env({ URL: url })));
		expect((error as Error).message).toContain('but received "[redacted]"');
		expectNoSecret(surfaces(error));
	});

	it('redacts case-changed and trimmed values', () => {
		const schema = z.object({
			TOKEN: z
				.string()
				.transform((value) => value.trim().toUpperCase())
				.refine(() => false, { error: (issue) => `got ${String(issue.input)}` }),
		});
		const error = thrown(() => loadEnv(schema, env({ TOKEN: ` ${long} ` })));
		expect((error as Error).message).toContain('got [redacted]');
		expectNoSecret(surfaces(error));
	});

	it('throws a fresh error without input, cause or custom properties when a schema throws', async () => {
		const leaked = url.replace('://', '//');
		const bad = { DATABASE_URL: leaked };
		// Zod retries a schema that throws asynchronously, so its throw reaches only the async loader.
		const async = await rejected(async () =>
			loadEnvAsync(z.object({ DATABASE_URL: z.string().transform((value) => new URL(value)) }), env(bad)),
		);
		const sync = thrown(() =>
			loadEnv(
				v.object({
					DATABASE_URL: v.pipe(
						v.string(),
						v.transform((value) => new URL(value)),
					),
				}),
				env(bad),
			),
		);
		for (const error of [sync, async]) {
			expect(error).toBeInstanceOf(Error);
			expect(Object.keys(error as object)).toEqual(['code']);
			expect((error as Error & { code: string }).code).toBe('ERR_INVALID_URL');
			expect((error as Error).name).toBe('TypeError');
			expect((error as Error).cause).toBeUndefined();
			expect(surfaces(error)).not.toContain(leaked);
		}

		const custom = {
			'~standard': {
				version: 1,
				vendor: 'test',
				validate: () => {
					throw Object.assign(new Error(`failed ${long}`, { cause: new Error(long) }), {
						input: long,
						name: long,
						code: long,
					});
				},
			},
		} as const;
		const error = thrown(() => loadEnv(custom, env({ TOKEN: long })));
		expect((error as Error).message).toBe('failed [redacted]');
		expect((error as Error).name).toBe('[redacted]');
		expect((error as Error & { code: string }).code).toBe('[redacted]');
		expect((error as Error).stack?.split('\n')[0]).toBe('[redacted]: failed [redacted]');
		expect(Object.keys(error as object)).toEqual(['code']);
		expectNoSecret(surfaces(error));

		// Only a string code is kept: a number could hold a secret that the text redaction can't match.
		const numeric = {
			'~standard': {
				...custom['~standard'],
				validate: () => {
					throw Object.assign(new Error(`failed ${long}`), { code: 1_234_567_890 });
				},
			},
		} as const;
		const numericError = thrown(() => loadEnv(numeric, env({ TOKEN: long })));
		expect((numericError as Error).message).toBe('failed [redacted]');
		expect(Object.keys(numericError as object)).toEqual([]);
		expect(numericError).not.toHaveProperty('code');
	});

	it('redacts a defect of an Effect Schema', async () => {
		const schema = Schema.Struct({
			TOKEN: Schema.String.check(
				Schema.makeFilter((value) => {
					throw new Error(`thrown ${value}`);
				}),
			),
		});
		const error = await Effect.runPromise(Effect.flip(loadEnvEffect(schema, env({ TOKEN: long }))));
		expect(error._tag).toBe('ConfigValidationError');
		expect(error.message).toContain('thrown [redacted]');
		expectNoSecret(surfaces(error));
	});
});

describe('contracts and config imports', () => {
	it('redacts composite placeholders, custom paths and thrown errors', async () => {
		const root = await makeProject({
			'config/app.config.yaml': 'token: ${PREFIX}${SECRET}\ndsn: user_${PASS}\nurl: ${URL}\n',
		});
		const variables = { PREFIX: 'tok', SECRET: short, PASS: seven, URL: url };
		const issues = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			schema: z.object({ token: z.string(), dsn: z.string(), url: z.string() }).superRefine((value, context) =>
				context.addIssue({
					code: 'custom',
					path: ['other'],
					message: `${value.token} ${value.dsn} ${value.url}`,
				}),
			),
		});
		const error = thrown(() => issues.loadSync(env(variables)));
		expect((error as Error).message).toContain('other: [redacted] [redacted] [redacted]');
		expect(surfaces(error)).not.toContain('tokk7Qz9');
		expect(surfaces(error)).not.toContain(`user_${seven}`);
		expectNoSecret(surfaces(error));

		const file = join(root, 'config/app.config.yaml');
		const zod = defineConfig({ file, schema: z.object({ url: z.string().transform(toBadUrl) }) });
		const valibot = defineConfig({ file, schema: v.object({ url: v.pipe(v.string(), v.transform(toBadUrl)) }) });
		for (const error of [
			thrown(() => valibot.loadSync(env(variables))),
			await rejected(async () => zod.load(env(variables))),
		]) {
			expect(Object.keys(error as object)).toEqual(['code']);
			expect(surfaces(error)).not.toContain(url.replace('://', '//'));
		}
	});

	it('redacts an invalid declared variable in a ConfigModuleError', async () => {
		const root = await makeProject({ 'config/app.config.yaml': 'token: ${TOKEN}\n' });
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			env: { TOKEN: echo('rejected') },
		});
		for (const secret of [long, short]) {
			const error = thrown(() => contract.loadSync(env({ TOKEN: secret })));
			expect(error).toBeInstanceOf(ConfigModuleError);
			expect((error as Error).message).toContain("Environment variable 'TOKEN' is invalid: rejected [redacted]");
			expect(surfaces(error)).not.toContain(secret);
		}
	});

	it('redacts a config import validated with loadConfig', async () => {
		const root = await makeProject({ 'app.config.yaml': 'url: https://${HOST}/x\n' });
		const config = resolveConfigModule(join(root, 'app.config.yaml'), env({ HOST: short }));
		const error = thrown(() =>
			loadConfig(
				config as { url: string },
				z.object({ url: z.string().refine(() => false, { error: (issue) => `bad ${String(issue.input)}` }) }),
			),
		);
		expect((error as Error).message).toContain('url: bad [redacted]');
		expectNoSecret(surfaces(error));
	});
});

describe('the CLI', () => {
	const contract = `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';

export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	env: { TOKEN: z.string().min(40, { error: (issue) => 'short ' + String(issue.input) }), PASS: z.string() },
	schema: z.object({ token: z.string(), dsn: z.string().refine(() => false, { error: (issue) => 'bad ' + String(issue.input) }) }),
});
`;
	const files = {
		'package.json': '{ "type": "module" }',
		'config/app.ts': contract,
		'config/app.config.yaml': 'token: ${TOKEN}\ndsn: postgres://app:${PASS}@db/app\n',
	};

	it('redacts check in text and JSON', async () => {
		const root = await makeProject({ ...files, 'bad.env': `TOKEN=${long}\nPASS=${short}\n` });
		for (const format of ['text', 'json']) {
			const result = tyfigo(['check', 'config/app.ts', '--dotenv', 'bad.env', '--format', format], root);
			expect(result.status).toBe(1);
			expect(result.stdout).toContain('short [redacted]');
			expectNoSecret(result.stdout + result.stderr);
		}
		const ok = await makeProject({ ...files, 'ok.env': `TOKEN=${'t'.repeat(40)}\nPASS=${seven}\n` });
		const result = tyfigo(['check', 'config/app.ts', '--dotenv', 'ok.env'], ok);
		expect(result.stdout).toContain('dsn: bad [redacted]');
		expect(result.stdout).not.toContain(seven);
	});

	it('redacts explain --show-values', async () => {
		const root = await makeProject(files);
		const result = tyfigo(['explain', 'dsn', 'config/app.ts', '--show-values'], root, { PASS: short });
		expect(result.stdout).toContain('  value        "[redacted]"\n');
		expectNoSecret(result.stdout);
	});
});

describe('readability', () => {
	it('keeps short values, booleans and integers readable', () => {
		const schema = z
			.object({
				PORT: z.coerce.number(),
				CI: z.string(),
				LANG: z.string(),
				WORKERS: z.string(),
				SHLVL: z.string(),
			})
			.superRefine((value, context) =>
				context.addIssue({
					code: 'custom',
					message: `PORT must be at least ${value.SHLVL} when CI is ${value.CI} (${value.LANG}, workers ${value.WORKERS}), expected a number`,
				}),
			);
		const error = thrown(() =>
			loadEnv(schema, env({ PORT: '0', CI: 'true', LANG: 'en', WORKERS: 'x', SHLVL: '1' })),
		);
		expect((error as Error).message).toContain(
			'PORT must be at least 1 when CI is true (en, workers x), expected a number',
		);
	});

	it('keeps values that came only from a default readable', async () => {
		const root = await makeProject({
			'config/app.config.yaml': 'port: ${PORT:-3000}\nname: ${NAME:-default-name}\n',
		});
		const contract = defineConfig({
			file: join(root, 'config/app.config.yaml'),
			schema: z.object({
				port: z.number().max(10, { error: (issue) => `port ${String(issue.input)} is too big` }),
				name: z.string().refine(() => false, { error: (issue) => `name ${String(issue.input)}` }),
			}),
		});
		const error = thrown(() => contract.loadSync(env({})));
		expect((error as Error).message).toContain('port 3000 is too big');
		expect((error as Error).message).toContain('name default-name');
	});
});
