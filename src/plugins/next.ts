import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';

import { loaderOptions, loaderPath, turbopackRules } from './turbopack.ts';

import { configPathPattern } from '../core/index.ts';
import { contentMappers } from '../tsconfig.ts';

import type { TyfigoPluginOptions } from './shared.ts';
import type { NextConfig } from 'next';

/**
 * The plugin options without `target`, which Next.js picks per layer, and `local`: server bundles and browser builds never read
 * local layers.
 */
export interface WithTyfigoOptions extends Omit<TyfigoPluginOptions, 'target' | 'local'> {
	/**
	 * Directory containing the Next.js project and its tsconfig, where content mappers are looked for. Defaults to the current
	 * directory, so set it when `next build apps/web` runs from a monorepo root: `projectDir: import.meta.dirname`. If the
	 * directory Next builds registers content mappers that weren't found here, the build fails and says so. Without it, the
	 * check after the compile falls back to the tsconfig of the directory Next builds when the current directory has none.
	 */
	readonly projectDir?: string | undefined;
	/**
	 * `next build` type-checks without `--runExternalCode`, which fails with TS18068 when the tsconfig registers content mappers.
	 * When this is on, Next's own check is turned off and `tsc --noEmit --runExternalCode` runs after the production compile
	 * instead. By default it is on when the tsconfig (`typescript.tsconfigPath`, or `tsconfig.json`, in `projectDir`) registers
	 * content mappers, and Next's settings are left alone otherwise. `false` keeps Next's check off for such a tsconfig without running tsc, for when CI runs
	 * `tsc --noEmit --runExternalCode` as its own step.
	 */
	readonly typeCheck?: boolean | undefined;
}

const hasContentMappers = (tsconfig: string) => (contentMappers(tsconfig)?.mappers.length ?? 0) > 0;

const tscPath = (projectDir: string) => {
	const require = createRequire(join(projectDir, 'package.json'));
	const manifest = require.resolve('typescript/package.json');
	const { bin } = require(manifest) as { readonly bin: Readonly<Record<string, string>> };
	return resolve(dirname(manifest), bin.tsc ?? 'bin/tsc');
};

/**
 * Runs `tsc --noEmit --runExternalCode` for the project's tsconfig, and rejects when it reports errors.
 */
export const typeCheck = async (projectDir: string, tsconfigPath = 'tsconfig.json'): Promise<void> => {
	const project = resolve(projectDir, tsconfigPath);
	if (!existsSync(project)) throw new Error(`Type check failed: tsconfig not found: ${project}`);
	const tsc = spawn(process.execPath, [tscPath(projectDir), '--noEmit', '--runExternalCode', '--project', project], {
		cwd: projectDir,
		stdio: 'inherit',
	});
	const [code] = (await once(tsc, 'exit')) as [number | null];
	if (code !== 0) throw new Error(`Type check failed: tsc --noEmit --runExternalCode --project ${project}`);
};

/**
 * Adds tyfigo to a Next.js config: a webpack rule and Turbopack rules for config imports, with the browser rule for client and
 * Edge code, and a type check that can read config imports.
 */
export const withTyfigo = (nextConfig: NextConfig = {}, options: WithTyfigoOptions = {}): NextConfig => {
	const { typeCheck: check, projectDir: configuredProjectDir, ...loader } = options;
	const projectDir = configuredProjectDir ?? process.cwd();
	const rule = (target: 'server' | 'browser') => ({
		test: configPathPattern,
		type: 'javascript/auto',
		use: [{ loader: loaderPath, options: loaderOptions(loader, target) }],
	});
	const config: NextConfig = {
		...nextConfig,
		experimental: { useTypeScriptCli: true, ...nextConfig.experimental },
		turbopack: {
			...nextConfig.turbopack,
			rules: { ...turbopackRules(loader), ...nextConfig.turbopack?.rules },
		},
		webpack: (webpackConfig: { module: { rules: unknown[] } }, context) => {
			if (!context.isServer || context.nextRuntime === 'edge') {
				webpackConfig.module.rules.push(rule('browser'), {
					test: /\.[cm]?[jt]sx?$/u,
					exclude: /[\\/]node_modules[\\/]/u,
					enforce: 'pre',
					use: [{ loader: loaderPath }],
				});
			} else {
				webpackConfig.module.rules.push(
					{ ...rule('browser'), issuerLayer: 'ssr' },
					{ ...rule('server'), issuerLayer: { not: 'ssr' } },
				);
			}
			return nextConfig.webpack ? nextConfig.webpack(webpackConfig, context) : webpackConfig;
		},
	};
	const tsconfigPath = nextConfig.typescript?.tsconfigPath ?? 'tsconfig.json';
	const resolvedTsconfigPath = resolve(projectDir, tsconfigPath);
	const hasMappers = hasContentMappers(resolvedTsconfigPath);
	const runTsc = check ?? hasMappers;
	// Installed for every build: when the mappers sit under the directory Next builds but not under `projectDir`, Next's own
	// check is still on and fails with TS18068, so say why first.
	const runAfterProductionCompile = async (metadata: { readonly projectDir: string; readonly distDir: string }) => {
		await nextConfig.compiler?.runAfterProductionCompile?.(metadata);
		const built = resolve(metadata.projectDir, tsconfigPath);
		if (!hasMappers && !runTsc && hasContentMappers(built)) {
			throw new Error(
				`${built} registers content mappers, but withTyfigo looked for them in ${projectDir}, so Next's own type check is still on and fails on them. Pass the Next project's directory as projectDir, for example withTyfigo(config, { projectDir: import.meta.dirname }).`,
			);
		}
		if (!runTsc) return;
		if (existsSync(resolvedTsconfigPath)) return typeCheck(projectDir, resolvedTsconfigPath);
		// Without projectDir, `next build apps/web` from a monorepo root finds no tsconfig in the current directory, so check
		// the directory Next builds.
		if (configuredProjectDir === undefined && existsSync(built)) return typeCheck(metadata.projectDir, built);
		const tried = configuredProjectDir === undefined ? `${resolvedTsconfigPath} or ${built}` : resolvedTsconfigPath;
		throw new Error(
			`Type check failed: tsconfig not found: ${tried}. Pass the Next project's directory as projectDir, for example withTyfigo(config, { projectDir: import.meta.dirname }).`,
		);
	};
	const compiler = { ...nextConfig.compiler, runAfterProductionCompile };
	if (!hasMappers && !runTsc) return { ...config, compiler };
	// Next's own check can't run content mappers.
	return { ...config, typescript: { ...nextConfig.typescript, ignoreBuildErrors: true }, compiler };
};
