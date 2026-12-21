import { formatPath, pathKey } from './positions.ts';
import { problemAt } from './problems.ts';

import type { EnvVariables } from './env.ts';
import type { Format } from './formats/index.ts';
import type { Path, PositionMap, SourceIndex } from './positions.ts';
import type { Problem, ProblemCode } from './problems.ts';

export interface PlaceholderSource {
	readonly value: unknown;
	readonly positions: PositionMap;
	readonly source: SourceIndex;
	readonly file: string;
}

export interface PlaceholderInput extends PlaceholderSource, PlaceholderHooks {
	readonly format: Format;
	/**
	 * Select the winning file for a merged value. Each input layer has already been syntax checked.
	 */
	readonly sourceAt?: (path: Path) => PlaceholderSource | undefined;
	/**
	 * Called with each set variable's value that is substituted, then with the whole resolved string. A default is never reported.
	 */
	readonly onSubstitute?: (value: string) => void;

	readonly variables: EnvVariables;
	/**
	 * For an environment or local file, the base value at a path, or `undefined` when the base has no such key. A whole-value
	 * placeholder converts to that value's type. Without it, a placeholder converts to the type of its default, and stays a string
	 * when it has none.
	 */
	readonly baseValueAt?: ((path: Path) => unknown) | undefined;
}

/**
 * How a contract takes part in placeholder resolution.
 */
export interface PlaceholderHooks {
	/**
	 * The variables a contract declares. Any other placeholder name is an `unknown-variable` problem. A whole-value placeholder of a
	 * declared variable keeps its resolved string, skips type conversion and is passed to `decode`, with `fromDefault` set when
	 * the variable was unset or empty and the `${NAME:-default}` text was used.
	 */
	readonly declared?:
		| {
				readonly names: ReadonlySet<string>;
				readonly decode: (path: Path, name: string, text: string, fromDefault: boolean) => void;
		  }
		| undefined;
	/**
	 * When given, an unset variable without a default leaves its placeholder in place and reports the path here instead of
	 * being a `missing-variable` problem.
	 */
	readonly onUnresolved?: ((path: Path) => void) | undefined;
}

export interface PlaceholderResult {
	readonly value: unknown;
	readonly problems: readonly Problem[];
}

const placeholderPattern = /\$\$\{|\$\{([A-Za-z_]\w*)(?:(:-|:\?)([^}]*))?\}|\$\{[^}]*\}?/gu;

const wholeValuePattern = /^\$\{([A-Za-z_]\w*)(?:(:-|:\?)([^}]*))?\}$/u;

export const hasPlaceholder = (text: string): boolean => text.includes('${');

/**
 * An object literal or a null-prototype object. Anything else, such as a `Date`, a `Map` or a class instance, is one value
 * that is never merged into or walked.
 */
export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
	if (typeof value !== 'object' || value === null) return false;
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
};

export const kindOf = (value: unknown): string =>
	value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

const reportAt = (
	input: PlaceholderSource,
	problems: Problem[],
	path: Path,
	raw: string,
	occurrence: number,
	code: ProblemCode,
	message: string,
) => {
	const span = input.positions.get(pathKey(path));
	if (!span) {
		problems.push(problemAt(input.source, input.file, 0, 0, code, message));
		return;
	}

	const from = input.source.charIndex(span.valueStart);
	const slice = input.source.text.slice(from, input.source.charIndex(span.valueStart + span.valueLength));
	let index = -1;
	for (let seen = 0; seen <= occurrence; seen++) {
		index = slice.indexOf(raw, index + 1);
		if (index === -1) break;
	}

	if (index === -1) {
		problems.push(problemAt(input.source, input.file, span.valueStart, span.valueLength, code, message));
	} else {
		const start = input.source.byteOffset(from + index);
		problems.push(
			problemAt(
				input.source,
				input.file,
				start,
				input.source.byteOffset(from + index + raw.length) - start,
				code,
				message,
			),
		);
	}
};

export interface PlaceholderReference {
	readonly name: string;
	readonly operator: ':-' | ':?' | undefined;
	readonly argument: string | undefined;
}

/**
 * The valid placeholders in a string, in order. `$${` escapes are skipped.
 */
export const placeholderReferences = (text: string): PlaceholderReference[] =>
	[...text.matchAll(placeholderPattern)].flatMap(([, name, operator, argument]) =>
		name === undefined ? [] : [{ name, operator: operator as PlaceholderReference['operator'], argument }],
	);

export const wholePlaceholderName = (value: unknown): string | undefined =>
	typeof value === 'string' ? wholeValuePattern.exec(value)?.[1] : undefined;

export const typeSample = (value: unknown, format: Format): unknown => {
	const whole = typeof value === 'string' && wholeValuePattern.exec(value);
	return whole && whole[2] === ':-' ? format.parseScalar(whole[3] ?? '') : value;
};

/**
 * Check syntax in all layers, even where a later layer replaces the value.
 */
export const scanPlaceholders = (
	input: PlaceholderSource,
	onValue?: (path: Path, value: unknown) => void,
): Problem[] => {
	const problems: Problem[] = [];
	const visit = (value: unknown, path: Path) => {
		onValue?.(path, value);
		if (typeof value === 'string' && hasPlaceholder(value)) {
			const occurrences = new Map<string, number>();
			for (const [raw, name] of value.matchAll(placeholderPattern)) {
				if (name !== undefined || raw === '$${') continue;
				const occurrence = occurrences.get(raw) ?? 0;
				occurrences.set(raw, occurrence + 1);
				reportAt(
					input,
					problems,
					path,
					raw,
					occurrence,
					'invalid-placeholder',
					`Invalid placeholder '${raw}' at '${formatPath(path)}'`,
				);
			}
		} else if (Array.isArray(value)) {
			for (const [index, item] of value.entries()) visit(item, [...path, index]);
		} else if (isPlainObject(value)) {
			for (const [key, item] of Object.entries(value)) visit(item, [...path, key]);
		}
	};
	visit(input.value, []);
	return problems;
};

const scalarKinds = new Set(['null', 'boolean', 'number']);

/**
 * Replaces `${VAR}`, `${VAR:-default}` and `${VAR:?message}` in every string value. A string that is exactly one placeholder takes
 * the type of its default, or of the base value it overrides (see {@link PlaceholderInput.baseValueAt}), and is read with the
 * format's scalar rules: `${PORT:-3000}` with `PORT=8080` becomes `8080`, while `${PORT}` stays `'8080'`. A value that does not
 * read as that type is a problem. A placeholder inside a longer string stays a string. `$${` is a literal `${`. Keys are never
 * resolved.
 */
export const resolvePlaceholders = (input: PlaceholderInput): PlaceholderResult => {
	const problems: Problem[] = [];

	const report = (path: Path, raw: string, occurrence: number, code: ProblemCode, message: string) => {
		reportAt(input.sourceAt?.(path) ?? input, problems, path, raw, occurrence, code, message);
	};

	const convert = (whole: RegExpExecArray, resolved: string, path: Path, failed: boolean): unknown => {
		const [text, name = '', operator, argument = ''] = whole;
		const sample = input.baseValueAt
			? input.baseValueAt(path)
			: operator === ':-'
				? input.format.parseScalar(argument)
				: resolved;
		if (failed) return sample === undefined ? resolved : sample;
		const expected = kindOf(sample);
		if (!scalarKinds.has(expected)) return resolved;

		const value = input.format.parseScalar(resolved);
		if (kindOf(value) === expected) return value;
		const variable = Object.hasOwn(input.variables, name) ? input.variables[name] : undefined;
		const origin =
			variable === undefined || (operator === ':-' && variable === '')
				? `the default of '${name}'`
				: `environment variable '${name}'`;
		report(
			path,
			text,
			0,
			'placeholder-type',
			`Expected ${expected} at '${formatPath(path) || '(root)'}' from ${origin}`,
		);
		return sample;
	};

	const resolveString = (text: string, path: Path): unknown => {
		const reported = problems.length;
		const unresolved: string[] = [];
		const occurrences = new Map<string, number>();
		const substituted: string[] = [];
		const resolved = text.replaceAll(
			placeholderPattern,
			(raw, name: string | undefined, operator: string | undefined, argument: string | undefined) => {
				if (raw === '$${') return '${';
				const occurrence = occurrences.get(raw) ?? 0;
				occurrences.set(raw, occurrence + 1);
				if (name === undefined) {
					if (input.sourceAt) return raw;
					report(
						path,
						raw,
						occurrence,
						'invalid-placeholder',
						`Invalid placeholder '${raw}' at '${formatPath(path)}'`,
					);
					return raw;
				}

				if (input.declared && !input.declared.names.has(name)) {
					report(
						path,
						raw,
						occurrence,
						'unknown-variable',
						`Environment variable '${name}' is not declared in the contract's env`,
					);
					return raw;
				}

				const variable = Object.hasOwn(input.variables, name) ? input.variables[name] : undefined;
				const isEmpty = variable === undefined || variable === '';
				if (operator === ':-' && isEmpty) return argument ?? '';
				if (input.onUnresolved && (operator === ':?' ? isEmpty : variable === undefined)) {
					unresolved.push(name);
					return raw;
				}
				if (operator === ':?' && isEmpty) {
					report(
						path,
						raw,
						occurrence,
						'missing-variable',
						argument || `Environment variable '${name}' is required`,
					);
					return raw;
				}

				if (variable === undefined) {
					report(path, raw, occurrence, 'missing-variable', `Environment variable '${name}' is not set`);
					return raw;
				}

				substituted.push(variable);
				return variable;
			},
		);
		// The whole string is a value as well as each set variable in it, so a short secret next to literal text or another
		// placeholder can't leak. A string filled only from defaults holds no environment value.
		if (substituted.length > 0) for (const value of [...substituted, resolved]) input.onSubstitute?.(value);
		if (unresolved.length > 0) {
			input.onUnresolved?.(path);
			return resolved;
		}
		const whole = wholeValuePattern.exec(text);
		if (!whole) return resolved;
		const failed = problems.length > reported;
		const [, name = ''] = whole;
		if (!failed && input.declared?.names.has(name)) {
			input.declared.decode(path, name, resolved, substituted.length === 0);
			return resolved;
		}
		return convert(whole, resolved, path, failed);
	};

	const visit = (value: unknown, path: Path): unknown => {
		if (typeof value === 'string') return hasPlaceholder(value) ? resolveString(value, path) : value;
		if (Array.isArray(value)) return value.map((item, index) => visit(item, [...path, index]));
		if (isPlainObject(value)) {
			return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item, [...path, key])]));
		}
		return value;
	};

	return { value: visit(input.value, []), problems };
};
