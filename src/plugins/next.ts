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
	 * Directory containing the Next.js project and its tsconfig. This is useful when `next build apps/web` runs from a
	 * monorepo root. A typical config uses `projectDir: import.meta.dirname`.
	 */
	readonly projectDir?: string | undefined;
	/**
	 * `next build` type-checks without `--runExternalCode`, which fails with TS18068 when the tsconfig registers content mappers.
	 * When this is on, Next's own check is turned off and `tsc --noEmit --runExternalCode` runs after the production compile
	 * instead. By default it is on when the tsconfig (`typescript.tsconfigPath`, or `tsconfig.json` in the current directory)
	 * registers content mappers. `false` keeps Next's check off for such a tsconfig without running tsc, for when CI runs
	 * `tsc --noEmit --runExternalCode` as its own step.
	 */
	readonly typeCheck?: boolean | undefined;
}

const tscPath = (projectDir: string) => {
	const require = createRequire(join(projectDir, 'package.json'));
	const manifest = require.resolve('typescript/package.json');
	const { bin } = require(manifest) as { readonly bin: Readonly<Record<string, string>> };
	return resolve(dirname(manifest), bin.tsc ?? 'bin/tsc');
};

/**
 * Runs `tsc --noEmit --runExternalCode` for the project's tsconfig, and rejects when it reports errors. Resolves without
 * checking when the tsconfig does not exist.
 */
export const typeCheck = async (projectDir: string, tsconfigPath = 'tsconfig.json'): Promise<void> => {
	const project = resolve(projectDir, tsconfigPath);
	if (!existsSync(project)) return;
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
	const tsconfig = resolve(projectDir, nextConfig.typescript?.tsconfigPath ?? 'tsconfig.json');
	const hasMappers = (contentMappers(tsconfig)?.mappers.length ?? 0) > 0;
	const runTsc = check ?? hasMappers;
	if (!runTsc && !hasMappers && configuredProjectDir === undefined) return config;

	// Next's own check can't run content mappers.
	const typescript = { ...nextConfig.typescript, ignoreBuildErrors: true };
	if (check === false) return { ...config, typescript };
	const runAfterProductionCompile = async (metadata: { readonly projectDir: string; readonly distDir: string }) => {
		await nextConfig.compiler?.runAfterProductionCompile?.(metadata);
		const metadataTsconfig = resolve(metadata.projectDir, nextConfig.typescript?.tsconfigPath ?? 'tsconfig.json');
		if (!hasMappers && (contentMappers(metadataTsconfig)?.mappers.length ?? 0) > 0) {
			throw new Error(
				`Next.js found content mappers in ${metadataTsconfig}, but withTyfigo did not. Set projectDir to the directory containing that tsconfig, for example projectDir: import.meta.dirname.`,
			);
		}
		if (runTsc) await typeCheck(metadata.projectDir, nextConfig.typescript?.tsconfigPath);
	};
	if (!runTsc) {
		return {
			...config,
			typescript,
			compiler: { ...nextConfig.compiler, runAfterProductionCompile },
		};
	}
	return { ...config, typescript, compiler: { ...nextConfig.compiler, runAfterProductionCompile } };
};
