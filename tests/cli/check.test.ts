import { describe, expect, it } from 'vitest';

import { imports, tyfigo } from './helpers.ts';

import { makeProject } from '../helpers.ts';

const secret = 'sentinel-secret-7f3a9c';

const contract = `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';

// Rejects anything but 'good', and repeats the value in its message.
const echo = {
	'~standard': {
		version: 1,
		vendor: 'test',
		validate: (value) => (value === 'good' ? { value } : { issues: [{ message: \`rejected \${String(value)}\` }] }),
	},
};

export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	environments: ['development', 'production'],
	env: {
		PORT: z.coerce.number().int().positive(),
		DATABASE_URL: z.url(),
		TOKEN: echo,
		SENTRY_DSN: z.url().optional(),
	},
	schema: z.object({
		name: z.string(),
		server: z.object({ host: z.string(), port: z.number() }),
		database: z.object({ url: z.string(), dsn: z.string().startsWith('postgres://', { error: (issue) => \`bad dsn \${String(issue.input)}\` }) }),
		token: z.string(),
	}),
});
`;

const fixture = {
	'package.json': '{ "type": "module" }',
	'tsconfig.json': `{
	// JSONC, with comments and trailing commas.
	"contentMappers": [
		{ "package": "tyfigo", "options": { "contracts": { "config/app.config.yaml": "config/app.ts", }, }, },
	],
}
`,
	'config/app.ts': contract,
	'config/app.config.yaml': [
		'name: app',
		'server:',
		'  host: localhost',
		'  port: ${PORT:-3000}',
		'database:',
		'  url: ${DATABASE_URL}',
		'  dsn: postgres://app:${TOKEN}@db',
		'token: ${TOKEN}',
		'',
	].join('\n'),
	'config/app.production.config.yaml': 'server:\n  host: 0.0.0.0\n',
	// Structural mode must never read these: each would fail the check.
	'.env': 'PORT=not-a-number\n',
	'.env.local': 'PORT=not-a-number\n',
	'.env.example': 'PORT=not-a-number\nDATABASE_URL=\n',
	'config/.env': 'PORT=not-a-number\n',
	'prod.env': `PORT=8080\nDATABASE_URL=postgres://db.internal/app\nTOKEN=good\n`,
	'bad.env': `PORT=8080\nDATABASE_URL=postgres://db.internal/app\nTOKEN=${secret}\n`,
};

/**
 * A project whose `api` transform throws on the partial config of a structural check, and whose `port` is `port`.
 */
const throwingProject = (
	port: string,
	schema = 'api: z.object({ url: z.string().optional() }).transform((value) => ({ url: new URL(value.url!) })),',
) =>
	makeProject({
		'package.json': '{ "type": "module" }',
		'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';
export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	schema: z.object({
${schema}
port: z.number(),
	}),
});
`,
		'config/app.config.yaml': `api:\n  url: \${API_URL}\nport: ${port}\n`,
	});

/**
 * A project whose declared variables all have decoders that accept more than the default's literal type suggests.
 */
const defaultsProject = (yaml: string, production = '') =>
	makeProject({
		'package.json': '{ "type": "module" }',
		'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';
import * as v from '${imports.valibot}';
import { type } from '${imports.arktype}';
export default defineConfig({
file: new URL('./app.config.yaml', import.meta.url),
environments: ['production'],
env: {
	S1: z.stringbool(), S2: z.stringbool(), S3: z.stringbool(), S4: z.stringbool(),
	CB: z.coerce.boolean(), D: z.coerce.date(), G: z.coerce.bigint(),
	F: z.string().transform((s) => s === '1'), B: z.coerce.number().optional(),
	VF: v.pipe(v.string(), v.transform((s) => s === '1')), AF: type("'0'|'1'").pipe((s) => s === '1'),
	AB: type('string.numeric.parse | undefined'), N: z.number(),
},
schema: z.object({
	s1: z.literal(true), s2: z.literal(true), s3: z.literal(true), s4: z.literal(true),
	cb: z.boolean(), d: z.date(), g: z.literal(10n), f: z.literal(false), b: z.literal(123),
	vf: z.literal(false), af: z.literal(false), ab: z.literal(123), n: z.number().optional(),
}),
});
`,
		'config/app.config.yaml': yaml,
		'config/app.production.config.yaml': production,
	});
const validDefaults = [
	's1: ${S1:-1}',
	's2: ${S2:-y}',
	's3: ${S3:-enabled}',
	's4: ${S4:-TRUE}',
	'cb: ${CB:-0}',
	'd: ${D:-2024-01-01}',
	'g: ${G:-10}',
	'f: ${F:-0}',
	'b: ${B:-123}',
	'vf: ${VF:-0}',
	'af: ${AF:-0}',
	'ab: ${AB:-123}',
	'',
].join('\n');

describe('tyfigo check, structural', () => {
	it('checks every declared environment without reading .env files or the environment', async () => {
		const root = await makeProject(fixture);
		const result = tyfigo(['check'], root, { PORT: 'not-a-number', APP_ENV: 'staging' });
		expect(result.stderr).toBe('');
		expect(result.stdout).toBe(
			[
				'ok   config/app.ts (development), 3 values unchecked',
				'ok   config/app.ts (production), 3 values unchecked',
				'Unchecked values come from environment variables without a default. Check them with --dotenv or --process-env.',
				'',
			].join('\n'),
		);
		expect(result.status).toBe(0);
	});

	it('reports unknown variables and schema issues outside unchecked values', async () => {
		const root = await makeProject({
			...fixture,
			'config/app.production.config.yaml': 'server:\n  host: ${HOSTNAME}\n  port: oops\n',
		});
		const result = tyfigo(['check', 'config/app.ts', '--env', 'production'], root);
		expect(result.stdout).toBe(
			[
				"config/app.production.config.yaml:2:9 [unknown-variable] Environment variable 'HOSTNAME' is not declared in the contract's env",
				'fail config/app.ts (production): 1 problem, 3 values unchecked',
				'Unchecked values come from environment variables without a default. Check them with --dotenv or --process-env.',
				'',
			].join('\n'),
		);
		expect(result.status).toBe(1);

		const schema = tyfigo(
			['check', '--env', 'production'],
			await makeProject({ ...fixture, 'config/app.production.config.yaml': 'server:\n  port: oops\n' }),
		);
		expect(schema.stdout).toContain(
			'config/app.production.config.yaml:2:9 [schema] server.port: Invalid input: expected number, received string',
		);
		expect(schema.stdout).not.toContain('database');
		expect(schema.status).toBe(1);
	});

	it('keeps unresolved placeholders away from schema transforms', async () => {
		const root = await makeProject({
			'package.json': '{ "type": "module" }',
			'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';

export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	schema: z.object({
		api: z.object({ url: z.string().transform((url) => new URL(url)), key: z.string().optional() }),
		links: z.array(z.string().transform((url) => new URL(url))),
		port: z.number(),
	}),
});
`,
			'config/app.config.yaml':
				'api:\n  url: ${API_URL}\n  key: ${API_KEY}\nlinks: [https://example.org, "${LINK}"]\nport: oops\n',
		});
		const result = tyfigo(['check', 'config/app.ts'], root);
		expect(result.stdout).toBe(
			[
				'config/app.config.yaml:5:7 [schema] port: Invalid input: expected number, received string',
				'fail config/app.ts (no environment): 1 problem, 3 values unchecked',
				'Unchecked values come from environment variables without a default. Check them with --dotenv or --process-env.',
				'',
			].join('\n'),
		);
		expect(result.status).toBe(1);
	});

	describe('a schema that throws on the partial config', () => {
		it('is incomplete, and still reports issues outside the throwing key', async () => {
			const root = await throwingProject('oops');
			const result = tyfigo(['check', 'config/app.ts'], root);
			expect(result.stdout).toBe(
				[
					'config/app.config.yaml:3:7 [schema] port: Invalid input: expected number, received string',
					'config/app.ts [incomplete] The schema threw on the partial config: Invalid URL. It was checked again without api, so issues there may be hidden.',
					'fail config/app.ts (no environment): 1 problem, 1 value unchecked',
					'Unchecked values come from environment variables without a default. Check them with --dotenv or --process-env.',
					'',
				].join('\n'),
			);
			expect(result.status).toBe(1);
			expect(tyfigo(['check', 'config/app.ts', '--allow-incomplete'], root).status).toBe(1);
		});

		it('exits 1 without other issues, and 0 with --allow-incomplete', async () => {
			const root = await throwingProject('3000');
			const result = tyfigo(['check', 'config/app.ts'], root);
			expect(result.stdout).toContain('incomplete config/app.ts (no environment), 1 value unchecked\n');
			expect(result.status).toBe(1);
			const allowed = tyfigo(['check', 'config/app.ts', '--allow-incomplete', '--format', 'json'], root);
			expect(JSON.parse(allowed.stdout)).toEqual({
				mode: 'structural',
				ok: true,
				results: [
					{
						contract: 'config/app.ts',
						environment: null,
						unchecked: 1,
						incomplete: { message: 'Invalid URL', skipped: ['api'] },
						diagnostics: [],
					},
				],
			});
			expect(allowed.status).toBe(0);
		});

		it('reports a checked throw as an error even when the unchecked keys are removed', async () => {
			const root = await throwingProject(
				'oops',
				"api: z.unknown().transform(() => { throw new Error('always'); }),",
			);
			const result = tyfigo(['check', 'config/app.ts'], root);
			expect(result.stdout).toContain('config/app.config.yaml:1:1 [error] always\n');
			expect(result.stdout).toContain('fail config/app.ts (no environment): 1 problem, 1 value unchecked\n');
			expect(result.status).toBe(1);
		});

		it('is incomplete when the whole config is unchecked, and exits 0 with --allow-incomplete', async () => {
			const root = await makeProject({
				'package.json': '{ "type": "module" }',
				'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';
export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	schema: z.unknown().transform((value) => new URL(String(value))),
});
`,
				'config/app.config.yaml': '"${ROOT_URL}"\n',
			});
			const result = tyfigo(['check', 'config/app.ts'], root);
			expect(result.stdout).toBe(
				[
					'config/app.ts [incomplete] The schema threw on the partial config: Invalid URL. Later checks were skipped, so issues may be hidden.',
					'incomplete config/app.ts (no environment), 1 value unchecked',
					'Unchecked values come from environment variables without a default. Check them with --dotenv or --process-env.',
					'',
				].join('\n'),
			);
			expect(result.status).toBe(1);
			expect(tyfigo(['check', 'config/app.ts', '--allow-incomplete'], root).status).toBe(0);
		});

		it('does not let --allow-incomplete hide a throw from a checked value', async () => {
			const root = await makeProject({
				'package.json': '{ "type": "module" }',
				'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';
export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	schema: z.object({
		api: z.object({ url: z.string() }),
		other: z.string().transform((value) => new URL(value)),
	}),
});
`,
				'config/app.config.yaml': 'api:\n  url: ${API_URL}\nother: not-a-url\n',
			});
			const result = tyfigo(['check', 'config/app.ts', '--allow-incomplete'], root);
			expect(result.stdout).toContain('config/app.config.yaml:1:1 [error] Invalid URL\n');
			expect(result.status).toBe(1);
		});
	});

	it('redacts an error the contract throws outside its schema run', async () => {
		const root = await makeProject({
			'package.json': '{ "type": "module" }',
			'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	schema: {
		'~standard': {
			version: 1,
			vendor: 'test',
			get validate() {
				throw new Error('bad schema ' + process.env.API_KEY);
			},
		},
	},
});
`,
			'config/app.config.yaml': 'a: 1\n',
		});
		const result = tyfigo(['check', 'config/app.ts'], root, { API_KEY: secret });
		expect(result.stdout).toContain('bad schema [redacted]');
		expect(result.stdout).not.toContain(secret);
		expect(result.status).toBe(1);
	});

	it('survives a thrown value that throws when printed', async () => {
		const root = await makeProject({
			'package.json': '{ "type": "module" }',
			'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	schema: {
		'~standard': {
			version: 1,
			vendor: 'test',
			get validate() {
				throw { toString() { throw new Error(process.env.API_KEY); } };
			},
		},
	},
});
`,
			'config/app.config.yaml': 'a: 1\n',
		});
		const result = tyfigo(['check', 'config/app.ts'], root, { API_KEY: secret });
		expect(result.stdout).toContain('The contract threw a value that cannot be printed');
		expect(result.stdout + result.stderr).not.toContain(secret);
		expect(result.status).toBe(1);
	});

	it('strips many unchecked paths in one walk', { timeout: 150_000 }, async () => {
		const count = 20_000;
		const root = await makeProject({
			'package.json': '{ "type": "module" }',
			'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';
export default defineConfig({ file: new URL('./app.config.yaml', import.meta.url), schema: z.record(z.string(), z.string()) });
`,
			'config/app.config.yaml':
				Array.from({ length: count }, (_, index) => `key${index}: \${KEY${index}}`).join('\n') + '\n',
		});
		const started = performance.now();
		const result = tyfigo(['check', 'config/app.ts'], root, {}, 120_000);
		// About 3 s alone; the quadratic version took more than 5 minutes, so the bound leaves room for a loaded machine.
		expect(performance.now() - started).toBeLessThan(120_000);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain(`${count} values unchecked`);
	});

	it('decodes defaults through the variable schema', async () => {
		const root = await makeProject({
			...fixture,
			'config/app.config.yaml': fixture['config/app.config.yaml'].replace('${PORT:-3000}', '${PORT:-x}'),
		});
		const result = tyfigo(['check', '--env', 'development'], root);
		expect(result.stdout).toMatch(
			/^config\/app\.config\.yaml:4:9 \[invalid-variable\] Environment variable 'PORT' is invalid: /mu,
		);
		expect(result.status).toBe(1);
	});

	describe('a declared variable default', () => {
		it('is ok when it decodes', async () => {
			const result = tyfigo(['check', 'config/app.ts'], await defaultsProject(validDefaults, validDefaults));
			expect(result.stdout).toBe('ok   config/app.ts (production)\n');
			expect(result.status).toBe(0);
		});

		it('is reported at its line, in the base file and in a layer, when it does not decode', async () => {
			const root = await defaultsProject(validDefaults.replace('${S1:-1}', '${S1:-maybe}'), 'n: ${N:-123}\n');
			const result = tyfigo(['check', 'config/app.ts'], root);
			expect(result.stdout).toBe(
				[
					`config/app.config.yaml:1:5 [invalid-variable] Environment variable 'S1' is invalid: Invalid option: expected one of "true"|"1"|"yes"|"on"|"y"|"enabled"|"false"|"0"|"no"|"off"|"n"|"disabled"`,
					"config/app.production.config.yaml:1:4 [invalid-variable] Environment variable 'N' is invalid: Invalid input: expected number, received string",
					'fail config/app.ts (production): 2 problems',
					'',
				].join('\n'),
			);
			expect(result.status).toBe(1);
		});

		it('is reported when it decodes to nothing in a contract without a schema', async () => {
			const root = await makeProject({
				'package.json': '{ "type": "module" }',
				'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';
export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	env: { S: z.preprocess((value) => value || undefined, z.url().optional()) },
});
`,
				'config/app.config.yaml': 'dsn: ${S:-}\n',
			});
			const result = tyfigo(['check', 'config/app.ts'], root);
			expect(result.stdout).toBe(
				[
					"config/app.config.yaml:1:6 [invalid-variable] The default of environment variable 'S' decodes to undefined, but a placeholder with a default is typed as set",
					'fail config/app.ts (no environment): 1 problem',
					'',
				].join('\n'),
			);
			expect(result.status).toBe(1);
		});
	});

	it('prints JSON', async () => {
		const root = await makeProject(fixture);
		const result = tyfigo(['check', '--format', 'json', '--env', 'production'], root);
		expect(JSON.parse(result.stdout)).toEqual({
			mode: 'structural',
			ok: true,
			results: [
				{
					contract: 'config/app.ts',
					environment: 'production',
					unchecked: 3,
					incomplete: null,
					diagnostics: [],
				},
			],
		});
		expect(result.status).toBe(0);
	});

	it('checks every environment file of a contract without environments', async () => {
		const root = await makeProject({
			'package.json': '{ "type": "module" }',
			'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';\nexport default defineConfig({ file: new URL('./app.config.yaml', import.meta.url) });\n`,
			'config/app.config.yaml': 'port: 3000\n',
			'config/app.production.config.yaml': 'port: oops\n',
			'config/app.staging.config.yaml': 'port: 4000\n',
			'config/app.local.config.yaml': 'port: local\n',
		});
		const result = tyfigo(['check', 'config/app.ts'], root);
		expect(result.stdout).toBe(
			[
				'ok   config/app.ts (no environment)',
				"config/app.production.config.yaml:1:7 [type-mismatch] Expected number at 'port' as in app.config.yaml, got string",
				'fail config/app.ts (production): 1 problem',
				'ok   config/app.ts (staging)',
				'',
			].join('\n'),
		);
		expect(result.status).toBe(1);

		const resolved = tyfigo(['check', 'config/app.ts', '--process-env'], root, { APP_ENV: 'staging' });
		expect(resolved.stdout).toBe('ok   config/app.ts (staging)\n');
	});

	it("rejects 'local' as an environment", async () => {
		const root = await makeProject({
			...fixture,
			'config/app.ts': contract.replace("environments: ['development', 'production'],", ''),
		});
		const result = tyfigo(['check', '--env', 'local'], root);
		expect(result.stdout).toContain(
			"config/app.config.yaml:1:1 [invalid-environment] Invalid environment name. Use letters, digits, hyphens and underscores, starting with a letter or digit. 'local' names the local layers, so it can't be an environment.",
		);
		expect(result.status).toBe(1);
	});

	it('reports an environment the contract does not declare', async () => {
		const root = await makeProject(fixture);
		const result = tyfigo(['check', '--env', 'staging'], root);
		expect(result.stdout).toContain(
			"[unknown-environment] The environment is not one of the contract's environments: development, production",
		);
		expect(result.status).toBe(1);
	});
});

describe('tyfigo check, resolved', () => {
	it('resolves exactly the given env files', async () => {
		const root = await makeProject(fixture);
		const result = tyfigo(['check', '--dotenv', 'prod.env'], root);
		expect(result.stdout).toBe('ok   config/app.ts (development)\nok   config/app.ts (production)\n');
		expect(result.status).toBe(0);
	});

	it('resolves the process environment', async () => {
		const root = await makeProject(fixture);
		const env = { PORT: '8080', DATABASE_URL: 'postgres://db/app', TOKEN: 'good' };
		expect(tyfigo(['check', '--process-env', '--env', 'production'], root, env).status).toBe(0);
		expect(tyfigo(['check', '--process-env', '--env', 'production'], root).stdout).toContain(
			"[missing-variable] Environment variable 'DATABASE_URL' is not set",
		);
	});

	it('never prints a secret', async () => {
		const root = await makeProject(fixture);
		for (const format of ['text', 'json']) {
			const result = tyfigo(['check', '--dotenv', 'bad.env', '--format', format], root);
			expect(result.status).toBe(1);
			expect(result.stdout + result.stderr).not.toContain(secret);
			expect(result.stdout).toContain('[redacted]');
		}
		const text = tyfigo(['check', '--dotenv', 'bad.env', '--env', 'production'], root).stdout;
		expect(text).toContain(
			"config/app.config.yaml:8:8 [invalid-variable] Environment variable 'TOKEN' is invalid: rejected [redacted]",
		);
	});

	it('reports schema issues inside embedded placeholders without the secret', async () => {
		const root = await makeProject({
			...fixture,
			'config/app.config.yaml': fixture['config/app.config.yaml'].replace('postgres://app', 'mysql://app'),
		});
		const result = tyfigo(['check', '--dotenv', 'prod.env', '--env', 'production'], root, {});
		expect(result.stdout).toContain('config/app.config.yaml:7:8 [schema] database.dsn: bad dsn [redacted]');
		expect(result.status).toBe(1);
	});
});

describe('tyfigo check, contracts from tsconfig.json', () => {
	it("reads only tyfigo's contracts, through extends", async () => {
		const root = await makeProject({
			...fixture,
			'tsconfig.json': '{ "extends": "./tsconfig.base.json" }',
			'tsconfig.base.json': JSON.stringify({
				contentMappers: [
					{ package: 'other-mapper', options: { contracts: { 'data.yaml': 'config/not-a-contract.ts' } } },
					{ package: 'tyfigo', options: { contracts: { 'config/app.config.yaml': 'config/app.ts' } } },
				],
			}),
		});
		const result = tyfigo(['check', '--env', 'production'], root);
		expect(result.stderr).toBe('');
		expect(result.stdout).toContain('ok   config/app.ts (production), 3 values unchecked\n');
		expect(result.status).toBe(0);
	});
});

describe('tyfigo check, usage', () => {
	it('exits 2 without contracts', async () => {
		const root = await makeProject({ 'package.json': '{}' });
		const result = tyfigo(['check'], root);
		expect(result.stderr).toContain('No contracts given');
		expect(result.status).toBe(2);
	});

	it('exits 2 on bad flags, commands, files and contracts', async () => {
		const root = await makeProject({ ...fixture, 'config/plain.ts': 'export default 1;\n' });
		expect(tyfigo(['check', '--nope'], root).status).toBe(2);
		expect(tyfigo(['check', '--format', 'xml'], root).status).toBe(2);
		expect(tyfigo(['check', 'config/missing.ts'], root).status).toBe(2);
		expect(tyfigo(['check', 'config/plain.ts'], root).stderr).toContain(
			'has no default export from defineConfig()',
		);
		expect(tyfigo(['frobnicate'], root).status).toBe(2);
		expect(tyfigo([], root).status).toBe(2);
		expect(tyfigo(['--help'], root)).toMatchObject({ status: 0, stdout: expect.stringContaining('Usage: tyfigo') });
	});

	it('exits 2 for an env file it cannot read', async () => {
		const root = await makeProject(fixture);
		const result = tyfigo(['check', '--dotenv', 'missing.env'], root);
		expect(result.status).toBe(2);
		expect(result.stderr).toContain('Cannot read env file missing.env');
	});
});
