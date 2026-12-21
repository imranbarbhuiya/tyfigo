import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { UsageError } from './contracts.ts';

import { evaluate, runAsync } from '../contract/evaluate.ts';
import { processEnv } from '../core/env.ts';
import { readText } from '../core/files.ts';
import { discoverEnvironments } from '../core/layers.ts';
import { isPlainObject } from '../core/placeholders.ts';
import { formatPath, pathKey } from '../core/positions.ts';
import { createRedactor } from '../core/redact.ts';
import { toStandardSchema } from '../effect/standard.ts';
import { sourceOf } from '../runtime/resolve.ts';

import type { EvaluateOptions, Steps, Validation } from '../contract/evaluate.ts';
import type { EnvVariables } from '../core/env.ts';
import type { Path, Problem } from '../core/index.ts';
import type { ValidateOptions } from '../schema.ts';
import type { LoadedContract } from './contracts.ts';
import type { StandardSchemaV1 } from '@standard-schema/spec';

export interface Diagnostic {
	readonly file: string;
	readonly line: number;
	readonly column: number;
	/**
	 * A problem code, `schema` for a schema issue, or `error` when a schema throws.
	 */
	readonly code: string;
	readonly message: string;
}

export interface CheckResult {
	readonly contract: string;
	readonly environment: string | undefined;
	readonly diagnostics: readonly Diagnostic[];
	/**
	 * Values left unresolved in structural mode.
	 */
	readonly unchecked: number;
	/**
	 * Set when the schema threw on the partial config of structural mode, so the check is incomplete.
	 */
	readonly incomplete: Incomplete | undefined;
}

export interface Incomplete {
	/**
	 * The redacted message of the error the schema threw.
	 */
	readonly message: string;
	/**
	 * The top-level keys the schema was run again without, so that issues elsewhere are still reported. Empty when the whole
	 * config is unchecked, so there was nothing to run the schema again on.
	 */
	readonly skipped: readonly (string | number)[];
}

export interface CheckOptions {
	readonly environments: readonly string[];
	readonly envFiles: readonly string[];
	readonly processEnv: boolean;
	readonly cwd: string;
}

const fromProblem = (problem: Problem): Diagnostic => ({
	file: problem.file,
	line: problem.line,
	column: problem.column,
	code: problem.code,
	message: problem.message,
});

const startsWith = (path: readonly PropertyKey[], prefix: Path) =>
	prefix.length <= path.length && prefix.every((segment, index) => String(path[index]) === String(segment));

/**
 * Removes all unresolved paths in one walk. Objects omit an unresolved property, while arrays retain their index as undefined.
 */
const stripUnchecked = (value: unknown, paths: readonly Path[]): unknown => {
	const keys = new Set(paths.map(pathKey));
	const visit = (item: unknown, path: Path): unknown => {
		if (keys.has(pathKey(path))) return undefined;
		if (Array.isArray(item)) {
			return item.map((child, index) => {
				const childPath = [...path, index];
				return keys.has(pathKey(childPath)) ? undefined : visit(child, childPath);
			});
		}
		if (!isPlainObject(item)) return item;
		const result: Record<string, unknown> = {};
		for (const [name, child] of Object.entries(item)) {
			const childPath = [...path, name];
			if (!keys.has(pathKey(childPath))) result[name] = visit(child, childPath);
		}
		return result;
	};
	return visit(value, []);
};

interface SchemaRun {
	readonly issues: readonly StandardSchemaV1.Issue[];
	/**
	 * The message of the error the schema threw, if it threw.
	 */
	readonly thrown: string | undefined;
}

/**
 * Runs the contract schema, catching a throw instead of letting it end the check.
 */
function* runSchema(
	schema: StandardSchemaV1,
	value: unknown,
	options: ValidateOptions,
): Generator<Validation, SchemaRun, StandardSchemaV1.Result<unknown>> {
	let thrown: string | undefined;
	const fail = (error: unknown) => {
		thrown = error instanceof Error ? error.message : String(error);
		return { issues: [] };
	};
	const guarded: StandardSchemaV1 = {
		'~standard': {
			...schema['~standard'],
			validate(input: unknown) {
				try {
					const result = schema['~standard'].validate(input);
					return 'then' in result ? result.catch(fail) : result;
				} catch (error) {
					return fail(error);
				}
			},
		},
	};
	const result = yield { schema: guarded, value, options };
	return { issues: result.issues ?? [], thrown };
}

const issuePath = (issue: StandardSchemaV1.Issue) =>
	Array.from(issue.path ?? [], (segment) => (typeof segment === 'object' ? segment.key : segment));

function* checkSteps(contract: LoadedContract, options: EvaluateOptions): Steps<Omit<CheckResult, 'contract'>> {
	const evaluation = yield* evaluate(contract, options);
	const diagnostics = evaluation.problems.map(fromProblem);
	const { resolved, unchecked, environment } = evaluation;
	let incomplete: Incomplete | undefined;
	if (contract.schema && resolved && diagnostics.length === 0) {
		const source = sourceOf(resolved);
		const schema = toStandardSchema(contract.schema);
		const validation = { subject: `config ${contract.file}`, source, redact: resolved.redact };
		// An unresolved placeholder would reach the schema's transforms, which may throw on it (new URL('${API_URL}')).
		const partial = stripUnchecked(evaluation.value, unchecked);
		let run = yield* runSchema(schema, partial, validation);
		let hidden: readonly Path[] = unchecked;
		if (run.thrown !== undefined && unchecked.length > 0) {
			// A transform over an unchecked value can throw on the partial config. Run the schema again without the top-level
			// keys that hold unchecked values, so that issues in the rest are still reported.
			const message = resolved.redact(run.thrown);
			const roots = [...new Set(unchecked.flatMap((path) => path.slice(0, 1)))];
			if (roots.length === 0) {
				// The root itself is unchecked, so nothing is left to check without it.
				run = { issues: [], thrown: undefined };
				incomplete = { message, skipped: [] };
			} else {
				const without = roots.map((key) => [key]);
				const retry = yield* runSchema(schema, stripUnchecked(partial, without), validation);
				// A throw without the unresolved values is independent of them. It stays an error diagnostic, even when
				// --allow-incomplete was requested.
				run = retry;
				if (retry.thrown === undefined) {
					hidden = [...unchecked, ...without];
					incomplete = { message, skipped: roots };
				}
			}
		}
		if (run.thrown !== undefined) {
			diagnostics.push({
				file: contract.file,
				line: 1,
				column: 1,
				code: 'error',
				message: resolved.redact(run.thrown),
			});
		}
		for (const issue of run.issues) {
			const path = issuePath(issue);
			if (hidden.some((prefix) => startsWith(path, prefix))) continue;
			const keys = path.filter((segment) => typeof segment !== 'symbol');
			const position = source.position(keys);
			diagnostics.push({
				file: position?.file ?? contract.file,
				line: position?.line ?? 1,
				column: position?.column ?? 1,
				code: 'schema',
				message: `${formatPath(keys) || '(root)'}: ${resolved.redact(issue.message)}`,
			});
		}
	}
	return { environment, diagnostics, unchecked: unchecked.length, incomplete };
}

const readEnvFiles = (files: readonly string[], cwd: string): Record<string, string> => {
	const variables: Record<string, string> = {};
	for (const file of files) {
		const text = readText(resolve(cwd, file)).value;
		if (text === undefined) throw new UsageError(`Cannot read env file ${file}`);
		try {
			Object.assign(variables, parseEnv(text));
		} catch {
			throw new UsageError(`Cannot parse env file ${file}`);
		}
	}
	return variables;
};

export const checkContracts = async (
	contracts: readonly LoadedContract[],
	options: CheckOptions,
): Promise<{ readonly structural: boolean; readonly results: readonly CheckResult[] }> => {
	const structural = options.envFiles.length === 0 && !options.processEnv;
	const env: EnvVariables = structural
		? {}
		: { ...readEnvFiles(options.envFiles, options.cwd), ...(options.processEnv ? processEnv() : {}) };
	// An error the steps don't catch, such as one from the contract's own code, may repeat a value it was given or one it
	// read from the process environment itself.
	const redact = createRedactor([...Object.values(processEnv()), ...Object.values(env)]);
	const results: CheckResult[] = [];
	for (const contract of contracts) {
		// Without declared environments, structural mode checks each environment file it finds. Resolved mode picks the
		// environment from APP_ENV or NODE_ENV in the given sources, as the app would.
		const environments =
			options.environments.length > 0
				? options.environments
				: (contract.environments ?? [undefined, ...(structural ? discoverEnvironments(contract.file) : [])]);
		for (const environment of environments) {
			const settings = { environment, env, envFiles: false, local: false, structural, setDefaults: true };
			try {
				results.push({ contract: contract.path, ...(await runAsync(checkSteps(contract, settings))) });
			} catch (error) {
				results.push({
					contract: contract.path,
					environment,
					unchecked: 0,
					incomplete: undefined,
					diagnostics: [
						{
							file: contract.path,
							line: 1,
							column: 1,
							code: 'error',
							message: redact(error instanceof Error ? error.message : String(error)),
						},
					],
				});
			}
		}
	}
	return { structural, results };
};
