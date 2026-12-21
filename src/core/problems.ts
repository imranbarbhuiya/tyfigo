import { OverridesSource } from './positions.ts';

import type { SourceIndex } from './positions.ts';

export type ProblemCode =
	| 'unsafe-key'
	| 'cyclic-value'
	| 'file-too-large'
	| 'too-deep'
	| 'invalid-environment'
	| 'config-dir-not-found'
	| 'parse-error'
	| 'duplicate-key'
	| 'file-not-found'
	| 'read-error'
	| 'unsupported-file'
	| 'missing-variable'
	| 'unknown-variable'
	| 'invalid-variable'
	| 'unknown-environment'
	| 'invalid-placeholder'
	| 'browser-placeholder'
	| 'placeholder-type'
	| 'unknown-key'
	| 'type-mismatch';

/**
 * Something wrong with a config file. `start` and `length` are UTF-8 byte offsets, `line` and `column` are 1-based and
 * `column` counts UTF-16 code units. A problem in the `overrides` option has no text: its `file` is the override's path, such
 * as `overrides.server.port`, and `line` and `column` are 0.
 */
export interface Problem {
	readonly file: string;
	readonly start: number;
	readonly length: number;
	readonly line: number;
	readonly column: number;
	readonly message: string;
	readonly code: ProblemCode;
}

export const problemAt = (
	source: SourceIndex,
	file: string,
	start: number,
	length: number,
	code: ProblemCode,
	message: string,
): Problem => ({
	file: source instanceof OverridesSource ? source.name(start) : file,
	start,
	length,
	...source.lineColumn(start),
	message,
	code,
});

export const fileProblem = (file: string, code: ProblemCode, message: string): Problem => ({
	file,
	start: 0,
	length: 0,
	line: 1,
	column: 1,
	message,
	code,
});

/**
 * `file:line:column`, or the file alone for a location without text, such as `overrides.server.port`.
 */
export const formatLocation = ({ file, line, column }: { file: string; line: number; column: number }): string =>
	line === 0 ? file : `${file}:${line}:${column}`;

export const formatProblem = (problem: Problem): string =>
	`${formatLocation(problem)} - ${problem.message} (${problem.code})`;

export const formatProblems = (problems: readonly Problem[]): string => problems.map(formatProblem).join('\n');
