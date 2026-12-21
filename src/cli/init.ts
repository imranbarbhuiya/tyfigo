import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { isFile } from '../core/files.ts';

export const initFormats = ['yaml', 'toml', 'jsonc'] as const;

export type InitFormat = (typeof initFormats)[number];

const templates: Readonly<Record<InitFormat, { readonly base: string; readonly production: string }>> = {
	yaml: {
		base: [
			'name: my-app',
			'server:',
			'  host: localhost',
			'  port: ${PORT:-3000}',
			'log:',
			'  level: debug',
			'',
		].join('\n'),
		production: ['server:', '  host: 0.0.0.0', 'log:', '  level: info', ''].join('\n'),
	},
	toml: {
		base: [
			'name = "my-app"',
			'',
			'[server]',
			'host = "localhost"',
			'port = "${PORT:-3000}"',
			'',
			'[log]',
			'level = "debug"',
			'',
		].join('\n'),
		production: ['[server]', 'host = "0.0.0.0"', '', '[log]', 'level = "info"', ''].join('\n'),
	},
	jsonc: {
		base: [
			'{',
			'\t"name": "my-app",',
			'\t"server": {',
			'\t\t"host": "localhost",',
			'\t\t// A number from PORT, or 3000 when it is unset.',
			'\t\t"port": "${PORT:-3000}",',
			'\t},',
			'\t"log": { "level": "debug" },',
			'}',
			'',
		].join('\n'),
		production: ['{', '\t"server": { "host": "0.0.0.0" },', '\t"log": { "level": "info" },', '}', ''].join('\n'),
	},
};

export const initSchemas = ['zod', 'valibot', 'arktype', 'none'] as const;

export type InitSchema = (typeof initSchemas)[number];

type SchemaLibrary = Exclude<InitSchema, 'none'>;

const schemaSources: Readonly<Record<SchemaLibrary, { readonly imports: string; readonly body: readonly string[] }>> = {
	zod: {
		imports: "import { z } from 'zod';",
		body: [
			'\tenv: { PORT: z.coerce.number().int().positive() },',
			'\tschema: z.object({',
			'\t\tname: z.string(),',
			'\t\tserver: z.object({ host: z.string(), port: z.number().int().positive() }),',
			"\t\tlog: z.object({ level: z.enum(['debug', 'info', 'warn', 'error']) }),",
			'\t}),',
		],
	},
	valibot: {
		imports: "import * as v from 'valibot';",
		body: [
			'\tenv: { PORT: v.pipe(v.string(), v.toNumber(), v.integer(), v.minValue(1)) },',
			'\tschema: v.object({',
			'\t\tname: v.string(),',
			'\t\tserver: v.object({ host: v.string(), port: v.pipe(v.number(), v.integer(), v.minValue(1)) }),',
			"\t\tlog: v.object({ level: v.picklist(['debug', 'info', 'warn', 'error']) }),",
			'\t}),',
		],
	},
	arktype: {
		imports: "import { type } from 'arktype';",
		body: [
			"\tenv: { PORT: type('string.integer.parse').to('number.integer > 0') },",
			'\tschema: type({',
			"\t\tname: 'string',",
			"\t\tserver: { host: 'string', port: 'number.integer > 0' },",
			"\t\tlog: { level: \"'debug' | 'info' | 'warn' | 'error'\" },",
			'\t}),',
		],
	},
};

const contractSource = (format: InitFormat, schema: InitSchema) => {
	const library = schema === 'none' ? undefined : schemaSources[schema];
	return [
		"import { defineConfig } from 'tyfigo';",
		...(library
			? [library.imports]
			: [
					'',
					`// Without a schema, layers can only override the keys of app.config.${format}, with values of the same kind, and load()`,
					'// returns unknown. Add `schema` to validate the merged config and type it, and `env` to declare and decode',
					'// environment variables, with any Standard Schema library (Zod, Valibot, ArkType) or Effect Schema.',
				]),
		'',
		'export default defineConfig({',
		`\tfile: new URL('./app.config.${format}', import.meta.url),`,
		"\tenvironments: ['development', 'test', 'production'],",
		...(library?.body ?? []),
		'});',
		'',
	].join('\n');
};

/**
 * The first schema library installed where `cwd` resolves packages, or `none`.
 */
export const detectSchema = (cwd: string): InitSchema => {
	const libraries = ['zod', 'valibot', 'arktype'] as const;
	const start = resolve(cwd);
	for (let directory = start; ; directory = dirname(directory)) {
		const manifest = join(directory, 'package.json');
		if (isFile(manifest)) {
			try {
				const packageJson = JSON.parse(readFileSync(manifest, 'utf8')) as {
					readonly dependencies?: Record<string, unknown>;
					readonly devDependencies?: Record<string, unknown>;
				};
				const listed = libraries.find(
					(name) =>
						Object.hasOwn(packageJson.dependencies ?? {}, name) ||
						Object.hasOwn(packageJson.devDependencies ?? {}, name),
				);
				if (listed) return listed;
			} catch {
				// A malformed package manifest should not stop init from checking installed packages.
			}
			break;
		}
		if (dirname(directory) === directory) break;
	}
	for (let directory = start; ; directory = dirname(directory)) {
		const library = libraries.find((name) => isFile(join(directory, 'node_modules', name, 'package.json')));
		if (library) return library;
		if (dirname(directory) === directory) break;
	}
	return 'none';
};

const toPosix = (path: string) => path.split(sep).join('/');

export interface InitResult {
	readonly files: readonly string[];
	readonly snippet: string;
	readonly schema: InitSchema;
}

/**
 * Writes a contract and its base and production files. Writes nothing when any of them exists. The contract validates with
 * `schema`, which defaults to the first of Zod, Valibot and ArkType that is installed.
 */
export const init = (cwd: string, dir: string, format: InitFormat, schema = detectSchema(cwd)): InitResult => {
	const directory = resolve(cwd, dir);
	const files = {
		[join(directory, 'app.ts')]: contractSource(format, schema),
		[join(directory, `app.config.${format}`)]: templates[format].base,
		[join(directory, `app.production.config.${format}`)]: templates[format].production,
	};
	const existing = Object.keys(files).filter((file) => isFile(file));
	if (existing.length > 0) {
		throw new Error(`Refusing to overwrite ${existing.map((file) => relative(cwd, file)).join(', ')}`);
	}
	mkdirSync(directory, { recursive: true });
	for (const [file, text] of Object.entries(files)) writeFileSync(file, text, { flag: 'wx' });
	const base = toPosix(relative(cwd, join(directory, `app.config.${format}`)));
	const contract = toPosix(relative(cwd, join(directory, 'app.ts')));
	const snippet = JSON.stringify(
		{ contentMappers: [{ package: 'tyfigo', options: { contracts: { [base]: contract } } }] },
		null,
		'\t',
	);
	return { files: Object.keys(files).map((file) => relative(cwd, file)), snippet, schema };
};
