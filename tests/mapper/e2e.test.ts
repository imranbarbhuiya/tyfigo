import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { configSuffixes, formatExtensions } from '../../src/core/formats/index.ts';
import { tyfigo as cli } from '../cli/helpers.ts';
import { makeProject } from '../helpers.ts';

const root = join(import.meta.dirname, '../..');
const fixtures = join(import.meta.dirname, '../fixtures/mapper');
const tsc = join(root, 'node_modules/typescript/bin/tsc');
const extensions = configSuffixes;

let tyfigo = '';

beforeAll(async () => {
	tyfigo = await mkdtemp(join(tmpdir(), 'tyfigo-package-'));
	const build = spawnSync(
		join(root, 'node_modules/.bin/tsdown'),
		['--out-dir', join(tyfigo, 'dist'), '--log-level', 'error'],
		{ cwd: root, encoding: 'utf8' },
	);
	expect(build.status, build.stderr).toBe(0);
	await copyFile(join(root, 'package.json'), join(tyfigo, 'package.json'));
	await symlink(join(root, 'node_modules'), join(tyfigo, 'node_modules'), 'dir');
}, 120_000);

afterAll(async () => {
	if (tyfigo) await rm(tyfigo, { recursive: true, force: true });
});

interface ProjectOptions {
	/**
	 * Files to write over the fixture's. `undefined` leaves a fixture file out.
	 */
	readonly files?: Record<string, string | undefined>;
	readonly mappers?: readonly {
		package: string;
		extensions?: readonly string[];
		include?: readonly string[];
		options?: Record<string, unknown>;
	}[];
	readonly packages?: Record<string, string>;
	readonly include?: readonly string[];
	/**
	 * Runs in the project before tsc, with the project directory.
	 */
	readonly setup?: (project: string) => void;
}

/**
 * Type checks a project with the fixture config files (overridden by `files`) and the built tyfigo package, and returns tsc's
 * exit code and output lines.
 */
const typeCheck = async ({ files = {}, mappers, packages = {}, include = ['*.ts'], setup }: ProjectOptions) => {
	const all: Record<string, string | undefined> = {
		'tsconfig.json': JSON.stringify({
			compilerOptions: {
				strict: true,
				noEmit: true,
				module: 'preserve',
				moduleResolution: 'bundler',
				skipLibCheck: true,
				types: [],
			},
			contentMappers: mappers ?? [{ package: 'tyfigo', extensions }],
			include,
		}),
		'app.config.yaml': await readFile(join(fixtures, 'app.config.yaml'), 'utf8'),
		'app.production.config.yaml': await readFile(join(fixtures, 'app.production.config.yaml'), 'utf8'),
		...files,
	};
	const project = await makeProject(
		Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined)),
	);
	await mkdir(join(project, 'node_modules'));
	for (const [name, target] of Object.entries({ tyfigo, ...packages })) {
		await symlink(target, join(project, 'node_modules', name), 'dir');
	}
	setup?.(project);
	const result = spawnSync(tsc, ['-p', '.', '--runExternalCode', '--pretty', 'false'], {
		cwd: project,
		encoding: 'utf8',
	});
	return { status: result.status, output: result.stdout.split('\n').filter((line) => line.trim() !== '') };
};

const contract = `
import { defineConfig } from 'tyfigo';
import { z } from 'zod';

export default defineConfig({
	file: '/project/app.config.yaml',
	env: { PORT: z.coerce.number() },
	schema: z.object({
		mode: z.enum(['development', 'production']),
		port: z.number(),
		section: z.object({ enabled: z.boolean() }).optional(),
	}),
});
`;

const usesProduction =
	"import production from './app.production.config.yaml';\nconst max: number = production.db.pool.max;\nexport { max };\n";

/**
 * Runs `tyfigo init` in a project.
 */
const init = (schema: string) => (project: string) => {
	const result = cli(['init', '--schema', schema], project);
	expect(result.status, result.stderr).toBe(0);
};

/**
 * A project whose base file is missing, with the contract `app`.
 */
const withoutBase = (app: string) => ({
	'app.ts': app,
	'app.config.yaml': undefined,
	'app.production.config.yaml': 'mode: production\nport: 8080\n',
	'index.ts':
		"import production from './app.production.config.yaml';\nexport const port: number = production.port;\n",
});

/**
 * Type checks a project whose contract names the dotted base `my.app.config.yaml`.
 */
const dotted = (index: string, include = ['*.ts', '*.yaml']) =>
	typeCheck({
		files: {
			'app.ts': contract.replace("'/project/app.config.yaml'", "'/project/my.app.config.yaml'"),
			'my.app.config.yaml': 'mode: development\nport: 3000\n',
			'my.app.production.config.yaml': 'mode: production\n',
			'index.ts': index,
		},
		include,
		mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'my.app.config.yaml': 'app.ts' } } }],
		packages: { zod: join(root, 'node_modules/zod') },
	});

/**
 * Type checks `text` as the production layer of a base file without a contract.
 */
const uncontractedLayer = (text: string) =>
	typeCheck({
		files: {
			'app.config.yaml': 'name: api\nport: 3000\ndebug: false\ndb:\n  pool:\n    max: 5\n',
			'app.production.config.yaml': text,
			'index.ts': "import config from './app.production.config.yaml';\nexport { config };\n",
		},
	});

describe('content mapper', () => {
	it('uses the package extension defaults with a minimal mapper entry', async () => {
		const result = await typeCheck({
			files: { 'index.ts': usesProduction },
			mappers: [{ package: 'tyfigo' }],
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('types the base file and environment files', async () => {
		const result = await typeCheck({
			files: {
				'index.ts': [
					"import config from './app.config.yaml';",
					"import production from './app.production.config.yaml';",
					'const n: number = config.port;',
					'const max: number = production.db.pool.max;',
					'const tags: readonly string[] = config.tags;',
					'// @ts-expect-error the port is a number',
					'const wrong: string = config.port;',
					'export { n, max, tags, wrong };',
					'',
				].join('\n'),
			},
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('reports a wrong value at its line in the environment file', async () => {
		const result = await typeCheck({
			files: {
				'app.production.config.yaml': 'port: ${PORT}\ndb:\n  pool:\n    max: twenty\n',
				'index.ts': usesProduction,
			},
		});
		expect(result).toEqual({
			status: 2,
			output: [
				"app.production.config.yaml(4,5): error TS2322: Type 'string' is not assignable to type 'number'.",
			],
		});
	});

	it('checks a contract literal union on the YAML line', async () => {
		const result = await typeCheck({
			files: {
				'app.ts': contract,
				'app.config.yaml': 'mode: staging\nport: 3000\n',
				'index.ts': "import config from './app.config.yaml';\nexport { config };\n",
			},
			mappers: [
				{
					package: 'tyfigo',
					extensions,
					options: { contracts: { 'app.config.yaml': 'app.ts' } },
				},
			],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result.status).toBe(2);
		expect(result.output).toEqual([
			expect.stringMatching(
				/^app\.config\.yaml\(1,1\): error TS2322: Type '"staging"' is not assignable to type /u,
			),
		]);
	});

	it('checks values and keys deep inside an optional contract section', async () => {
		const sections = contract.replace(
			'section: z.object({ enabled: z.boolean() }).optional(),',
			'section: z.object({ enabled: z.boolean(), inner: z.object({ a: z.number() }).optional() }).optional(),',
		);
		const layer = 'section:\n  enabled: ${PORT}\n  inner:\n    a: true\n    extra: 1\n';
		for (const [file, text, line] of [
			['app.production.config.yaml', layer, 1],
			['app.config.yaml', `mode: development\nport: 3000\n${layer}`, 3],
		] as const) {
			const result = await typeCheck({
				files: {
					'app.ts': sections,
					'app.config.yaml': 'mode: development\nport: 3000\n',
					'app.production.config.yaml': 'port: 1\n',
					[file]: text,
					'index.ts': "import production from './app.production.config.yaml';\nexport { production };\n",
				},
				mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }],
				packages: { zod: join(root, 'node_modules/zod') },
			});
			expect(result).toEqual({
				status: 2,
				output: [
					`${file}(${line + 1},12): error TS1360: Type 'number' does not satisfy the expected type 'boolean'.`,
					`${file}(${line + 3},5): error TS2322: Type 'boolean' is not assignable to type 'number'.`,
					`${file}(${line + 4},5): error TS2353: Object literal may only specify known properties, and 'extra' does not exist in type '{ readonly a?: number | undefined; }'.`,
				],
			});
		}
	});

	it('allows an optional contract section to be added only in production', async () => {
		const result = await typeCheck({
			files: {
				'app.ts': contract,
				'app.config.yaml': 'mode: development\nport: 3000\n',
				'app.production.config.yaml': 'section:\n  enabled: true\n',
				'index.ts': "import production from './app.production.config.yaml';\nexport { production };\n",
			},
			mappers: [
				{
					package: 'tyfigo',
					extensions,
					options: { contracts: { 'app.config.yaml': 'app.ts' } },
				},
			],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('maps a typoed contract placeholder name to the placeholder', async () => {
		const result = await typeCheck({
			files: {
				'app.ts': contract,
				'app.config.yaml': 'mode: development\nport: ${PORRT}\n',
				'index.ts': "import config from './app.config.yaml';\nexport { config };\n",
			},
			mappers: [
				{
					package: 'tyfigo',
					extensions,
					options: { contracts: { 'app.config.yaml': 'app.ts' } },
				},
			],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result.status).toBe(2);
		expect(result.output).toEqual([
			expect.stringMatching(/^app\.config\.yaml\(2,7\): error TS1360: .*PORRT.*PORT/u),
		]);
	});

	it('checks a decoded placeholder type against its contract path', async () => {
		const result = await typeCheck({
			files: {
				'app.ts': contract.replace('port: z.number()', 'port: z.string()'),
				'app.config.yaml': 'mode: development\nport: ${PORT}\n',
				'index.ts': "import config from './app.config.yaml';\nexport { config };\n",
			},
			mappers: [
				{
					package: 'tyfigo',
					extensions,
					options: { contracts: { 'app.config.yaml': 'app.ts' } },
				},
			],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result.status).toBe(2);
		expect(result.output).toEqual([
			expect.stringMatching(
				/^app\.config\.yaml\(2,7\): error TS1360: Type 'number' does not satisfy the expected type 'string'/u,
			),
		]);
	});

	it('keeps discriminated union paths narrow when a member lacks the key', async () => {
		const result = await typeCheck({
			files: {
				'app.ts': `import { defineConfig } from 'tyfigo';
import { z } from 'zod';
export default defineConfig({
	file: '/project/app.config.yaml',
	env: { B: z.boolean() },
	schema: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('pg'), port: z.number() }),
		z.object({ kind: z.literal('sqlite'), path: z.string() }),
	]),
});
`,
				'app.config.yaml': 'kind: pg\nport: 3000\n',
				'app.production.config.yaml': 'port: ${B}\n',
				'index.ts': "import config from './app.production.config.yaml';\nexport { config };\n",
			},
			mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result.status).toBe(2);
		expect(result.output).toEqual([
			expect.stringMatching(
				/^app\.production\.config\.yaml\(1,7\): error TS1360: Type 'boolean' does not satisfy the expected type 'number'/u,
			),
		]);
	});

	describe('a declared variable with a default', () => {
		const mappers = [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }];
		const packages = {
			zod: join(root, 'node_modules/zod'),
			valibot: join(root, 'node_modules/valibot'),
			arktype: join(root, 'node_modules/arktype'),
		};
		const index =
			"import base from './app.config.yaml';\nimport production from './app.production.config.yaml';\nexport { base, production };\n";
		/**
		 * Type checks `yaml` as both the base file and the production layer of the contract `app`.
		 */
		const both = (app: string, yaml: string, files: Record<string, string> = {}) =>
			typeCheck({
				files: {
					'app.ts': app,
					'app.config.yaml': yaml,
					'app.production.config.yaml': yaml,
					'index.ts': index,
					...files,
				},
				mappers,
				packages,
			});

		it.each([
			[
				'zod',
				`import { z } from 'zod';
const env = {
	S1: z.stringbool(), S2: z.stringbool(), S3: z.stringbool(), S4: z.stringbool(),
	CB: z.coerce.boolean(), D: z.coerce.date(), G: z.coerce.bigint(),
	F: z.string().transform((s) => s === '1'), B: z.coerce.number().optional(),
};
const schema = z.object({
	s1: z.boolean(), s2: z.boolean(), s3: z.boolean(), s4: z.boolean(),
	cb: z.boolean(), d: z.date(), g: z.bigint(), f: z.boolean(), b: z.number(),
});`,
				's1: ${S1:-1}\ns2: ${S2:-y}\ns3: ${S3:-enabled}\ns4: ${S4:-TRUE}\ncb: ${CB:-0}\nd: ${D:-2024-01-01}\ng: ${G:-10}\nf: ${F:-0}\nb: ${B:-123}\n',
			],
			[
				'valibot',
				`import * as v from 'valibot';
const env = { F: v.pipe(v.string(), v.transform((s) => s === '1')), B: v.optional(v.pipe(v.string(), v.transform(Number))) };
const schema = v.object({ f: v.boolean(), b: v.number() });`,
				'f: ${F:-0}\nb: ${B:-123}\n',
			],
			[
				'arktype',
				`import { type } from 'arktype';
const env = { F: type("'0'|'1'").pipe((s) => s === '1'), B: type('string.numeric.parse | undefined') };
const schema = type({ f: 'boolean', b: 'number' });`,
				'f: ${F:-0}\nb: ${B:-123}\n',
			],
		])('is typed by its %s decoded output, whatever the default text', async (_, decoders, yaml) => {
			const app = `import { defineConfig } from 'tyfigo';\n${decoders}\nexport default defineConfig({ file: '/project/app.config.yaml', env, schema });\n`;
			expect(await both(app, yaml)).toEqual({ status: 0, output: [] });
			// Without a schema, the config is typed by the decoded outputs too, and a default makes an optional output defined.
			const schemaless = app.replace('env, schema });', 'env });');
			const read =
				"import base from './app.config.yaml';\nexport const f: boolean = base.f;\nexport const b: number = base.b;\n";
			expect(await both(schemaless, yaml, { 'index.ts': read })).toEqual({ status: 0, output: [] });
		});

		it('is still checked by its decoded output against the contract path', async () => {
			const app = `import { defineConfig } from 'tyfigo';
import { z } from 'zod';
export default defineConfig({
	file: '/project/app.config.yaml',
	env: { B: z.stringbool(), N: z.number() },
	schema: z.object({ port: z.number(), on: z.boolean() }),
});
`;
			const result = await both(app, 'port: ${B:-1}\non: ${N:-123}\n');
			expect(result).toEqual({
				status: 2,
				output: [
					"app.config.yaml(1,7): error TS1360: Type 'boolean' does not satisfy the expected type 'number'.",
					"app.config.yaml(2,5): error TS1360: Type 'number' does not satisfy the expected type 'boolean'.",
					"app.production.config.yaml(1,1): error TS2322: Type 'boolean' is not assignable to type 'number'.",
					"app.production.config.yaml(2,1): error TS2322: Type 'number' is not assignable to type 'boolean | undefined'.",
				],
			});
		});
	});

	it('keeps numeric defaults as text when a contracted string field receives them in a layer', async () => {
		const result = await typeCheck({
			files: {
				'app.ts': `import { defineConfig } from 'tyfigo';
import { z } from 'zod';
export default defineConfig({ file: '/project/app.config.yaml', schema: z.object({ name: z.string() }) });
`,
				'app.config.yaml': 'name: api\n',
				'app.production.config.yaml': 'name: ${NAME:-123}\n',
				'index.ts': "import config from './app.production.config.yaml';\nexport { config };\n",
			},
			mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('types a schema-less whole placeholder through its env decoder', async () => {
		const result = await typeCheck({
			files: {
				'app.ts':
					"import { defineConfig } from 'tyfigo';\nimport { z } from 'zod';\nexport default defineConfig({ file: '/project/app.config.yaml', env: { PORT: z.coerce.number() } });\n",
				'app.config.yaml': 'port: ${PORT}\n',
				'index.ts': "import config from './app.config.yaml';\nexport const port: number = config.port;\n",
			},
			mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('resolves inherited contract paths against the declaring tsconfig', async () => {
		const result = await typeCheck({
			files: {
				'app.ts': contract,
				'app.config.yaml': 'mode: development\nport: 3000\n',
				'app.production.config.yaml': undefined,
				'cfg/tsconfig.base.json': JSON.stringify({
					contentMappers: [
						{
							package: 'tyfigo',
							extensions,
							options: { contracts: { '../app.config.yaml': '../app.ts' } },
						},
					],
				}),
				'tsconfig.json': '{ "extends": "./cfg/tsconfig.base.json", "include": ["**/*"] }',
				'index.ts': "import config from './app.config.yaml';\nexport const port: number = config.port;\n",
			},
			mappers: [{ package: 'tyfigo', extensions }],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('reports an extra key at its line', async () => {
		const result = await typeCheck({
			files: {
				'app.production.config.yaml': 'port: 8080\ndb:\n  pool:\n    max: 20\n    idle: 5\ncache: true\n',
				'index.ts': usesProduction,
			},
		});
		expect(result.status).toBe(2);
		expect(result.output).toEqual([
			expect.stringMatching(
				/^app\.production\.config\.yaml\(5,5\): error TS2353: Object literal may only specify known properties, and 'idle' does not exist in type '\{ readonly min\?: number \| undefined; readonly max\?: number \| undefined; \}'\.$/u,
			),
			expect.stringMatching(
				/^app\.production\.config\.yaml\(6,1\): error TS2353: Object literal may only specify known properties, and 'cache' does not exist in type /u,
			),
		]);
	});

	it('reports a syntax error from tyfigo at its line', async () => {
		const result = await typeCheck({
			files: {
				'app.production.config.yaml': 'port: 8080\ndb: { url: x\n',
				'index.ts': usesProduction,
			},
		});
		expect(result).toEqual({
			status: 2,
			output: [expect.stringMatching(/^app\.production\.config\.yaml\(3,1\): error tyfigo1001: /u)],
		});
	});

	it('reports recoverable problems alongside unrelated TypeScript errors', async () => {
		const result = await typeCheck({
			files: {
				'app.config.yaml': 'port: 80\nport: 81\nprototype: unsafe\nhost: ${1BAD}\n',
				'index.ts':
					"import config from './app.config.yaml';\nconst wrong: number = 'oops';\nexport { config, wrong };\n",
			},
		});
		expect(result.status).toBe(2);
		expect(result.output).toEqual([
			expect.stringMatching(/^app\.config\.yaml\(2,1\): error TS1360: .*tyfigo1002: Map keys must be unique/u),
			expect.stringMatching(/^app\.config\.yaml\(3,1\): error TS1360: .*tyfigo1012: Unsafe key 'prototype'/u),
			expect.stringMatching(
				/^app\.config\.yaml\(4,7\): error TS1360: .*tyfigo1007: Invalid placeholder '\$\{1BAD\}' at 'host'/u,
			),
			"index.ts(2,7): error TS2322: Type 'string' is not assignable to type 'number'.",
		]);
	});

	it('leaves other suffixes to another mapper', async () => {
		const result = await typeCheck({
			files: {
				'data.yaml': 'anything: [',
				'index.ts': [
					"import config from './app.config.yaml';",
					"import data from './data.yaml';",
					'const n: number = config.port;',
					'const other: true = data.other;',
					'export { n, other };',
					'',
				].join('\n'),
			},
			mappers: [
				{ package: 'other-mapper', extensions: ['.yaml'] },
				{ package: 'tyfigo', extensions },
			],
			packages: { 'other-mapper': join(fixtures, 'other-mapper') },
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('names the extensions it reads for a file of another extension', async () => {
		const result = await typeCheck({
			files: { 'data.csv': 'a,1\n', 'index.ts': "import data from './data.csv';\nexport { data };\n" },
			mappers: [{ package: 'tyfigo', extensions: ['.csv'] }],
		});
		expect(result).toEqual({
			status: 2,
			output: [
				`data.csv(1,1): error TS1360: Type '"tyfigo1005: data.csv is not a file tyfigo reads. tyfigo handles files ending in ${Object.keys(formatExtensions).join(', ')}"' does not satisfy the expected type 'never'.`,
			],
		});
	});

	it('types a .config directory file and reports an environment file error at its line when .yaml is claimed', async () => {
		const result = await typeCheck({
			files: {
				'.config/app.yaml': 'port: ${PORT:-3000}\ndb:\n  pool:\n    max: 5\n',
				'.config/app.production.yaml': 'db:\n  pool:\n    max: twenty\n',
				'index.ts': [
					"import config from './.config/app.yaml';",
					"import production from './.config/app.production.yaml';",
					'const port: number = config.port;',
					'const max: number = production.db.pool.max;',
					'// @ts-expect-error the port is a number',
					'const wrong: string = config.port;',
					'export { port, max, wrong };',
					'',
				].join('\n'),
			},
			mappers: [{ package: 'tyfigo', extensions: [...extensions, '.yaml'] }],
		});
		expect(result).toEqual({
			status: 2,
			output: [
				".config/app.production.yaml(3,5): error TS2322: Type 'string' is not assignable to type 'number'.",
			],
		});
	});

	it('selects the included .yaml registration for a config directory', async () => {
		const result = await typeCheck({
			files: {
				'.config/app.yaml': 'port: 3000\n',
				'data.yaml': 'name: fixture\n',
				'index.ts': [
					"import config from './.config/app.yaml';",
					"import data from './data.yaml';",
					'const port: number = config.port;',
					'const name: string = data.name;',
					'export { port, name };',
					'',
				].join('\n'),
			},
			mappers: [
				{ package: 'tyfigo', extensions: ['.yaml'], include: ['.config/**/*'] },
				{ package: 'tyfigo', extensions: ['.yaml'] },
			],
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('types any other file of a claimed extension as plain data', async () => {
		const result = await typeCheck({
			files: {
				'data.yaml': 'port: ${PORT:-3000}\ntags: [a, b]\n',
				'data.production.yaml': 'other: 1\n',
				'index.ts': [
					"import data from './data.yaml';",
					"import production from './data.production.yaml';",
					"import config from './app.config.yaml';",
					'const port: string = data.port;',
					'const tags: readonly string[] = data.tags;',
					'const other: number = production.other;',
					'const n: number = config.port;',
					'// @ts-expect-error the data is readonly and has strict keys',
					'const missing = data.missing;',
					'export { port, tags, other, n, missing };',
					'',
				].join('\n'),
			},
			mappers: [{ package: 'tyfigo', extensions: [...extensions, '.yaml'] }],
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('reports a parse error in a plain data file', async () => {
		const result = await typeCheck({
			files: { 'data.yaml': 'a: [\n', 'index.ts': "import data from './data.yaml';\nexport { data };\n" },
			mappers: [{ package: 'tyfigo', extensions: ['.yaml'] }],
		});
		expect(result).toEqual({
			status: 2,
			output: [expect.stringMatching(/^data\.yaml\(2,1\): error tyfigo1001: /u)],
		});
	});

	it('types INI, .properties and XML files and reports their errors at their lines', async () => {
		const result = await typeCheck({
			files: {
				'server.config.ini': 'port = 3000\n\n[db]\nhosts[] = a\nhosts[] = b\n',
				'server.production.config.ini': '[db]\nhosts[] = 1\n',
				'jvm.config.properties': 'heap.max = 512\nheap.gc = g1\n',
				'jvm.production.config.properties': 'heap.max = big\n',
				'site.config.xml': '<site lang="en">\n\t<debug>false</debug>\n</site>\n',
				'site.production.config.xml': '<site lang="de">\n\t<debug>no</debug>\n</site>\n',
				'index.ts': [
					"import server from './server.config.ini';",
					"import serverProduction from './server.production.config.ini';",
					"import jvm from './jvm.config.properties';",
					"import jvmProduction from './jvm.production.config.properties';",
					"import site from './site.config.xml';",
					"import siteProduction from './site.production.config.xml';",
					'const port: number = server.port;',
					'const hosts: readonly string[] = server.db.hosts;',
					'const max: number = jvm.heap.max;',
					"const lang: string = site.site['@lang'];",
					'const debug: boolean = site.site.debug;',
					'export { port, hosts, max, lang, debug, serverProduction, jvmProduction, siteProduction };',
					'',
				].join('\n'),
			},
		});
		expect(result).toEqual({
			status: 2,
			output: [
				"jvm.production.config.properties(1,6): error TS2322: Type 'string' is not assignable to type 'number'.",
				"server.production.config.ini(2,11): error TS2322: Type 'number' is not assignable to type 'string'.",
				"site.production.config.xml(2,3): error TS2322: Type 'string' is not assignable to type 'boolean | undefined'.",
			],
		});
	});

	it('reports a missing base file in the environment file', async () => {
		const result = await typeCheck({
			files: {
				'app.staging.config.toml': 'port = 1\n',
				'index.ts': "import staging from './app.staging.config.toml';\nexport { staging };\n",
			},
		});
		expect(result).toEqual({
			status: 2,
			output: [
				`app.staging.config.toml(1,1): error TS1360: Type '"tyfigo1003: Cannot read app.config.toml, the base file that app.staging.config.toml layers on. The base file is missing. If app.staging.config.toml is itself a base file, base names can't contain dots unless a contract maps them."' does not satisfy the expected type 'never'.`,
			],
		});
	});

	it('shows the original text of Alias keys and maps a root of the wrong type through satisfies', async () => {
		const result = await typeCheck({
			files: {
				'app.staging.config.yaml': 'my-key: 1\n"q-key": 2\n',
				'app.test.config.yaml': '- 1\n- 2\n',
				'index.ts':
					"import staging from './app.staging.config.yaml';\nimport test from './app.test.config.yaml';\nexport { staging, test };\n",
			},
		});
		expect(result.status).toBe(2);
		expect(result.output).toEqual([
			expect.stringMatching(
				/^app\.staging\.config\.yaml\(1,1\): error TS2353: .* and 'my-key' does not exist in type /u,
			),
			expect.stringMatching(
				/^app\.staging\.config\.yaml\(2,1\): error TS2353: .* and '"q-key"' does not exist in type /u,
			),
			expect.stringMatching(
				/^app\.test\.config\.yaml\(1,1\): error TS2559: Type 'number\[\]' has no properties in common /u,
			),
		]);
	});

	it('reports a loadConfig schema mismatch at the call site', async () => {
		const result = await typeCheck({
			files: {
				'index.ts': [
					"import { loadConfig } from 'tyfigo';",
					"import { z } from 'zod';",
					"import config from './app.config.yaml';",
					'const schema = z.object({ port: z.string() });',
					'export const loaded = loadConfig(config, schema);',
					'',
				].join('\n'),
			},
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result.status).toBe(2);
		expect(result.output[0]).toMatch(/^index\.ts\(5,34\): error TS2345: Argument of type /u);
		expect(result.output.slice(1)).toEqual([
			"  Types of property 'port' are incompatible.",
			"    Type 'number' is not assignable to type 'string'.",
		]);
	});

	describe('the tyfigo init template', () => {
		const initMappers = [
			{ package: 'tyfigo', options: { contracts: { 'config/app.config.yaml': 'config/app.ts' } } },
		];
		const usesInit = [
			"import config from './config/app.config.yaml';",
			"import production from './config/app.production.config.yaml';",
			'const port: number = config.server.port;',
			'const host: string = production.server.host;',
			'// @ts-expect-error the port is a number',
			'const wrong: string = config.server.port;',
			'export { port, host, wrong };',
			'',
		].join('\n');

		it('types a contract without a schema like its base file', async () => {
			const result = await typeCheck({
				files: { 'index.ts': usesInit },
				include: ['*.ts', 'config'],
				mappers: initMappers,
				setup: init('none'),
			});
			expect(result).toEqual({ status: 0, output: [] });
		});

		it('checks the layers of a contract without a schema against the base file', async () => {
			const result = await typeCheck({
				files: { 'index.ts': usesInit },
				include: ['*.ts', 'config'],
				mappers: initMappers,
				setup: (project) => {
					init('none')(project);
					writeFileSync(
						join(project, 'config/app.production.config.yaml'),
						'server:\n  host: 0.0.0.0\n  hostname: x\nlog:\n  level: 1\n',
					);
				},
			});
			expect(result.status).toBe(2);
			expect(result.output).toEqual([
				expect.stringMatching(
					/^config\/app\.production\.config\.yaml\(3,3\): error TS2353: .*'hostname' does not exist in type /u,
				),
				"config/app.production.config.yaml(5,3): error TS2322: Type 'number' is not assignable to type 'string'.",
			]);
		});

		it.each(['zod', 'valibot', 'arktype'])('types the %s template by its schema', async (schema) => {
			const result = await typeCheck({
				files: {
					'index.ts': `${usesInit}// @ts-expect-error the level is one of four names\nexport const level: 'trace' = config.log.level;\n`,
				},
				include: ['*.ts', 'config'],
				mappers: initMappers,
				packages: { [schema]: join(root, 'node_modules', schema) },
				setup: init(schema),
			});
			expect(result).toEqual({ status: 0, output: [] });
		});
	});

	it('types a whole-value placeholder by its default when the contract does not declare the variable', async () => {
		const result = await typeCheck({
			files: {
				'app.ts': contract.replace('\tenv: { PORT: z.coerce.number() },\n', ''),
				'app.config.yaml': 'mode: development\nport: ${PORT:-3000}\n',
				'app.production.config.yaml': 'port: ${PORT}\n',
				'index.ts': "import config from './app.config.yaml';\nexport const port: number = config.port;\n",
			},
			include: ['*.ts', '*.yaml'],
			mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('checks the default of an undeclared variable in a non-base layer by its kind', async () => {
		// A declared variable's default is typed by its decoder's output, and `tyfigo check` decodes it.
		const result = await typeCheck({
			files: {
				'app.ts': contract.replace('\tenv: { PORT: z.coerce.number() },\n', ''),
				'app.config.yaml': 'mode: development\nport: 3000\n',
				'app.production.config.yaml': 'port: ${PORT:-oops}\n',
				'index.ts': "import config from './app.production.config.yaml';\nexport { config };\n",
			},
			mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result.status).toBe(2);
		expect(result.output).toEqual([
			expect.stringMatching(
				/^app\.production\.config\.yaml\(1,1\): error TS2322: Type 'string' is not assignable to type /u,
			),
		]);
	});

	it('checks a default in a layer without a contract against the base value', async () => {
		// A string base keeps the text, so any default works there.
		const valid =
			'name: ${NAME:-123}\nport: ${PORT:-8080}\ndebug: ${DEBUG:-true}\ndb:\n  pool:\n    max: ${MAX:-20}\n';
		expect(await uncontractedLayer(valid)).toEqual({ status: 0, output: [] });
		expect(
			await uncontractedLayer('port: ${PORT:-abc}\ndebug: ${DEBUG:-1}\ndb:\n  pool:\n    max: ${MAX:-x}\n'),
		).toEqual({
			status: 2,
			output: [
				"app.production.config.yaml(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
				"app.production.config.yaml(2,1): error TS2322: Type 'number' is not assignable to type 'boolean | undefined'.",
				"app.production.config.yaml(5,5): error TS2322: Type 'string' is not assignable to type 'number'.",
			],
		});
	});

	describe('a layer whose base file exists only where the app runs', () => {
		it('is typed by a contract with a schema', async () => {
			const result = await typeCheck({
				files: withoutBase(contract),
				mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }],
				packages: { zod: join(root, 'node_modules/zod') },
			});
			expect(result).toEqual({ status: 0, output: [] });
		});

		it('is an error with a contract without a schema', async () => {
			const result = await typeCheck({
				files: withoutBase(
					"import { defineConfig } from 'tyfigo';\nexport default defineConfig({ file: '/srv/app.config.yaml' });\n",
				),
				mappers: [{ package: 'tyfigo', extensions, options: { contracts: { 'app.config.yaml': 'app.ts' } } }],
			});
			expect(result).toEqual({
				status: 2,
				output: [
					expect.stringMatching(
						/^app\.production\.config\.yaml\(1,1\): error TS1360: .*tyfigo1003: Cannot read app\.config\.yaml, the base file that app\.production\.config\.yaml layers on\. A contract without a schema types its layers by the base file\./u,
					),
				],
			});
		});
	});

	describe('a dotted base file name from the contracts option', () => {
		it('type checks when the base is in the program but not imported', async () => {
			expect(await dotted('export {};\n')).toEqual({ status: 0, output: [] });
		});

		it('types its environment layers by the contract', async () => {
			const index = [
				"import production from './my.app.production.config.yaml';",
				"export const mode: 'development' | 'production' = production.mode;",
				'export const port: number = production.port;',
				'',
			].join('\n');
			expect(await dotted(index)).toEqual({ status: 0, output: [] });
			const staging = await typeCheck({
				files: {
					'app.ts': contract.replace("'/project/app.config.yaml'", "'/project/my.app.config.yaml'"),
					'my.app.config.yaml': 'mode: development\nport: 3000\n',
					'my.app.production.config.yaml': 'mode: staging\n',
					'index.ts': index,
				},
				mappers: [
					{ package: 'tyfigo', extensions, options: { contracts: { 'my.app.config.yaml': 'app.ts' } } },
				],
				packages: { zod: join(root, 'node_modules/zod') },
			});
			expect(staging.output).toEqual([
				`my.app.production.config.yaml(1,1): error TS2322: Type '"staging"' is not assignable to type '"development" | "production" | undefined'.`,
			]);
		});

		it('is an error to use the base file imported directly', async () => {
			const result = await dotted(
				"import config from './my.app.config.yaml';\nexport const port: number = config.port;\n",
			);
			expect(result).toEqual({
				status: 2,
				output: ["index.ts(2,36): error TS2339: Property 'port' does not exist on type 'unique symbol'."],
			});
		});

		it('rejects treating a dotted base sentinel as an object value', async () => {
			const result = await dotted(
				[
					"import config from './my.app.config.yaml';",
					'const use = (value: object) => value;',
					'// @ts-expect-error dotted bases must be loaded through their contract',
					'use(config);',
					'// @ts-expect-error dotted bases must be loaded through their contract',
					'const copy = { ...config };',
					'export { copy };',
					'',
				].join('\n'),
			);
			expect(result).toEqual({ status: 0, output: [] });
		});
	});

	it('keeps a dotted base file name with a line break inside its comment', async () => {
		const name = "my.app\nexport const injected: number = 'x';\n.config.yaml";
		const result = await typeCheck({
			files: {
				'app.ts': contract.replace("'/project/app.config.yaml'", JSON.stringify(`/project/${name}`)),
				[name]: 'mode: development\nport: 3000\n',
				'index.ts': 'export {};\n',
			},
			include: ['*.ts', '*.yaml'],
			mappers: [{ package: 'tyfigo', extensions, options: { contracts: { [name]: 'app.ts' } } }],
			packages: { zod: join(root, 'node_modules/zod') },
		});
		expect(result).toEqual({ status: 0, output: [] });
	});

	it('explains a dotted base file name without a contract', async () => {
		const result = await typeCheck({
			files: {
				'my.app.config.yaml': 'port: 3000\n',
				'index.ts': "import config from './my.app.config.yaml';\nexport { config };\n",
			},
		});
		expect(result).toEqual({
			status: 2,
			output: [
				`my.app.config.yaml(1,1): error TS1360: Type '"tyfigo1003: Cannot read my.config.yaml, the base file that my.app.config.yaml layers on. The base file is missing. If my.app.config.yaml is itself a base file, base names can't contain dots unless a contract maps them."' does not satisfy the expected type 'never'.`,
			],
		});
	});
});
