import { basename, dirname, join, relative, resolve, sep } from 'node:path';

import { envDirectories, findProjectRoot, isFile, layerDirectories, readText } from '../core/files.ts';
import {
	allowLocal,
	configFileDescription,
	discoverEnvironments,
	discoverLayers,
	envFileNames,
	environmentFileName,
	invalidEnvironment,
	mountedFiles,
	prepareConfig,
	selectEnvironment,
	validEnvironment,
	fileProblem,
	formatPath,
	formatProblems,
	hasPlaceholder,
	isPlainObject,
	parseConfigPath,
	pathKey,
	problemAt,
	processEnv,
	resolveConfig,
	SourceIndex,
} from '../core/index.ts';

import type { Path, PositionMap, Problem, ResolveOptions } from '../core/index.ts';
import type { BundledConfig, BundledLayer } from './resolve.ts';

export type LoadTarget = 'server' | 'browser';

export interface LoadOptions extends Pick<ResolveOptions, 'local' | 'dir' | 'envFiles'> {
	/**
	 * `server` resolves the config when the module runs. `browser` inlines the base and environment files at build time and
	 * reports every placeholder as a problem.
	 */
	readonly target: LoadTarget;
	/**
	 * The environment name, such as the bundler's mode. Defaults to `APP_ENV` then `NODE_ENV`, read when the server module runs and when
	 * `load` runs for the browser. A bundled server module inlines only this environment's files when it is given, and every
	 * environment's files otherwise.
	 */
	readonly environment?: string | undefined;
	/**
	 * The specifier the server module imports the runtime from. Defaults to `tyfigo/runtime`.
	 */
	readonly runtime?: string | undefined;
	/**
	 * For `server`: inline the text of the layer files that exist at build time, for every environment unless `environment` is
	 * given, and pick the environment's layers and read `.env` files and environment variables from `process.cwd()` when the
	 * module runs, so a bundle does not depend on the paths of the machine that built it.
	 */
	readonly bundle?: boolean | undefined;
}

export interface LoadResult {
	/**
	 * The JavaScript module, with the config as its default export.
	 */
	readonly code: string;
	/**
	 * Every file whose creation, change or removal changes the module, whether or not it exists now.
	 */
	readonly watchFiles: readonly string[];
	readonly problems: readonly Problem[];
}

const watchFilesOf = (file: string, environment: string | undefined, options: LoadOptions): string[] => {
	const name = parseConfigPath(file);
	const files = [file];
	if (!name || (environment !== undefined && !validEnvironment(environment))) return files;
	const specific = environmentFileName(file, environment);
	if (specific) files.push(join(dirname(file), specific));
	if (options.target === 'browser' || options.bundle) return files;

	const env = processEnv();
	if (allowLocal(env, environment, options.local)) {
		const directories = layerDirectories(file);
		const locals = [`${name.stem}.local${name.suffix}`];
		if (environment) locals.push(`${name.stem}.${environment}.local${name.suffix}`);
		for (const local of locals) for (const directory of directories) files.push(join(directory, local));
	}
	const dir = options.dir ?? env.TYFIGO_CONFIG_DIR;
	if (dir) files.push(...mountedFiles(file, dir, environment).map((layer) => layer.file));
	if (options.envFiles !== false) {
		const directories = envDirectories(file);
		for (const filename of envFileNames(environment)) {
			for (const directory of directories) files.push(join(directory, filename));
		}
	}
	return files;
};

/**
 * A JavaScript expression that evaluates to a deep-frozen copy of a config value.
 */
export const valueLiteral = (value: unknown, indent = ''): string => {
	if (value === undefined) return 'undefined';
	if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
	if (typeof value === 'bigint') return `${value}n`;
	if (value instanceof Date) return `new Date(${valueLiteral(value.getTime(), indent)})`;
	const inner = `${indent}\t`;
	if (Array.isArray(value)) {
		if (value.length === 0) return 'Object.freeze([])';
		const items = value.map((item) => `${inner}${valueLiteral(item, inner)},\n`);
		return `Object.freeze([\n${items.join('')}${indent}])`;
	}
	if (isPlainObject(value)) {
		const entries = Object.entries(value);
		if (entries.length === 0) return 'Object.freeze({})';
		const properties = entries.map(([key, item]) => {
			const name = key === '__proto__' ? `[${JSON.stringify(key)}]` : JSON.stringify(key);
			return `${inner}${name}: ${valueLiteral(item, inner)},\n`;
		});
		return `Object.freeze({\n${properties.join('')}${indent}})`;
	}
	return JSON.stringify(value);
};

const hasUnescapedPlaceholder = (text: string) => hasPlaceholder(text.replaceAll('$${', ''));

const placeholderProblems = (file: string, text: string, value: unknown, positions: PositionMap) => {
	const source = new SourceIndex(text);
	const problems: Problem[] = [];
	const visit = (item: unknown, path: Path) => {
		if (typeof item === 'string') {
			if (!hasUnescapedPlaceholder(item)) return;
			const span = positions.get(pathKey(path));
			problems.push(
				problemAt(
					source,
					file,
					span?.valueStart ?? 0,
					span?.valueLength ?? 0,
					'browser-placeholder',
					`'${formatPath(path) || '(root)'}' uses an environment placeholder, which browser builds cannot read`,
				),
			);
		} else if (Array.isArray(item)) for (const [index, child] of item.entries()) visit(child, [...path, index]);
		else if (isPlainObject(item)) for (const [key, child] of Object.entries(item)) visit(child, [...path, key]);
	};
	visit(value, []);
	return problems;
};

const failingCode = (file: string, problems: readonly Problem[]) =>
	`throw new Error(${JSON.stringify(`Invalid config ${file}\n${formatProblems(problems)}`)});\n\nexport default undefined;\n`;

const serverModule = (file: string, options: LoadOptions, environment?: string): LoadResult => {
	const problems: Problem[] = [];
	if (!parseConfigPath(file)) {
		problems.push(
			fileProblem(
				file,
				'unsupported-file',
				`${basename(file)} is not a config file; expected ${configFileDescription}`,
			),
		);
	} else if (!isFile(file) && !(options.dir ?? processEnv().TYFIGO_CONFIG_DIR)) {
		problems.push(fileProblem(file, 'file-not-found', `Cannot find ${file}`));
	}
	const settings = JSON.stringify({
		environment: options.environment,
		local: options.local,
		dir: options.dir,
		envFiles: options.envFiles,
	});
	const code = `import { resolveConfigModule } from ${JSON.stringify(options.runtime ?? 'tyfigo/runtime')};\n\nexport default resolveConfigModule(${JSON.stringify(file)}${settings === '{}' ? '' : `, ${settings}`});\n`;
	return { code, watchFiles: watchFilesOf(file, environment, options), problems };
};

const browserModule = (file: string, options: LoadOptions, environment?: string): LoadResult => {
	const result = resolveConfig(file, { environment, env: {}, local: false, envFiles: false });
	const problems = result.problems.filter(
		(problem) => problem.code !== 'missing-variable' && problem.code !== 'invalid-placeholder',
	);
	for (const layer of result.layers) {
		problems.push(...placeholderProblems(layer.file, layer.text, layer.value, layer.positions));
	}
	return {
		code: problems.length > 0 ? failingCode(file, problems) : `export default ${valueLiteral(result.value)};\n`,
		watchFiles: watchFilesOf(file, environment, options),
		problems,
	};
};

const bundledServerModule = (file: string, options: LoadOptions): LoadResult => {
	const environments =
		options.environment === undefined ? [undefined, ...discoverEnvironments(file)] : [options.environment];
	const root = findProjectRoot(dirname(file)) ?? dirname(file);
	const name = (path: string) => relative(root, path).split(sep).join('/');
	const problems = new Map<string, Problem>();
	const layers = new Map<string, BundledLayer>();
	const watchFiles = new Set<string>();
	for (const environment of environments) {
		// Never inspect the build machine's environment, dotenv files, mounts or local layers.
		const result = prepareConfig(file, { environment, env: {}, local: false, envFiles: false });
		for (const problem of result.problems) {
			// The runtime mount may supply the entire base file.
			if (problem.code !== 'file-not-found') problems.set(JSON.stringify(problem), problem);
		}
		for (const layer of result.layers) {
			if (layer.kind !== 'base' && layer.kind !== 'environment') continue;
			layers.set(layer.file, {
				file: name(layer.file),
				kind: layer.kind,
				...(layer.kind === 'environment' ? { environment } : {}),
				text: layer.text,
			});
		}
		// A deployment may mount the packaged base while the bundle carries an environment layer. `prepareConfig` cannot
		// return those layers without a base, so collect the packaged files independently in that case.
		if (result.layers.length === 0) {
			const format = parseConfigPath(file)?.format;
			if (format) {
				for (const layer of discoverLayers(file, environment, false)) {
					if (layer.kind !== 'environment') continue;
					const content = readText(layer.file);
					for (const problem of content.problems) problems.set(JSON.stringify(problem), problem);
					if (content.value === undefined) continue;
					const parsed = format.parse(content.value, layer.file);
					for (const problem of parsed.problems) problems.set(JSON.stringify(problem), problem);
					layers.set(layer.file, {
						file: name(layer.file),
						kind: layer.kind,
						environment,
						text: content.value,
					});
				}
			}
		}
		for (const path of watchFilesOf(file, environment, options)) watchFiles.add(path);
	}
	const bundle: BundledConfig = {
		file: name(file),
		environment: options.environment,
		dir: options.dir,
		envFiles: options.envFiles,
		layers: [...layers.values()],
	};
	const code =
		problems.size > 0
			? failingCode(file, [...problems.values()])
			: `import { resolveBundledConfigModule } from ${JSON.stringify(options.runtime ?? 'tyfigo/runtime')};\n\nexport default resolveBundledConfigModule(${JSON.stringify(bundle)});\n`;
	return { code, watchFiles: [...watchFiles], problems: [...problems.values()] };
};

/**
 * A config import names a base file. The content mapper reads the first dot-separated part of a name as the base, so a dotted
 * name would be typed as another file's layer: `my.app.config.yaml` as the `app` layer of `my.config.yaml`.
 */
const dottedBase = (file: string): Problem | undefined => {
	const name = parseConfigPath(file);
	if (!name?.stem.includes('.')) return undefined;
	const [base = ''] = name.stem.split('.');
	return fileProblem(
		file,
		'unsupported-file',
		`A config import names a base file, and a base file's name can't contain dots: ${basename(file)} reads as a layer of ${base}${name.suffix}. Import the base file, rename this one (for example ${name.stem.replaceAll('.', '-')}${name.suffix}), or load it through a contract.`,
	);
};

/**
 * Generates the JavaScript for a config import. Loaders fail on any reported problems.
 */
export const load = (path: string, options: LoadOptions): LoadResult => {
	const file = resolve(path);
	const dotted = dottedBase(file);
	if (dotted) return { code: failingCode(file, [dotted]), problems: [dotted], watchFiles: [file] };
	const bundled = options.target === 'server' && options.bundle;
	const environment = bundled ? options.environment : selectEnvironment(processEnv(), options.environment);
	if (environment !== undefined && !validEnvironment(environment)) {
		const problems = [invalidEnvironment(file)];
		return { code: failingCode(file, problems), problems, watchFiles: [file] };
	}
	if (options.target === 'browser') return browserModule(file, options, environment);
	return bundled ? bundledServerModule(file, options) : serverModule(file, options, environment);
};
