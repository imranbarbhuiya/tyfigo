import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	badValue,
	configDirectoryFixture,
	configDirectoryMerged,
	fixture,
	formatsFixture,
	formatsMerged,
	merged,
	run,
} from './spawn.ts';

import { makeProject } from '../helpers.ts';

const register = fileURLToPath(new URL('../../src/register.ts', import.meta.url));

beforeEach(() => {
	vi.stubEnv('NODE_ENV', 'production');
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe('node --import tyfigo/register', () => {
	it('imports the merged config with the environment file and .env', async () => {
		const root = await makeProject(fixture);
		const result = run('node', ['--import', register, 'main.ts'], root);
		expect(result.stderr).toBe('');
		expect(JSON.parse(result.stdout)).toEqual(merged);
	});

	it('rejects a base file name with dots, which the content mapper reads as a layer', async () => {
		const root = await makeProject({
			...fixture,
			'config/my.app.config.yaml': 'port: 3000\n',
			'dotted.ts': "import config from './config/my.app.config.yaml';\nconsole.log(config);\n",
		});
		const result = run('node', ['--import', register, 'dotted.ts'], root);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			"A config import names a base file, and a base file's name can't contain dots: my.app.config.yaml reads as a layer of my.config.yaml. Import the base file, rename this one (for example my-app.config.yaml), or load it through a contract. (unsupported-file)",
		);
	});

	it('requires a config file from CommonJS', async () => {
		const root = await makeProject({
			...fixture,
			'main.cjs': "console.log(JSON.stringify(require('./config/cache.config.toml').default));\n",
		});
		const result = run('node', ['--import', register, 'main.cjs'], root);
		expect(result.stderr).toBe('');
		expect(JSON.parse(result.stdout)).toEqual({ ttl: 60 });
	});

	it('leaves plain .yaml imports to Node', async () => {
		const root = await makeProject(fixture);
		const result = run('node', ['--import', register, 'plain.ts'], root);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('ERR_UNKNOWN_FILE_EXTENSION');
	});

	it('imports files in a .config directory and leaves other .yaml files to Node', async () => {
		const root = await makeProject(configDirectoryFixture);
		const result = run('node', ['--import', register, 'main.ts'], root);
		expect(result.stderr).toBe('');
		expect(JSON.parse(result.stdout)).toEqual(configDirectoryMerged);

		const plain = run('node', ['--import', register, 'plain.ts'], root);
		expect(plain.status).toBe(1);
		expect(plain.stderr).toContain('ERR_UNKNOWN_FILE_EXTENSION');
	});

	it('imports INI, .properties and XML config files with their layers', async () => {
		const root = await makeProject(formatsFixture);
		const result = run('node', ['--import', register, 'formats.ts'], root);
		expect(result.stderr).toBe('');
		expect(JSON.parse(result.stdout)).toEqual(formatsMerged);
	});

	it('fails with the file, line and column of a bad value', async () => {
		const root = await makeProject(fixture);
		const result = run('node', ['--import', register, 'bad.ts'], root);
		expect(result.status).toBe(1);
		expect(result.stderr).toMatch(badValue);
	});
});

it('can import a base provided only at runtime by the mount', async () => {
	const root = await makeProject({
		'main.ts': "import config from './config/app.config.yaml'; console.log(JSON.stringify(config))",
		'mounted/app.config.yaml': 'name: mounted',
		'mounted/app.qa.config.yaml': 'name: qa',
	});
	vi.stubEnv('APP_ENV', 'qa');
	vi.stubEnv('TYFIGO_CONFIG_DIR', join(root, 'mounted'));
	const result = run('node', ['--import', register, 'main.ts'], root);
	expect(result.stderr).toBe('');
	expect(JSON.parse(result.stdout)).toEqual({ name: 'qa' });
});

it('rejects an unsafe APP_ENV without reflecting it', async () => {
	const root = await makeProject(fixture);
	vi.stubEnv('APP_ENV', '../../sentinel-secret');
	const result = run('node', ['--import', register, 'main.ts'], root);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('invalid-environment');
	expect(result.stderr).not.toContain('sentinel-secret');
});

it('loads the core and validates a Standard Schema with Effect unavailable', async () => {
	const main = new URL('../../src/index.ts', import.meta.url).href;
	const root = await makeProject({
		...fixture,
		'verify.ts': [
			"import { registerHooks } from 'node:module';",
			"registerHooks({ resolve(id, context, next) { if (id === 'effect' || id.startsWith('effect/')) throw new Error('unexpected Effect dependency'); return next(id, context); } });",
			`const {loadConfig,loadEnv} = await import(${JSON.stringify(main)});`,
			"const { default: config } = await import('./config/app.config.yaml');",
			"const schema = { '~standard': { version: 1, vendor: 'test', validate: (value) => ({value}) } };",
			'console.log(JSON.stringify([loadConfig(config,schema).port,loadEnv(schema,{env:{},envFiles:false})]));',
		].join('\n'),
	});
	const result = run('node', ['--import', register, 'verify.ts'], root);
	expect(result.stderr).toBe('');
	expect(JSON.parse(result.stdout)).toEqual([9_090, {}]);
});
