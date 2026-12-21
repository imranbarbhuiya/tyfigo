import { basename, resolve } from 'node:path';

import { processEnv, readEnv, selectEnvironment, validEnvironment, invalidEnvironment } from './env.ts';
import { isDirectory, isFile, readText } from './files.ts';
import { isUnsafeKey } from './formats/format.ts';
import { configFileDescription, parseConfigPath } from './formats/index.ts';
import { allowLocal, discoverLayers, mountedFiles } from './layers.ts';
import { locate, mergeLayer } from './merge.ts';
import { isPlainObject, resolvePlaceholders, scanPlaceholders, typeSample } from './placeholders.ts';
import { OverridesSource, overridesName, pathKey, SourceIndex } from './positions.ts';
import { fileProblem } from './problems.ts';
import { createRedactor } from './redact.ts';

import type { EnvOptions, EnvVariables } from './env.ts';
import type { Format } from './formats/index.ts';
import type { LayerFile } from './layers.ts';
import type { LocatedSpan, MergeLayer, MergeOptions } from './merge.ts';
import type { PlaceholderHooks } from './placeholders.ts';
import type { Path, Span } from './positions.ts';
import type { Problem, ProblemCode } from './problems.ts';
import type { Redact } from './redact.ts';

export interface ResolveOptions extends EnvOptions {
	/**
	 * Allow local layers regardless of environment and CI, or disable them.
	 */
	readonly local?: boolean | undefined;
	/**
	 * Mounted directory. Defaults to TYFIGO_CONFIG_DIR.
	 */
	readonly dir?: string | undefined;
	/**
	 * Reject new keys and kind changes by default.
	 */
	readonly strict?: boolean | undefined;
	readonly declaredKinds?: MergeOptions['declaredKinds'];
	/**
	 * A final partial layer applied before placeholder substitution.
	 */
	readonly overrides?: Readonly<Record<string, unknown>> | undefined;
}

export interface LayerSource extends LayerFile {
	readonly text: string;
}

export interface ResolveSourcesOptions extends ResolveOptions {
	/**
	 * The starting path for dotenv discovery when the packaged paths are virtual.
	 */
	readonly envFrom: string;
}

/**
 * Parsed layer with raw, unexpanded values.
 */
export interface ResolvedLayer extends LayerSource, MergeLayer {}

export interface ResolvedConfig {
	readonly file: string;
	readonly format: Format | undefined;
	readonly environment: string | undefined;
	readonly value: unknown;
	readonly layers: readonly ResolvedLayer[];
	readonly envFiles: readonly string[];
	readonly positions: ReadonlyMap<string, LocatedSpan>;
	readonly problems: readonly Problem[];
	/**
	 * Removes environment substitutions from validation messages without exposing a list of secrets.
	 */
	readonly redact: Redact;
}

export interface MergedConfig extends Omit<ResolvedConfig, 'redact'> {
	readonly variables: EnvVariables;
	readonly sampleAt: (path: Path) => unknown;
	readonly sourceAt: (path: Path) => MergeLayer | undefined;
}

/**
 * A bundled contract resolves `new URL('./app.config.yaml', import.meta.url)` next to the bundle, so the message names the
 * path it tried and how to supply the file. The mounted directory may come from the environment, so it stays out.
 */
const missingBase = (file: string, dir: string | undefined) =>
	dir
		? `Cannot find ${file}, or ${basename(file)} in the mounted config directory`
		: `Cannot find ${file}. Copy the config files there, for example next to a bundled app, or set TYFIGO_CONFIG_DIR to the directory that has ${basename(file)}.`;

export const overridesFile = '<overrides>';

const overrideLayer = (overrides: Readonly<Record<string, unknown>>, problems: Problem[]): MergeLayer => {
	const paths: Path[] = [];
	const positions = new Map<string, Span>();
	const active = new Set<object>();
	const report = (path: Path, code: ProblemCode, message: string) =>
		problems.push({ ...fileProblem(overridesName(path), code, message), line: 0, column: 0 });
	const visit = (value: unknown, path: Path): unknown => {
		positions.set(pathKey(path), {
			path,
			keyStart: paths.length,
			keyLength: 0,
			valueStart: paths.length,
			valueLength: 0,
		});
		paths.push(path);
		if (!Array.isArray(value) && !isPlainObject(value)) return value;
		if (active.has(value)) {
			report(path, 'cyclic-value', 'Cyclic override');
			return undefined;
		}
		active.add(value);
		let result: unknown;
		if (Array.isArray(value)) result = value.map((item, index) => visit(item, [...path, index]));
		else {
			const object: Record<string, unknown> = {};
			for (const [key, item] of Object.entries(value)) {
				if (isUnsafeKey(key)) report([...path, key], 'unsafe-key', `Unsafe key '${key}'`);
				else object[key] = visit(item, [...path, key]);
			}
			result = object;
		}
		active.delete(value);
		return result;
	};
	const value = visit(overrides, []);
	return { file: overridesFile, source: new OverridesSource(paths), positions, value };
};

/**
 * Merge the raw layers. No environment value is substituted during this pass.
 */
const mergeLayers = (
	format: Format,
	layers: readonly ResolvedLayer[],
	options: ResolveOptions,
	problems: Problem[],
) => {
	const samples = new Map<string, unknown>();
	const sampleAt = (path: Path) => samples.get(pathKey(path));
	const sources = new Map<string, MergeLayer>();
	let value: unknown;
	let positions: ReadonlyMap<string, LocatedSpan> = new Map();
	const apply = (layer: MergeLayer, base: boolean) => {
		sources.set(layer.file, layer);
		problems.push(
			...scanPlaceholders(layer, (path, raw) => {
				const id = pathKey(path);
				if (!samples.has(id)) samples.set(id, typeSample(raw, format));
			}),
		);
		if (layer.value === undefined) return;
		if (base) {
			value = layer.value;
			positions = locate(layer.file, layer.positions);
		} else if (value !== undefined) {
			const result = mergeLayer({ value, positions }, layer, {
				strict: options.strict,
				sampleAt,
				declaredKinds: options.declaredKinds,
			});
			problems.push(...result.problems);
			value = result.value;
			positions = result.positions;
		}
	};
	for (const [index, layer] of layers.entries()) apply(layer, index === 0);
	if (options.overrides) apply(overrideLayer(options.overrides, problems), false);
	const sourceAt = (path: Path) => {
		const span = positions.get(pathKey(path));
		return (span && sources.get(span.file)) ?? layers[0];
	};
	return { value, positions, sampleAt, sourceAt };
};

type InputLayer = LayerFile | LayerSource;

const prepare = (
	file: string,
	options: ResolveOptions,
	sources?: readonly LayerSource[],
	envFrom = file,
): MergedConfig => {
	const env = options.env ?? processEnv();
	const environment = selectEnvironment(env, options.environment);
	const format = parseConfigPath(file)?.format;
	const problems: Problem[] = [];
	const layers: ResolvedLayer[] = [];
	const empty = {
		file,
		format,
		environment,
		problems,
		layers,
		envFiles: [],
		variables: {},
		value: undefined,
		positions: new Map<string, LocatedSpan>(),
		sampleAt: () => undefined,
		sourceAt: () => undefined,
	};
	if (!format) {
		problems.push(
			fileProblem(
				file,
				'unsupported-file',
				`${basename(file)} is not a config file; expected ${configFileDescription}`,
			),
		);
		return empty;
	}
	if (environment !== undefined && !validEnvironment(environment)) {
		problems.push(invalidEnvironment(file));
		return empty;
	}

	const dir = options.dir ?? env.TYFIGO_CONFIG_DIR;
	const mounted: LayerFile[] = [];
	if (dir) {
		if (isDirectory(dir)) {
			mounted.push(...mountedFiles(file, dir, environment).filter((layer) => isFile(layer.file)));
		} else {
			problems.push(fileProblem(file, 'config-dir-not-found', 'Mounted config directory not found'));
		}
	}
	const local = allowLocal(env, environment, options.local);
	const packaged = sources ?? discoverLayers(file, environment, local);
	// Without a packaged base, the mounted one is the base, and the packaged layers still apply over it.
	const mountedBase = packaged[0]?.kind === 'base' ? undefined : mounted.find((layer) => layer.kind === 'mounted');
	const inputs: InputLayer[] = mountedBase
		? [mountedBase, ...packaged, ...mounted.filter((layer) => layer !== mountedBase)]
		: [...packaged, ...mounted];
	if (inputs[0]?.kind !== 'base' && inputs[0]?.kind !== 'mounted') {
		problems.push(fileProblem(file, 'file-not-found', missingBase(file, dir)));
		return empty;
	}

	for (const layer of inputs) {
		const content = 'text' in layer ? { value: layer.text, problems: [] } : readText(layer.file);
		problems.push(...content.problems);
		const text = content.value ?? '';
		const parsed =
			content.value === undefined
				? { value: undefined, positions: new Map<string, Span>(), problems: [] }
				: format.parse(text, layer.file);
		problems.push(...parsed.problems);
		layers.push({
			...layer,
			text,
			value: parsed.value,
			positions: parsed.positions,
			source: new SourceIndex(text),
		});
	}
	const merged = mergeLayers(format, layers, options, problems);
	const result = readEnv(envFrom, { env, environment, envFiles: options.envFiles });
	problems.push(...result.problems);
	return {
		file,
		format,
		environment,
		layers,
		...merged,
		variables: result.variables,
		envFiles: result.files,
		problems,
	};
};

export const prepareConfig = (path: string, options: ResolveOptions = {}): MergedConfig =>
	prepare(resolve(path), options);

/**
 * Substitute placeholders in the merged value. `hooks` let a contract decode declared variables or leave unset ones unresolved.
 */
export const resolveMerged = (merged: MergedConfig, hooks: PlaceholderHooks = {}): ResolvedConfig => {
	const { variables, sampleAt, sourceAt, ...result } = merged;
	const substitutions = new Set<string>();
	const base = merged.layers[0];
	if (base && merged.format && merged.value !== undefined) {
		const resolved = resolvePlaceholders({
			...base,
			...hooks,
			value: merged.value,
			sourceAt,
			format: merged.format,
			variables,
			baseValueAt: sampleAt,
			onSubstitute: (value) => substitutions.add(value),
		});
		result.value = resolved.value;
		result.problems = [...merged.problems, ...resolved.problems];
	}
	return { ...result, redact: createRedactor(substitutions) };
};

export const resolveConfig = (path: string, options: ResolveOptions = {}): ResolvedConfig =>
	resolveMerged(prepareConfig(path, options));

/**
 * Resolve inlined packaged files together with the runtime mount and environment.
 */
export const resolveConfigSources = (
	file: string,
	sources: readonly LayerSource[],
	options: ResolveSourcesOptions,
): ResolvedConfig => resolveMerged(prepare(file, options, sources, options.envFrom));
