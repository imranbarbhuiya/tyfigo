import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fixtureFiles, usePackage, useRuntime } from './helpers.ts';

import { typeCheck, withTyfigo } from '../../src/plugins/next.ts';
import { turbopackGlobs } from '../../src/plugins/turbopack.ts';
import { makeProject } from '../helpers.ts';

const runtime = useRuntime();
const pkg = usePackage();
const repository = fileURLToPath(new URL('../../', import.meta.url));
const next = join(repository, 'node_modules/next/dist/bin/next');
const plugin = join(repository, 'src/plugins/next.ts');

const projects: string[] = [];

beforeEach(() => {
	vi.stubEnv('NEXT_TELEMETRY_DISABLED', '1');
	vi.stubEnv('NODE_ENV', 'production');
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(projects.splice(0).map(async (directory) => rm(directory, { recursive: true, force: true })));
});

afterAll(async () => {
	await rm(join(repository, '.tmp'), { recursive: true, force: true });
});

const files = (clientConfig: string): Record<string, string> => ({
	...fixtureFiles,
	'package.json': '{ "name": "fixture", "private": true, "type": "module" }',
	'next.config.mjs': `import { withTyfigo } from ${JSON.stringify(plugin)};\n\nexport default withTyfigo({ experimental: { cpus: 1 } }, { runtime: './runtime.mjs' });\n`,
	'app/layout.jsx':
		'export default function Layout({ children }) {\n\treturn <html><body>{children}</body></html>;\n}\n',
	'app/client.jsx': `'use client';\nimport config from '../${clientConfig}';\n\nexport function Client() {\n\treturn <p id="client">{JSON.stringify(config)}</p>;\n}\n`,
	'app/page.jsx':
		"import config from '../server.config.yaml';\nimport { Client } from './client.jsx';\n\nexport default function Page() {\n\treturn <main><p id=\"server\">{JSON.stringify(config)}</p><Client /></main>;\n}\n",
});

/**
 * Next.js and Turbopack only resolve files inside the project root they detect from the lockfile, so the fixture lives in this
 * repository instead of the system temporary directory.
 */
const makeNextFixture = async (clientConfig: string) => {
	await mkdir(join(repository, '.tmp'), { recursive: true });
	const fixture = await mkdtemp(join(repository, '.tmp', 'next-'));
	projects.push(fixture);
	for (const [name, content] of Object.entries(files(clientConfig))) {
		await mkdir(dirname(join(fixture, name)), { recursive: true });
		await writeFile(join(fixture, name), content);
	}
	await copyFile(runtime.path, join(fixture, 'runtime.mjs'));
	return fixture;
};

const nextBuild = async (fixture: string, flags: readonly string[]) => {
	try {
		await promisify(execFile)(process.execPath, [next, 'build', ...flags], { cwd: fixture });
		return '';
	} catch (error) {
		const { stdout, stderr } = error as { stdout: string; stderr: string };
		return `${stdout}\n${stderr}`;
	}
};

const readTree = async (directory: string): Promise<string> => {
	const entries = await readdir(directory, { recursive: true, withFileTypes: true });
	const texts = await Promise.all(
		entries
			.filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
			.map(async (entry) => readFile(join(entry.parentPath, entry.name), 'utf8')),
	);
	return texts.join('\n');
};

const quoted = (value: unknown) => JSON.stringify(value).replaceAll('"', '&quot;');

describe.each([
	['Turbopack', [], { name: 'base', theme: 'dark' }, /export loadEnv was not found/u],
	[
		'webpack',
		['--webpack'],
		{ name: 'base', theme: 'dark' },
		/client\.jsx:2:1 - loadEnv from 'tyfigo' reads files and environment variables with Node\.js/u,
	],
] as const)('next build with %s', (_name, flags, clientServerRender, missingLoadEnv) => {
	it('inlines the browser config in client code and bundles the server config', { timeout: 180_000 }, async () => {
		const fixture = await makeNextFixture('client.config.yaml');
		expect(await nextBuild(fixture, flags)).toBe('');

		const html = await readFile(join(fixture, '.next/server/app/index.html'), 'utf8');
		expect(html).toContain(
			quoted({ port: 3_000, secret: 'from-build-machine', name: 'production', tier: 'production' }),
		);
		expect(html).toContain(quoted(clientServerRender));

		const client = await readTree(join(fixture, '.next/static'));
		expect(client).toContain('dark');
		expect(client).not.toContain('local-client');
		expect(client).not.toContain('local-server');

		const server = await readTree(join(fixture, '.next/server'));
		expect(server).toContain('server.production.config.yaml');
		expect(server).toContain('server.staging.config.yaml');
		expect(server).toContain('${SECRET}');
		expect(server).not.toContain('local-server');
		expect(server).not.toContain('server.local.config.yaml');
		expect(server).not.toContain(JSON.stringify(join(fixture, 'server.config.yaml')));
	});

	it('loads a config file in a .config directory in client code', { timeout: 180_000 }, async () => {
		const fixture = await makeNextFixture('.config/client.yaml');
		await mkdir(join(fixture, '.config'));
		await copyFile(runtime.path, join(fixture, '.config/runtime.mjs'));
		for (const name of ['client', 'client.production', 'client.local']) {
			await copyFile(join(fixture, `${name}.config.yaml`), join(fixture, `.config/${name}.yaml`));
		}
		expect(await nextBuild(fixture, flags)).toBe('');

		const html = await readFile(join(fixture, '.next/server/app/index.html'), 'utf8');
		expect(html).toContain(quoted(clientServerRender));
		const client = await readTree(join(fixture, '.next/static'));
		expect(client).toContain('dark');
		expect(client).not.toContain('local-client');
	});

	it('fails on a placeholder in client code', { timeout: 180_000 }, async () => {
		const fixture = await makeNextFixture('bad.config.yaml');
		expect(await nextBuild(fixture, flags)).toMatch(/'url' uses an environment placeholder/u);
	});

	it('fails when client code imports loadEnv', { timeout: 180_000 }, async () => {
		const fixture = await makeNextFixture('client.config.yaml');
		await cp(pkg.path, join(fixture, 'node_modules', 'tyfigo'), { recursive: true });
		await writeFile(
			join(fixture, 'app/client.jsx'),
			"'use client';\nimport { loadEnv } from 'tyfigo';\n\nexport function Client() {\n\treturn <p>{String(loadEnv)}</p>;\n}\n",
		);
		expect(await nextBuild(fixture, flags)).toMatch(missingLoadEnv);
	});
});

describe('next build with a content mapper in tsconfig.json', () => {
	it('type-checks with tsc --runExternalCode instead of failing with TS18068', { timeout: 180_000 }, async () => {
		const fixture = await makeNextFixture('client.config.yaml');
		await cp(join(repository, 'tests/fixtures/mapper/other-mapper'), join(fixture, 'node_modules/other-mapper'), {
			recursive: true,
		});
		await writeFile(
			join(fixture, 'tsconfig.json'),
			JSON.stringify({
				compilerOptions: { strict: true, noEmit: true, jsx: 'preserve', skipLibCheck: true, types: [] },
				contentMappers: [{ package: 'other-mapper', extensions: ['.data'] }],
				include: ['check.ts'],
			}),
		);
		await writeFile(join(fixture, 'check.ts'), "export const port: number = '3000';\n");
		const output = await nextBuild(fixture, []);
		expect(output).not.toContain('TS18068');
		expect(output).toContain("check.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.");
		expect(output).toContain('Type check failed: tsc --noEmit --runExternalCode');
	});
});

/**
 * A monorepo root with TypeScript installed and no tsconfig, made the current directory, as for `next build apps/web`.
 */
const monorepo = async (files: Record<string, string>) => {
	const root = await makeProject({ 'package.json': '{ "type": "module" }', ...files });
	await mkdir(join(root, 'node_modules'));
	await symlink(join(repository, 'node_modules/typescript'), join(root, 'node_modules/typescript'), 'dir');
	vi.spyOn(process, 'cwd').mockReturnValue(root);
	return root;
};

describe('withTyfigo', () => {
	it('leaves the Next.js type check alone by default', async () => {
		const runAfterProductionCompile = vi.fn();
		const config = withTyfigo({
			typescript: { tsconfigPath: 'tsconfig.app.json' },
			compiler: { runAfterProductionCompile },
		});
		expect(config.typescript).toEqual({ tsconfigPath: 'tsconfig.app.json' });
		const metadata = { projectDir: repository, distDir: '.next' };
		await config.compiler?.runAfterProductionCompile?.(metadata);
		expect(runAfterProductionCompile).toHaveBeenCalledWith(metadata);
	});

	it('leaves the Next.js type check alone for a projectDir without content mappers', async () => {
		const project = await makeProject({ 'tsconfig.json': '{ "compilerOptions": { "strict": true } }' });
		const config = withTyfigo({}, { projectDir: project });
		expect(config.typescript).toBeUndefined();
		await expect(
			config.compiler?.runAfterProductionCompile?.({ projectDir: project, distDir: '.next' }),
		).resolves.toBeUndefined();
	});

	it('with typeCheck, turns off the Next.js type check and runs tsc --runExternalCode after the production compile', async () => {
		const config = withTyfigo({ typescript: { tsconfigPath: 'tsconfig.app.json' } }, { typeCheck: true });
		expect(config.typescript).toEqual({ tsconfigPath: 'tsconfig.app.json', ignoreBuildErrors: true });
		expect(config.experimental?.useTypeScriptCli).toBe(true);
		expect(config.compiler?.runAfterProductionCompile).toBeTypeOf('function');
		expect(withTyfigo({}, { typeCheck: false }).typescript).toBeUndefined();
	});

	it('turns the tsc check on by default for a tsconfig with content mappers, inherited through extends', async () => {
		const project = await makeProject({
			'base.json': '{ "contentMappers": [{ "package": "tyfigo" }] }',
			// JSONC, like a real tsconfig.
			'tsconfig.json': '{\n\t// Inherits contentMappers.\n\t"extends": "./base.json",\n}\n',
		});
		const typescript = { tsconfigPath: join(project, 'tsconfig.json') };
		const config = withTyfigo({ typescript });
		expect(config.typescript).toEqual({ ...typescript, ignoreBuildErrors: true });
		expect(config.compiler?.runAfterProductionCompile).toBeTypeOf('function');

		const off = withTyfigo({ typescript }, { typeCheck: false });
		expect(off.typescript).toEqual({ ...typescript, ignoreBuildErrors: true });
		// Nothing runs: the tsconfig has a mapper tyfigo can't resolve, so tsc would fail.
		await expect(
			off.compiler?.runAfterProductionCompile?.({ projectDir: project, distDir: '.next' }),
		).resolves.toBeUndefined();
	});

	it('resolves the mapper from projectDir when Next runs from a monorepo root', async () => {
		const project = await makeProject({
			'tsconfig.json': '{ "contentMappers": [{ "package": "tyfigo" }] }',
		});
		const config = withTyfigo({}, { projectDir: project });
		expect(config.typescript).toEqual({ ignoreBuildErrors: true });
		expect(config.compiler?.runAfterProductionCompile).toBeTypeOf('function');
	});

	it('explains when Next builds a directory with content mappers that withTyfigo did not see', async () => {
		const actual = await makeProject({
			'apps/web/tsconfig.json': '{ "contentMappers": [{ "package": "tyfigo" }] }',
		});
		const web = join(actual, 'apps/web');
		const metadata = { projectDir: web, distDir: '.next' };
		// `next build apps/web` from the root, without projectDir.
		const config = withTyfigo();
		expect(config.typescript).toBeUndefined();
		await expect(config.compiler?.runAfterProductionCompile?.(metadata)).rejects.toThrow(
			`${join(web, 'tsconfig.json')} registers content mappers, but withTyfigo looked for them in ${process.cwd()}, so Next's own type check is still on and fails on them. Pass the Next project's directory as projectDir, for example withTyfigo(config, { projectDir: import.meta.dirname }).`,
		);
		const other = withTyfigo({}, { projectDir: actual, typeCheck: false });
		await expect(other.compiler?.runAfterProductionCompile?.(metadata)).rejects.toThrow(
			`but withTyfigo looked for them in ${actual},`,
		);
	});

	it('takes neither target nor local', () => {
		// @ts-expect-error Next.js picks the target per layer.
		withTyfigo({}, { target: 'server' });
		// @ts-expect-error Server bundles and browser builds never read local layers.
		withTyfigo({}, { local: true });
	});

	it('keeps the user webpack config and Turbopack rules', () => {
		const config = withTyfigo({
			turbopack: { rules: { '*.svg': { loaders: ['svg-loader'], as: '*.js' } } },
			webpack: (webpackConfig: { marked?: boolean }) => ({ ...webpackConfig, marked: true }),
		});
		expect(Object.keys(config.turbopack?.rules ?? {})).toEqual([...turbopackGlobs, '*.svg']);
		const rules: unknown[] = [];
		const result = config.webpack?.({ module: { rules } }, {
			isServer: false,
			nextRuntime: undefined,
		} as never) as {
			marked: boolean;
		};
		expect(result.marked).toBe(true);
		expect(rules).toEqual([
			expect.objectContaining({ use: [expect.objectContaining({ options: { target: 'browser' } })] }),
			expect.objectContaining({ enforce: 'pre', exclude: /[\\/]node_modules[\\/]/u }),
		]);
	});

	it('type-checks with tsc --runExternalCode', async () => {
		const project = await makeProject({
			'tsconfig.json': '{ "compilerOptions": { "strict": true, "types": [] }, "files": ["index.ts"] }',
			'index.ts': 'export const port: number = 3000;\n',
		});
		await expect(typeCheck(repository, join(project, 'tsconfig.json'))).resolves.toBeUndefined();

		await writeFile(join(project, 'index.ts'), "export const port: number = '3000';\n");
		await expect(typeCheck(repository, join(project, 'tsconfig.json'))).rejects.toThrow(
			'Type check failed: tsc --noEmit --runExternalCode',
		);
		await expect(typeCheck(project, 'missing.json')).rejects.toThrow(
			`Type check failed: tsconfig not found: ${join(project, 'missing.json')}`,
		);
	});

	describe('without projectDir, when Next builds apps/web from a monorepo root', () => {
		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('type-checks the tsconfig of the directory Next builds', async () => {
			const root = await monorepo({
				'apps/web/tsconfig.json': JSON.stringify({
					compilerOptions: { strict: true, noEmit: true, types: [] },
					files: ['index.ts'],
				}),
				'apps/web/index.ts': "export const port: number = 'not-a-number';\n",
			});
			const web = join(root, 'apps/web');
			const config = withTyfigo({}, { typeCheck: true });
			await expect(
				config.compiler?.runAfterProductionCompile?.({ projectDir: web, distDir: '.next' }),
			).rejects.toThrow(
				`Type check failed: tsc --noEmit --runExternalCode --project ${join(web, 'tsconfig.json')}`,
			);
			await writeFile(join(web, 'index.ts'), 'export const port: number = 3000;\n');
			await expect(
				config.compiler?.runAfterProductionCompile?.({ projectDir: web, distDir: '.next' }),
			).resolves.toBeUndefined();
		});

		it('names projectDir when neither directory has a tsconfig', async () => {
			const root = await monorepo({ 'apps/web/index.ts': 'export {};\n' });
			const web = join(root, 'apps/web');
			const config = withTyfigo({}, { typeCheck: true });
			await expect(
				config.compiler?.runAfterProductionCompile?.({ projectDir: web, distDir: '.next' }),
			).rejects.toThrow(
				`Type check failed: tsconfig not found: ${join(root, 'tsconfig.json')} or ${join(web, 'tsconfig.json')}. Pass the Next project's directory as projectDir, for example withTyfigo(config, { projectDir: import.meta.dirname }).`,
			);
		});
	});

	it('passes the configured absolute tsconfig to the post-build check', async () => {
		const root = await makeProject({
			'package.json': '{ "type": "module" }',
			'apps/web/tsconfig.json': JSON.stringify({
				compilerOptions: { strict: true, noEmit: true, types: [] },
				files: ['index.ts'],
			}),
			'apps/web/index.ts': "export const port: number = 'not-a-number';\n",
		});
		await mkdir(join(root, 'node_modules'));
		await symlink(join(repository, 'node_modules/typescript'), join(root, 'node_modules/typescript'), 'dir');
		const config = withTyfigo(
			{ typescript: { tsconfigPath: 'apps/web/tsconfig.json' } },
			{ projectDir: root, typeCheck: true },
		);
		await expect(
			config.compiler?.runAfterProductionCompile?.({ projectDir: join(root, 'apps/web'), distDir: '.next' }),
		).rejects.toThrow(`--project ${join(root, 'apps/web/tsconfig.json')}`);
	});
});
