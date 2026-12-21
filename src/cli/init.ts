import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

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

const contractSource = (format: InitFormat) =>
	[
		"import { defineConfig } from 'tyfigo';",
		'',
		'// Add `schema` to validate the merged config, and `env` to declare and decode environment variables,',
		'// with any Standard Schema library (Zod, Valibot, ArkType) or Effect Schema.',
		'export default defineConfig({',
		`\tfile: new URL('./app.config.${format}', import.meta.url),`,
		"\tenvironments: ['development', 'test', 'production'],",
		'});',
		'',
	].join('\n');

const toPosix = (path: string) => path.split(sep).join('/');

export interface InitResult {
	readonly files: readonly string[];
	readonly snippet: string;
}

/**
 * Writes a contract and its base and production files. Writes nothing when any of them exists.
 */
export const init = (cwd: string, dir: string, format: InitFormat): InitResult => {
	const directory = resolve(cwd, dir);
	const files = {
		[join(directory, 'app.ts')]: contractSource(format),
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
	return { files: Object.keys(files).map((file) => relative(cwd, file)), snippet };
};
