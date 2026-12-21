import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { imports, tyfigo } from './helpers.ts';

import { makeProject } from '../helpers.ts';

const secret = 'sentinel-secret-41d2e8';

const fixture = {
	'package.json': '{ "type": "module" }',
	'config/app.ts': `import { defineConfig } from '${imports.tyfigo}';
import { z } from '${imports.zod}';

export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	environments: ['development', 'production'],
	env: { PORT: z.coerce.number(), API_KEY: z.string(), SENTRY_DSN: z.url().optional() },
});
`,
	'config/app.config.yaml': [
		'server:',
		'  host: localhost',
		'  port: ${PORT:-3000}',
		'api:',
		'  key: ${API_KEY}',
		'  url: https://api.example.com',
		'pin: ${PIN}',
		'flag: ${FLAG}',
		'',
	].join('\n'),
	'config/app.production.config.yaml': 'server:\n  host: 0.0.0.0\napi:\n  url: https://api.example.org\n',
	'config/app.local.config.yaml': 'server:\n  host: dev.local\n',
};

describe('tyfigo explain', () => {
	it('prints the winning file, what it overrides and where the value comes from', async () => {
		const root = await makeProject(fixture);
		const result = tyfigo(['explain', 'server.host', 'config/app.ts', '--env', 'production'], root);
		expect(result.stdout).toBe(
			[
				'server.host in config/app.ts (production)',
				'  set by       config/app.production.config.yaml:2',
				'  overrides    config/app.config.yaml:2',
				'  from         literal value',
				'',
			].join('\n'),
		);
		expect(result.status).toBe(0);

		const local = tyfigo(['explain', 'server.host', 'config/app.ts', '--env', 'development'], root);
		expect(local.stdout).toContain(
			'  set by       config/app.local.config.yaml:2\n  overrides    config/app.config.yaml:2\n',
		);
	});

	it('tells a default from an environment variable, and shows values that are not secrets', async () => {
		const root = await makeProject(fixture);
		const unset = tyfigo(['explain', 'server.port', 'config/app.ts'], root);
		expect(unset.stdout).toContain('  from         default of ${PORT:-…}, because PORT is unset\n');
		expect(unset.stdout).not.toContain('value');

		const set = tyfigo(['explain', 'server.port', 'config/app.ts', '--show-values'], root, { PORT: '8080' });
		expect(set.stdout).toContain('  from         environment variable PORT\n  value        "[redacted]"\n');

		const defaulted = tyfigo(['explain', 'server.port', 'config/app.ts', '--show-values'], root);
		expect(defaulted.stdout).toContain('  value        3000\n');
	});

	it('redacts environment values inside objects', async () => {
		const root = await makeProject(fixture);
		const result = tyfigo(['explain', 'api', 'config/app.ts', '--show-values', '--env', 'production'], root, {
			API_KEY: secret,
		});
		expect(result.stdout).toBe(
			[
				'api in config/app.ts (production)',
				'  merged from  config/app.config.yaml:4',
				'  merged from  config/app.production.config.yaml:3',
				'  from         object',
				'  value        {',
				'                 "key": "[redacted]",',
				'                 "url": "https://api.example.org"',
				'               }',
				'',
			].join('\n'),
		);
		expect(result.stdout).not.toContain(secret);
	});

	it('redacts every scalar reached by a set variable in show-values output', async () => {
		const root = await makeProject(fixture);
		const pin = tyfigo(['explain', 'pin', 'config/app.ts', '--show-values'], root, { PIN: '4821' });
		const flag = tyfigo(['explain', 'flag', 'config/app.ts', '--show-values'], root, { FLAG: 'on' });
		expect(pin.stdout).toContain('  value        "[redacted]"\n');
		expect(flag.stdout).toContain('  value        "[redacted]"\n');
	});

	it('exits 1 for a path the config does not have, and 2 without one', async () => {
		const root = await makeProject(fixture);
		const missing = tyfigo(['explain', 'server.missing', 'config/app.ts'], root);
		expect(missing.stderr).toBe("'server.missing' is not in the config of config/app.ts\n");
		expect(missing.status).toBe(1);
		expect(tyfigo(['explain'], root).status).toBe(2);
	});
});

describe('tyfigo env example', () => {
	it('prints every declared variable, marks optional ones and never prints values', async () => {
		const root = await makeProject(fixture);
		const result = tyfigo(['env', 'example', 'config/app.ts'], root, { API_KEY: secret, PORT: '8080' });
		expect(result.stdout).toBe('PORT=\nAPI_KEY=\n# optional\nSENTRY_DSN=\n');
		expect(result.status).toBe(0);
		expect(tyfigo(['env', 'config/app.ts'], root).status).toBe(2);
	});
});

describe('tyfigo init', () => {
	it.each(['yaml', 'toml', 'jsonc'])('creates a %s config that passes tyfigo check', async (format) => {
		const root = await makeProject({ 'package.json': '{ "type": "module" }' });
		const result = tyfigo(['init', '--format', format, '--schema', 'none'], root);
		expect(result.stdout).toContain(`created config/app.config.${format}\n`);
		expect(result.stdout).toContain('The contract has no schema.');
		expect(result.stdout).toContain(
			`"contracts": {\n\t\t\t\t\t"config/app.config.${format}": "config/app.ts"\n\t\t\t\t}`,
		);
		expect(result.status).toBe(0);

		const contract = join(root, 'config/app.ts');
		await writeFile(contract, (await readFile(contract, 'utf8')).replace("'tyfigo'", `'${imports.tyfigo}'`));
		const check = tyfigo(['check', 'config/app.ts', '--process-env'], root, { PORT: '8080' });
		expect(check.stdout).toBe(
			'ok   config/app.ts (development)\nok   config/app.ts (test)\nok   config/app.ts (production)\n',
		);
	});

	it.each(['zod', 'valibot', 'arktype'])('writes a %s schema that passes tyfigo check', async (schema) => {
		const root = await makeProject({ 'package.json': '{ "type": "module" }' });
		const result = tyfigo(['init', '--schema', schema], root);
		expect(result.stdout).toContain(`The contract validates with ${schema}.`);
		const contract = join(root, 'config/app.ts');
		const source = await readFile(contract, 'utf8');
		expect(source).toContain(`from '${schema}';`);
		await writeFile(
			contract,
			source
				.replace("'tyfigo'", `'${imports.tyfigo}'`)
				.replace(`'${schema}'`, `'${import.meta.resolve(schema)}'`),
		);
		const check = tyfigo(['check', 'config/app.ts'], root);
		expect(check.stdout).toBe(
			'ok   config/app.ts (development)\nok   config/app.ts (test)\nok   config/app.ts (production)\n',
		);
		const invalid = tyfigo(['check', 'config/app.ts', '--process-env', '--env', 'production'], root, { PORT: '0' });
		expect(invalid.stdout).toMatch(/^config\/app\.config\.yaml:4:9 \[invalid-variable\] /mu);
	});

	it('uses the schema library the project has installed', async () => {
		const root = await makeProject({ 'package.json': '{ "type": "module" }' });
		await mkdir(join(root, 'node_modules'));
		await symlink(
			join(import.meta.dirname, '../../node_modules/valibot'),
			join(root, 'node_modules/valibot'),
			'dir',
		);
		const result = tyfigo(['init'], root);
		expect(result.stdout).toContain('The contract validates with valibot.');
		expect(await readFile(join(root, 'config/app.ts'), 'utf8')).toContain("import * as v from 'valibot';");
	});

	it('prefers a supported library listed by the nearest package manifest', async () => {
		const root = await makeProject({ 'package.json': '{ "dependencies": { "zod": "^4" } }' });
		await mkdir(join(root, 'node_modules'));
		await symlink(
			join(import.meta.dirname, '../../node_modules/valibot'),
			join(root, 'node_modules/valibot'),
			'dir',
		);
		const result = tyfigo(['init'], root);
		expect(result.stdout).toContain('The contract validates with zod.');
	});

	it('writes into --dir and refuses to overwrite', async () => {
		const root = await makeProject({ 'settings/app.config.yaml': 'keep: me\n' });
		const result = tyfigo(['init', '--dir', 'settings'], root);
		expect(result.stderr).toBe('tyfigo: Refusing to overwrite settings/app.config.yaml\n');
		expect(result.status).toBe(1);
		expect(await readFile(join(root, 'settings/app.config.yaml'), 'utf8')).toBe('keep: me\n');
		await expect(readFile(join(root, 'settings/app.ts'), 'utf8')).rejects.toThrow();
		expect(tyfigo(['init', '--format', 'xml'], root).status).toBe(2);
	});
});

describe('a contract that fails to import', () => {
	it('hides the message of an error the contract threw, which may hold a secret', async () => {
		const root = await makeProject({ 'config/app.ts': 'throw new TypeError(process.env.API_KEY);\n' });
		for (const command of ['check', 'explain']) {
			const result = tyfigo([command, ...(command === 'explain' ? ['server.port'] : []), 'config/app.ts'], root, {
				API_KEY: secret,
			});
			expect(result.stderr).not.toContain(secret);
			expect(result.stderr).toMatch(
				/^tyfigo: Cannot import contract \S+app\.ts: it threw a TypeError\. The message is hidden because it may hold a secret/u,
			);
			expect(result.status).toBe(2);
		}
	});

	it('says a module is missing without naming it, since the name can come from the environment', async () => {
		const root = await makeProject({ 'config/app.ts': "import 'tyfigo-missing-package';\n" });
		expect(tyfigo(['check', 'config/app.ts'], root).stderr).toContain(": a module it imports can't be found.");
	});

	it.each([
		"const error = new Error(process.env.API_KEY);\nerror.code = 'ERR_MODULE_NOT_FOUND';\nthrow error;\n",
		'export default new Proxy({}, { get() { throw new Error(process.env.API_KEY); } });\n',
		'throw new Proxy(new Error(), { getPrototypeOf() { throw new Error(process.env.API_KEY); } });\n',
	])('hides a secret the contract throws in case %#', async (code) => {
		const root = await makeProject({ 'config/app.ts': code });
		const result = tyfigo(['check', 'config/app.ts'], root, { API_KEY: secret });
		expect(result.stderr).not.toContain(secret);
		expect(result.stderr).toContain('Cannot import contract');
		expect(result.status).toBe(2);
	});
});
