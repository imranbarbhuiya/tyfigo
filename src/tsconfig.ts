import { createRequire } from 'node:module';
import { dirname, isAbsolute, resolve } from 'node:path';

import { parse } from 'jsonc-parser';

import { isFile, readText } from './core/files.ts';
import { isPlainObject } from './core/placeholders.ts';

export interface ContentMapperEntry {
	readonly package: string;
	readonly options?: unknown;
}

export interface ContentMappers {
	/**
	 * The tsconfig that declares the mappers, which their relative paths are relative to.
	 */
	readonly tsconfig: string;
	readonly mappers: readonly ContentMapperEntry[];
}

const readJsonc = (file: string): unknown => {
	const text = isFile(file) ? readText(file).value : undefined;
	return text === undefined ? undefined : parse(text, [], { allowTrailingComma: true });
};

/**
 * The file an `extends` entry names: a path relative to the tsconfig, or a package's file.
 */
const extendedFile = (tsconfig: string, specifier: string): string | undefined => {
	if (specifier.startsWith('.') || isAbsolute(specifier)) {
		const file = resolve(dirname(tsconfig), specifier);
		return isFile(file) ? file : `${file}.json`;
	}
	const require = createRequire(tsconfig);
	for (const candidate of [specifier, `${specifier}/tsconfig.json`]) {
		try {
			return require.resolve(candidate);
		} catch {
			// Try the next candidate.
		}
	}
	return undefined;
};

/**
 * The `contentMappers` of a tsconfig, which a tsconfig inherits through `extends` unless it sets its own. `undefined` when the
 * tsconfig (or every config it extends) declares none.
 */
export const contentMappers = (tsconfig: string, seen = new Set<string>()): ContentMappers | undefined => {
	if (seen.has(tsconfig)) return undefined;
	seen.add(tsconfig);
	const config = readJsonc(tsconfig);
	if (!isPlainObject(config)) return undefined;
	if (Array.isArray(config.contentMappers)) {
		const mappers = config.contentMappers.filter(
			(mapper: unknown): mapper is ContentMapperEntry =>
				isPlainObject(mapper) && typeof mapper.package === 'string',
		);
		return { tsconfig, mappers };
	}
	const extended =
		typeof config.extends === 'string' ? [config.extends] : Array.isArray(config.extends) ? config.extends : [];
	// A later entry in `extends` wins over an earlier one.
	for (const specifier of extended.toReversed()) {
		const file = typeof specifier === 'string' ? extendedFile(tsconfig, specifier) : undefined;
		const found = file === undefined ? undefined : contentMappers(file, seen);
		if (found) return found;
	}
	return undefined;
};

/**
 * The tsconfig that owns inherited content mapper options.
 */
export const declaringTsconfig = (tsconfig: string): string =>
	contentMappers(resolve(tsconfig))?.tsconfig ?? resolve(tsconfig);
