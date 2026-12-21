import { Buffer } from 'node:buffer';

import { pathKey, SourceIndex } from '../positions.ts';
import { fileProblem, problemAt } from '../problems.ts';

import type { Path, PositionMap, Span } from '../positions.ts';
import type { Problem, ProblemCode } from '../problems.ts';

export type FormatName = 'yaml' | 'toml' | 'jsonc' | 'json5' | 'ini' | 'properties' | 'xml';

/**
 * A parsed config file. `value` is `undefined` when the file could not be parsed at all. An empty file is `{}`.
 */
export interface ParseResult {
	readonly value: unknown;
	readonly positions: PositionMap;
	readonly problems: readonly Problem[];
}

export interface Format {
	readonly name: FormatName;
	readonly parse: (text: string, file?: string) => ParseResult;
	/**
	 * Reads the text a whole-value placeholder resolved to with the format's scalar rules. Returns the text itself when it is not a
	 * number, boolean or null.
	 */
	readonly parseScalar: (text: string) => unknown;
}

export const maxFileBytes = 1_024 * 1_024;

export const tooLarge = (file: string) => fileProblem(file, 'file-too-large', 'File exceeds the 1 MiB limit');

/**
 * The deepest nesting a config file may have. Deeper files are a `too-deep` problem, so a small file can't make parsing,
 * merging or type generation slow or overflow the stack.
 */
export const maxDepth = 64;

const tooDeepMessage = `Nesting is deeper than ${maxDepth} levels`;

/**
 * Whether a parser library's message says it ran out of stack, which only deep nesting does to a file under 1 MiB.
 */
export const isStackOverflowMessage = (message: string): boolean =>
	/call stack|stack space|stack overflow/iu.test(message);

const isStackOverflow = (error: unknown) => error instanceof RangeError && isStackOverflowMessage(error.message);

/**
 * The plain words a parser library's message starts with, up to the first word of 4 or more characters that is also on the
 * line of the error: a file can hold a secret, and problems end up in CI logs and JSON output. File text follows those words,
 * quoted or not, as in `Unexpected identifier 'hunter2'`, `Not a YAML token: hunter2`, `Unsupported YAML version hunter2`
 * and `Missing end tag for element hunter2`. A message with fewer than two words left becomes `fallback`. The problem's
 * position still points at the text.
 */
export const parserMessage = (message: string, fallback: string, text: string, index: number): string => {
	const lineStart = text.lastIndexOf('\n', index - 1) + 1;
	const lineEnd = text.indexOf('\n', index);
	const line = new Set(text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).split(/[^\w']+/u));
	const leading = /^[A-Za-z]+(?:'[a-z]+)?(?:[ ,]+[A-Za-z]+(?:'[a-z]+)?)*/u.exec(message)?.[0] ?? '';
	const words: string[] = [];
	for (const word of leading.replace(/ for element\b.*$/u, ' for an element').split(' ')) {
		// Like redaction, words under 4 characters can't be secrets, and keep `a` in `Must be a newline`.
		const bare = word.replace(/,$/u, '');
		if (bare.length >= 4 && line.has(bare)) break;
		words.push(word);
	}
	return words.length > 1 ? words.join(' ').replace(/,$/u, '') : fallback;
};

export const defineFormat = (format: Format): Format => ({
	...format,
	parse: (text, file = '') => {
		if (Buffer.byteLength(text) > maxFileBytes) {
			return { value: undefined, positions: new Map(), problems: [tooLarge(file)] };
		}
		try {
			return format.parse(text, file);
		} catch (error) {
			// A parser library recursed past the stack before tyfigo could count the depth.
			if (!isStackOverflow(error)) throw error;
			return {
				value: undefined,
				positions: new Map(),
				problems: [fileProblem(file, 'too-deep', tooDeepMessage)],
			};
		}
	},
});

export const isUnsafeKey = (key: string) => key === '__proto__' || key === 'constructor' || key === 'prototype';

export class ParseContext {
	readonly source: SourceIndex;
	readonly file: string;
	readonly positions = new Map<string, Span>();
	readonly problems: Problem[] = [];
	#tooDeep = false;

	constructor(text: string, file: string) {
		this.source = new SourceIndex(text);
		this.file = file;
	}

	/**
	 * Records a span from UTF-16 ranges. The first span recorded for a path wins unless `replace` is set.
	 */
	add(path: Path, key: readonly [number, number], value: readonly [number, number], replace = true) {
		const id = pathKey(path);
		if (!replace && this.positions.has(id)) return;
		this.positions.set(id, this.source.span(path, key, value));
	}

	/**
	 * Records a problem from a UTF-16 range.
	 */
	problem(range: readonly [number, number], code: ProblemCode, message: string) {
		const start = this.source.byteOffset(range[0]);
		this.problems.push(
			problemAt(this.source, this.file, start, this.source.byteOffset(range[1]) - start, code, message),
		);
	}

	safeKey(key: string, range: readonly [number, number]): boolean {
		if (!isUnsafeKey(key)) return true;
		this.problem(range, 'unsafe-key', `Unsafe key '${key}'`);
		return false;
	}

	/**
	 * Whether a value at `depth` (the length of its path) is nested too deeply to read. The first such value is a `too-deep`
	 * problem at `range`, and the file has no value.
	 */
	tooDeep(depth: number, range: readonly [number, number]): boolean {
		if (depth <= maxDepth) return false;
		this.reportTooDeep(range);
		return true;
	}

	/**
	 * Reports that the file is nested too deeply, once.
	 */
	reportTooDeep(range: readonly [number, number]) {
		if (!this.#tooDeep) this.problem(range, 'too-deep', tooDeepMessage);
		this.#tooDeep = true;
	}

	result(value: unknown): ParseResult {
		return { value: this.#tooDeep ? undefined : value, positions: this.positions, problems: this.problems };
	}
}

/**
 * The scalar rule of formats whose values are all text (INI, `.properties` and XML): `true` and `false` are booleans, a number
 * is a number only when JavaScript prints it back as the same text (`8080`, `-1.5`, not `08080`, `1.50` or `1e3`), and
 * anything else stays a string.
 */
export const inferScalar = (text: string): unknown => {
	if (text === 'true') return true;
	if (text === 'false') return false;
	const number = Number(text);
	return text !== '' && Number.isFinite(number) && String(number) === text ? number : text;
};
