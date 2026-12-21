import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { processEnv, readEnv } from '../../src/core/env.ts';
import { makeProject } from '../helpers.ts';

describe('readEnv', () => {
	it('applies .env files in order and puts the real environment on top', async () => {
		const root = await makeProject({
			'package.json': '{}',
			'.env': 'A=env\nB=env\nC=env\nD=env\nE=env',
			'.env.local': 'B=local\nC=local\nD=local\nE=local',
			'.env.production': 'C=production\nD=production\nE=production',
			'.env.production.local': 'D=production-local\nE=production-local',
			'.env.staging': 'A=staging',
		});
		const result = readEnv(join(root, 'app.config.yaml'), {
			environment: 'production',
			env: { E: 'real', F: 'real' },
		});
		expect(result.variables).toEqual({
			A: 'env',
			B: 'local',
			C: 'local',
			D: 'production-local',
			E: 'real',
			F: 'real',
		});
		expect(result.files).toEqual(
			['.env', '.env.production', '.env.local', '.env.production.local'].map((name) => join(root, name)),
		);
	});

	it('reads only .env and .env.local without an environment', async () => {
		const root = await makeProject({ 'package.json': '{}', '.env': 'A=1', '.env.production': 'A=2' });
		const result = readEnv(join(root, 'app.config.yaml'), { env: {} });
		expect(result.variables).toEqual({ A: '1' });
	});

	it('looks next to the base file first, then at the project root', async () => {
		const root = await makeProject({
			'package.json': '{}',
			'.env': 'A=root\nB=root',
			'.env.local': 'C=root-local',
			'config/.env': 'A=config',
		});
		const result = readEnv(join(root, 'config/app.config.yaml'), { env: {} });
		expect(result.variables).toEqual({ A: 'config', C: 'root-local' });
		expect(result.files).toEqual([join(root, 'config/.env'), join(root, '.env.local')]);
	});

	it('does not write process.env', async () => {
		const root = await makeProject({ 'package.json': '{}', '.env': 'TYFIGO_TEST_ONLY=1' });
		readEnv(join(root, 'app.config.yaml'));
		expect(processEnv().TYFIGO_TEST_ONLY).toBeUndefined();
	});
});

it('skips .env.local in test and disables all discovery on request', async () => {
	const root = await makeProject({
		'.env': 'BASE=base',
		'.env.test': 'A=test\nB=test',
		'.env.local': 'A=local\nBAD=true',
		'.env.test.local': 'B=override',
	});
	const file = join(root, 'app.config.yaml');
	const env = { APP_ENV: 'test', NODE_ENV: 'production' };
	const result = readEnv(file, { env });
	expect(result.files).toEqual(['.env', '.env.test', '.env.test.local'].map((name) => join(root, name)));
	expect(result.variables).toEqual({ ...env, BASE: 'base', A: 'test', B: 'override' });
	expect(readEnv(file, { env, envFiles: false })).toEqual({ variables: env, files: [], problems: [] });
});

it("rejects 'local' as an environment, which would read .env.local.local", async () => {
	const root = await makeProject({ '.env.local.local': 'A=1', '.env': 'A=0' });
	const result = readEnv(join(root, 'app.config.yaml'), { env: { APP_ENV: 'LOCAL' } });
	expect(result.files).toEqual([]);
	expect(result.problems).toMatchObject([{ code: 'invalid-environment' }]);
});

it('rejects unsafe environment names before looking for dotenv files', async () => {
	const root = await makeProject({ '.env': 'BAD=secret-sentinel' });
	const result = readEnv(join(root, 'app.config.yaml'), { env: { APP_ENV: '../../secret-sentinel' } });
	expect(result.files).toEqual([]);
	expect(result.problems).toMatchObject([{ code: 'invalid-environment' }]);
	expect(JSON.stringify(result.problems)).not.toContain('secret-sentinel');
});
