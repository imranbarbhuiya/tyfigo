import {
	fileProblem,
	pathKey,
	prepareConfig,
	problemAt,
	processEnv,
	resolveMerged,
	selectEnvironment,
} from '../core/index.ts';
import { toStandardSchema } from '../effect/standard.ts';
import { validateStandard } from '../schema.ts';

import type { MergedConfig, Path, Problem, ProblemCode, ResolvedConfig } from '../core/index.ts';
import type { ConfigSchema, ValidateOptions } from '../schema.ts';
import type { EnvSchemas, ContractLoadOptions } from './types.ts';
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';

/**
 * The runtime fields of a contract. The CLI reads only these, so a contract built by another copy of tyfigo still works.
 */
export interface ContractData {
	readonly file: string;
	readonly environments: readonly string[] | undefined;
	readonly env: EnvSchemas | undefined;
	readonly schema: ConfigSchema | undefined;
}

export interface EvaluateOptions extends ContractLoadOptions {
	/**
	 * Leave placeholders of unset variables in place and record their paths in {@link Evaluation.unchecked} instead of reporting
	 * them as missing.
	 */
	readonly structural?: boolean | undefined;
	/**
	 * Report a declared default that decodes to `undefined` or `null` in a contract without a schema. The content mapper types a
	 * placeholder with a default as set, so `tyfigo check` holds the config to that.
	 */
	readonly setDefaults?: boolean | undefined;
}

/**
 * One schema run. The driver validates it synchronously or asynchronously and sends back the result.
 */
export interface Validation {
	readonly schema: StandardSchemaV1;
	readonly value: unknown;
	readonly options: ValidateOptions;
}

export type Steps<T> = Generator<Validation, T, StandardSchemaV1.Result<unknown>>;

export interface Evaluation {
	readonly environment: string | undefined;
	readonly merged: MergedConfig | undefined;
	readonly resolved: ResolvedConfig | undefined;
	/**
	 * The resolved config with declared variables decoded, before the contract schema runs.
	 */
	readonly value: unknown;
	readonly problems: readonly Problem[];
	/**
	 * Paths whose value still holds an unresolved placeholder, in structural mode.
	 */
	readonly unchecked: readonly Path[];
}

export const runSync = <T>(steps: Steps<T>): T => {
	let step = steps.next();
	while (!step.done) {
		const { schema, value, options } = step.value;
		const result = validateStandard(schema, value, options);
		if ('then' in result) {
			void result.catch(() => undefined);
			throw new TypeError(`The schema for the ${options.subject} validates asynchronously. Use load() instead.`);
		}
		step = steps.next(result);
	}
	return step.value;
};

export const runAsync = async <T>(steps: Steps<T>): Promise<T> => {
	let step = steps.next();
	while (!step.done) {
		const { schema, value, options } = step.value;
		step = steps.next(await validateStandard(schema, value, options));
	}
	return step.value;
};

const setAt = (root: unknown, path: Path, value: unknown): unknown => {
	const [key, ...rest] = path;
	if (key === undefined) return value;
	const parent = root as Record<string | number, unknown>;
	parent[key] = setAt(parent[key], rest, value);
	return root;
};

const problemAtPath = (merged: MergedConfig, path: Path, code: ProblemCode, message: string): Problem => {
	const layer = merged.sourceAt(path);
	const span = merged.positions.get(pathKey(path));
	return layer && span
		? problemAt(layer.source, layer.file, span.valueStart, span.valueLength, code, message)
		: fileProblem(merged.file, code, message);
};

/**
 * Standard Schema's types are erased. Some decoders also expose Standard JSON Schema, which lets us inspect a single
 * output kind without running the validator for a variable that might be overridden.
 */
const outputKind = (schema: ConfigSchema): string | undefined => {
	if (!('~standard' in schema)) return undefined;
	const standard: Partial<StandardJSONSchemaV1.Props> = schema['~standard'];
	try {
		const type = standard.jsonSchema?.output({ target: 'draft-2020-12' }).type;
		if (type === 'integer') return 'number';
		return typeof type === 'string' ? type : undefined;
	} catch {
		// A transform may have no JSON Schema representation.
		return undefined;
	}
};

/**
 * Merge and resolve a contract's config, decoding each whole-value placeholder of a declared variable through its schema.
 */
export function* evaluate(contract: ContractData, options: EvaluateOptions = {}): Steps<Evaluation> {
	const env = options.env ?? processEnv();
	const environment = selectEnvironment(env, options.environment);
	if (environment !== undefined && contract.environments && !contract.environments.includes(environment)) {
		return {
			environment,
			merged: undefined,
			resolved: undefined,
			value: undefined,
			unchecked: [],
			// The name may come from APP_ENV, so it stays out of the message.
			problems: [
				fileProblem(
					contract.file,
					'unknown-environment',
					`The environment is not one of the contract's environments: ${contract.environments.join(', ')}`,
				),
			],
		};
	}

	const merged = prepareConfig(contract.file, {
		environment,
		env,
		envFiles: options.envFiles,
		local: options.local,
		dir: options.dir,
		overrides: options.overrides,
		strict: contract.schema === undefined,
		declaredKinds:
			contract.schema === undefined && contract.env
				? new Map(Object.entries(contract.env).map(([name, schema]) => [name, () => outputKind(schema)]))
				: undefined,
	});
	const decodes: { path: Path; name: string; text: string; fromDefault: boolean }[] = [];
	const unchecked: Path[] = [];
	const resolved = resolveMerged(merged, {
		declared: contract.env && {
			names: new Set(Object.keys(contract.env)),
			decode: (path, name, text, fromDefault) => decodes.push({ path, name, text, fromDefault }),
		},
		onUnresolved: options.structural ? (path) => unchecked.push(path) : undefined,
	});
	const problems = [...resolved.problems];
	let value = resolved.value;
	for (const { path, name, text, fromDefault } of decodes) {
		const schema = contract.env?.[name];
		if (!schema) continue;
		const result = yield {
			schema: toStandardSchema(schema),
			value: text,
			options: { subject: `environment variable ${name}`, redact: resolved.redact },
		};
		if (result.issues) {
			const messages = result.issues.map((issue) => resolved.redact(issue.message)).join('; ');
			problems.push(
				problemAtPath(
					merged,
					path,
					'invalid-variable',
					`Environment variable '${name}' is invalid: ${messages}`,
				),
			);
		} else if (
			options.setDefaults &&
			fromDefault &&
			(result.value === undefined || result.value === null) &&
			contract.schema === undefined
		) {
			// Without a schema, the mapper types a defaulted placeholder as set, so a default that decodes to nothing would
			// type-check and then be missing at run time.
			problems.push(
				problemAtPath(
					merged,
					path,
					'invalid-variable',
					`The default of environment variable '${name}' decodes to ${String(result.value)}, but a placeholder with a default is typed as set`,
				),
			);
		} else value = setAt(value, path, result.value);
	}
	return { environment, merged, resolved, value, problems, unchecked };
}
