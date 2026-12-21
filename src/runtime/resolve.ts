import { basename, join, resolve } from 'node:path';
import process from 'node:process';

import { setConfigSource } from './source.ts';

import {
	formatProblems,
	isPlainObject,
	overridesFile,
	overridesName,
	pathKey,
	processEnv,
	resolveConfigSources,
	resolveConfig,
	selectEnvironment,
} from '../core/index.ts';

import type { LayerSource, Path, Problem, ResolvedConfig, ResolveOptions } from '../core/index.ts';
import type { ConfigSource } from './source.ts';

export class ConfigModuleError extends Error {
	readonly file: string;
	readonly problems: readonly Problem[];

	constructor(file: string, problems: readonly Problem[]) {
		super(`Invalid config ${file}\n${formatProblems(problems)}`);
		this.name = 'ConfigModuleError';
		this.file = file;
		this.problems = problems;
	}
}

export type ConfigModuleOptions = ResolveOptions;

/**
 * Goes on through an object that is already frozen, which a schema transform can return with mutable objects inside it, and
 * through symbol and non-enumerable properties. Getters aren't called.
 */
const freezeAll = (value: unknown, seen: WeakSet<object>) => {
	if (!(Array.isArray(value) || isPlainObject(value)) || seen.has(value)) return;
	seen.add(value);
	Object.freeze(value);
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor && 'value' in descriptor) freezeAll(descriptor.value, seen);
	}
};

/**
 * Freezes plain objects and arrays all the way down. Any other object, such as a `Date`, a `Map` or a class instance from a
 * schema transform or `overrides`, is left as it is: `Object.freeze` can't stop `setTime()` or `set()`, and the object may
 * belong to the caller.
 */
export const deepFreeze = <T>(value: T): T => {
	freezeAll(value, new WeakSet());
	return value;
};

const valueAt = (value: unknown, path: Path): unknown =>
	path.reduce<unknown>(
		(current, segment) =>
			typeof current === 'object' && current !== null
				? (current as Record<string | number, unknown>)[segment]
				: undefined,
		value,
	);

export const sourceOf = (result: ResolvedConfig): ConfigSource => {
	const indexes = new Map(result.layers.map((layer) => [layer.file, layer.source]));

	return {
		file: result.file,
		environment: result.environment,
		layers: result.layers.map((layer) => layer.file),
		envFiles: result.envFiles,
		redact: result.redact,
		position: (path) => {
			for (let depth = path.length; depth >= 0; depth--) {
				const span = result.positions.get(pathKey(path.slice(0, depth)));
				if (!span) continue;
				if (span.file === overridesFile) {
					return { file: overridesName(path.slice(0, depth)), line: 0, column: 0 };
				}
				const index = indexes.get(span.file);
				if (!index) return undefined;
				// A scalar is located at its value. An object or array, or the nearest ancestor of a path the file doesn't
				// have, at its key: its value starts at its first child.
				const value = valueAt(result.value, path.slice(0, depth));
				const atKey = depth < path.length || (typeof value === 'object' && value !== null);
				return { file: span.file, ...index.lineColumn(atKey ? span.keyStart : span.valueStart) };
			}
			return undefined;
		},
	};
};

const toModule = (result: ResolvedConfig): unknown => {
	if (result.problems.length > 0) {
		throw new ConfigModuleError(result.file, result.problems);
	}

	setConfigSource(result.value, sourceOf(result));
	return deepFreeze(result.value);
};

/**
 * Resolves a config file with its layers, `.env` files and placeholders, and returns the deep-frozen value. This is what a
 * generated server module calls when it is evaluated. Throws a {@link ConfigModuleError} listing every problem.
 */
export const resolveConfigModule = (file: string, options: ConfigModuleOptions = {}): unknown =>
	toModule(resolveConfig(file, options));

export interface BundledLayer extends LayerSource {
	readonly kind: 'base' | 'environment';
	/**
	 * The environment an `environment` layer belongs to.
	 */
	readonly environment?: string | undefined;
}

/**
 * The layer files a bundled server module carries, with paths relative to the project root of the machine that built it.
 */
export interface BundledConfig extends Pick<ResolveOptions, 'dir' | 'envFiles'> {
	readonly file: string;
	/**
	 * The environment the bundle was built for, which wins over `APP_ENV` and `NODE_ENV`.
	 */
	readonly environment?: string | undefined;
	readonly layers: readonly BundledLayer[];
}

/**
 * {@link resolveConfigModule} for a bundled server module: picks the inlined layers of the environment (`APP_ENV` or `NODE_ENV` unless the
 * bundle fixes it) and merges them with the `.env` files found from `process.cwd()` and the environment variables. The layers'
 * project-relative paths resolve against `process.cwd()`, so problems and the config's source name absolute paths.
 */
export const resolveBundledConfigModule = (bundle: BundledConfig): unknown => {
	const env = processEnv();
	const environment = selectEnvironment(env, bundle.environment);
	const cwd = process.cwd();
	return toModule(
		resolveConfigSources(
			resolve(cwd, bundle.file),
			bundle.layers
				.filter((layer) => layer.environment === undefined || layer.environment === environment)
				.map((layer) => ({ ...layer, file: resolve(cwd, layer.file) })),
			{
				environment,
				env,
				dir: bundle.dir,
				envFiles: bundle.envFiles,
				envFrom: join(cwd, basename(bundle.file)),
			},
		),
	);
};
