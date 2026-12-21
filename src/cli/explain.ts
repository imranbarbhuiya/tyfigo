import {
	isPlainObject,
	pathKey,
	placeholderReferences,
	prepareConfig,
	processEnv,
	resolveMerged,
	selectEnvironment,
} from '../core/index.ts';

import type { EnvVariables, MergedConfig, Path, Redact } from '../core/index.ts';
import type { LoadedContract } from './contracts.ts';

export interface ExplainOptions {
	readonly environment?: string | undefined;
	readonly showValues: boolean;
}

export interface Setter {
	readonly file: string;
	readonly line: number;
}

export interface Explanation {
	readonly contract: string;
	readonly environment: string | undefined;
	readonly path: Path;
	/**
	 * Every layer that sets the path, in the order they apply.
	 */
	readonly setters: readonly Setter[];
	/**
	 * True when the layers' objects merge, rather than the last one replacing the others.
	 */
	readonly merges: boolean;
	readonly origins: readonly string[];
	/**
	 * JSON text, with secrets as `[redacted]` by the redaction policy. Only with `showValues`.
	 */
	readonly value?: string | undefined;
}

/**
 * Parses `server.port`, `features[0]` or `features.0`. A numeric segment is an array index when the value there is an array.
 */
const parsePath = (text: string, value: unknown): Path | undefined => {
	const path: (string | number)[] = [];
	let current = value;
	for (const [, key, index] of text.matchAll(/([^.[\]]+)|\[(\d+)\]/gu)) {
		const segment = index === undefined ? (key ?? '') : Number(index);
		if (Array.isArray(current) && /^\d+$/u.test(String(segment))) {
			path.push(Number(segment));
			current = current[Number(segment)];
		} else if (isPlainObject(current) && typeof segment === 'string' && Object.hasOwn(current, segment)) {
			path.push(segment);
			current = current[segment];
		} else return undefined;
	}
	return path;
};

const valueAt = (value: unknown, path: Path): unknown =>
	path.reduce<unknown>((current, segment) => (current as Record<string | number, unknown>)[segment], value);

const isSet = (variables: EnvVariables, name: string) =>
	Object.hasOwn(variables, name) && variables[name] !== undefined;

const originsOf = (raw: unknown, variables: EnvVariables): string[] => {
	if (typeof raw !== 'string') {
		return [isPlainObject(raw) ? 'object' : Array.isArray(raw) ? 'array' : 'literal value'];
	}
	const references = placeholderReferences(raw);
	if (references.length === 0) return ['literal value'];
	return references.map(({ name, operator }) => {
		const value = isSet(variables, name) ? variables[name] : undefined;
		if (operator === ':-' && !value) {
			return `default of \${${name}:-…}, because ${name} is ${value === '' ? 'empty' : 'unset'}`;
		}
		if (value === undefined) return `environment variable ${name}, which is not set`;
		return `environment variable ${name}`;
	});
};

/**
 * The resolved value with each scalar passed through the redaction policy. A scalar that holds a secret becomes `[redacted]`.
 */

const reachesSetVariable = (raw: unknown, variables: EnvVariables): boolean => {
	if (typeof raw !== 'string') return false;
	return placeholderReferences(raw).some(({ name, operator }) => {
		const value = variables[name];
		return isSet(variables, name) && !(operator === ':-' && !value) && !(operator === ':?' && !value);
	});
};

const display = (value: unknown, raw: unknown, variables: EnvVariables, redact: Redact): unknown => {
	if (Array.isArray(value)) {
		return value.map((item, index) =>
			display(item, Array.isArray(raw) ? raw[index] : undefined, variables, redact),
		);
	}
	if (isPlainObject(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				display(item, isPlainObject(raw) ? raw[key] : undefined, variables, redact),
			]),
		);
	}
	if (reachesSetVariable(raw, variables)) return '[redacted]';
	const text = typeof value === 'string' ? value : JSON.stringify(value);
	if (typeof text !== 'string') return value;
	const safe = redact(text);
	return safe === text ? value : safe;
};

// The key's line: an object's value starts at its first child.
const settersOf = (merged: MergedConfig, path: Path): Setter[] =>
	merged.layers.flatMap((layer) => {
		const span = layer.positions.get(pathKey(path));
		return span ? [{ file: layer.file, line: layer.source.lineColumn(span.keyStart).line }] : [];
	});

/**
 * Explains a dot path in one contract, or returns `undefined` when its config has no such path.
 */
export const explainContract = (
	contract: LoadedContract,
	dotPath: string,
	options: ExplainOptions,
): Explanation | undefined => {
	const env = processEnv();
	const environment = selectEnvironment(env, options.environment);
	const merged = prepareConfig(contract.file, { environment, env, strict: contract.schema === undefined });
	const path = parsePath(dotPath, merged.value);
	if (!path) return undefined;
	const raw = valueAt(merged.value, path);
	const explanation: Explanation = {
		contract: contract.path,
		environment,
		path,
		setters: settersOf(merged, path),
		merges: isPlainObject(raw),
		origins: originsOf(raw, merged.variables),
	};
	if (!options.showValues) return explanation;
	const resolved = resolveMerged(merged);
	return {
		...explanation,
		value: JSON.stringify(
			display(valueAt(resolved.value, path), valueAt(merged.value, path), merged.variables, resolved.redact),
			null,
			2,
		),
	};
};
