import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { UsageError } from './contracts.ts';

import { evaluate, runAsync } from '../contract/evaluate.ts';
import { processEnv } from '../core/env.ts';
import { readText } from '../core/files.ts';
import { discoverEnvironments } from '../core/layers.ts';
import { isPlainObject } from '../core/placeholders.ts';
import { formatPath } from '../core/positions.ts';
import { toStandardSchema } from '../effect/standard.ts';
import { sourceOf } from '../runtime/resolve.ts';

import type { EvaluateOptions, Steps } from '../contract/evaluate.ts';
import type { EnvVariables } from '../core/env.ts';
import type { Path, Problem } from '../core/index.ts';
import type { LoadedContract } from './contracts.ts';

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
 * A copy of `value` without the value at `path`: an object loses the key, and an array item becomes `undefined`.
 */
const omit = (value: unknown, path: Path): unknown => {
	const [key, ...rest] = path;
	if (key === undefined) return undefined;
	if (Array.isArray(value)) return value.map((item, index) => (index === key ? omit(item, rest) : item));
	if (!isPlainObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value).flatMap(([name, item]) =>
			name === key ? (rest.length === 0 ? [] : [[name, omit(item, rest)]]) : [[name, item]],
		),
	);
};

function* checkSteps(contract: LoadedContract, options: EvaluateOptions): Steps<Omit<CheckResult, 'contract'>> {
	const evaluation = yield* evaluate(contract, options);
	const diagnostics = evaluation.problems.map(fromProblem);
	const { resolved, unchecked, environment } = evaluation;
	if (contract.schema && resolved && diagnostics.length === 0) {
		const source = sourceOf(resolved);
		const result = yield {
			schema: toStandardSchema(contract.schema),
			// An unresolved placeholder would reach the schema's transforms, which may throw on it (new URL('${API_URL}')).
			value: unchecked.reduce(omit, evaluation.value),
			options: { subject: `config ${contract.file}`, source, redact: resolved.redact },
		};
		for (const issue of result.issues ?? []) {
			const path = Array.from(issue.path ?? [], (segment) =>
				typeof segment === 'object' ? segment.key : segment,
			);
			if (unchecked.some((prefix) => startsWith(path, prefix))) continue;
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
	return { environment, diagnostics, unchecked: unchecked.length };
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
	const results: CheckResult[] = [];
	for (const contract of contracts) {
		// Without declared environments, structural mode checks each environment file it finds. Resolved mode picks the
		// environment from APP_ENV or NODE_ENV in the given sources, as the app would.
		const environments =
			options.environments.length > 0
				? options.environments
				: (contract.environments ?? [undefined, ...(structural ? discoverEnvironments(contract.file) : [])]);
		for (const environment of environments) {
			const settings = { environment, env, envFiles: false, local: false, structural };
			try {
				results.push({ contract: contract.path, ...(await runAsync(checkSteps(contract, settings))) });
			} catch (error) {
				results.push({
					contract: contract.path,
					environment,
					unchecked: 0,
					diagnostics: [
						{
							file: contract.path,
							line: 1,
							column: 1,
							code: 'error',
							message: error instanceof Error ? error.message : String(error),
						},
					],
				});
			}
		}
	}
	return { structural, results };
};
