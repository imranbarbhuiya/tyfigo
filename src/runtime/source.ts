import type { Path } from '../core/positions.ts';

/**
 * `line` and `column` are 1-based. A value set by the `overrides` option has no text: `file` is its path, such as
 * `overrides.server.port`, and `line` and `column` are 0.
 */
export interface SourcePosition {
	readonly file: string;
	readonly line: number;
	readonly column: number;
}

export interface ConfigSource {
	/**
	 * Applies the redaction policy, with the environment values substituted into the config, to a schema message.
	 */
	readonly redact?: (message: string) => string;
	/**
	 * The base config file, as an absolute path.
	 */
	readonly file: string;
	readonly environment: string | undefined;
	/**
	 * The layer files that were merged, in the order they apply.
	 */
	readonly layers: readonly string[];
	/**
	 * The `.env` files that were read, in the order they apply.
	 */
	readonly envFiles: readonly string[];
	/**
	 * Where the value at `path` was set. A path the config does not have resolves to its nearest ancestor that it does have.
	 */
	readonly position: (path: Path) => SourcePosition | undefined;
}

const registryKey = Symbol.for('tyfigo.sources.v1');

const registry = globalThis as { [registryKey]?: WeakMap<object, ConfigSource> };

/**
 * The source of each loaded config, kept beside the config rather than on it so that a frozen schema output can have one too.
 * It lives on `globalThis` so that every copy of tyfigo in the process, such as a bundled runtime and the package, shares it.
 */
const sources = registry[registryKey] ?? new WeakMap<object, ConfigSource>();
registry[registryKey] = sources;

/**
 * Records where a loaded config came from. Does nothing for a value that isn't an object.
 */
export const setConfigSource = (value: unknown, source: ConfigSource): void => {
	if (typeof value === 'object' && value !== null) sources.set(value, source);
};

/**
 * Where a config from a config import or a contract came from, or `undefined` for any other value.
 */
export const getConfigSource = (value: unknown): ConfigSource | undefined =>
	typeof value === 'object' && value !== null ? sources.get(value) : undefined;
