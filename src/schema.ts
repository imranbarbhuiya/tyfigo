import { formatPath } from './core/positions.ts';
import { formatLocation } from './core/problems.ts';
import { createRedactor } from './core/redact.ts';
import { getConfigSource } from './runtime/source.ts';

import type { EnvOptions } from './core/env.ts';
import type { Redact } from './core/redact.ts';
import type { ConfigSource } from './runtime/source.ts';
import type { StandardSchemaV1 } from '@standard-schema/spec';

// The public declaration must also work when the optional peer is absent.
interface SchemaDecoder {
	readonly '~effect/Schema/Schema': '~effect/Schema/Schema';
	readonly Type: unknown;
	readonly Encoded: unknown;
	readonly DecodingServices: unknown;
}

/**
 * A Standard Schema (Zod, Valibot, ArkType, …) or an Effect Schema without decoding services.
 */
export type ConfigSchema = StandardSchemaV1 | (SchemaDecoder & { readonly DecodingServices: never });

export type SchemaInput<S> = S extends StandardSchemaV1
	? StandardSchemaV1.InferInput<S>
	: S extends SchemaDecoder
		? S['Encoded']
		: never;

export type SchemaOutput<S> = S extends StandardSchemaV1
	? StandardSchemaV1.InferOutput<S>
	: S extends SchemaDecoder
		? S['Type']
		: never;

/**
 * A schema input with literals widened and everything readonly, so a schema-less config import is assignable to it.
 */
export type LooseInput<T> = T extends string
	? string
	: T extends number
		? number
		: T extends boolean
			? boolean
			: T extends readonly (infer U)[]
				? readonly LooseInput<U>[]
				: T extends object
					? { readonly [K in keyof T]: LooseInput<T[K]> }
					: T;

export interface ConfigIssue {
	readonly path: readonly PropertyKey[];
	readonly message: string;
	/**
	 * `file:line:column` when the value came from a config import, or the file alone when the key has no position.
	 */
	readonly location?: string | undefined;
}

const formatIssue = (issue: ConfigIssue): string => {
	const path = formatPath(issue.path.map((segment) => (typeof segment === 'symbol' ? String(segment) : segment)));
	const text = path ? `${path}: ${issue.message}` : issue.message;
	return issue.location ? `${issue.location} - ${text}` : text;
};

/**
 * Thrown with every issue at once when a config or the environment does not match its schema.
 */
export class ConfigValidationError extends Error {
	readonly subject: string;
	readonly issues: readonly ConfigIssue[];

	constructor(subject: string, issues: readonly ConfigIssue[]) {
		super([`Invalid ${subject}:`, ...issues.map((issue) => `  ${formatIssue(issue)}`)].join('\n'));
		this.name = 'ConfigValidationError';
		this.subject = subject;
		this.issues = issues;
	}
}

export type { ConfigSource } from './runtime/source.ts';

export const configSource = (config: unknown): ConfigSource | undefined => {
	const source = getConfigSource(config);
	return typeof source?.file === 'string' && typeof source.position === 'function' ? source : undefined;
};

const locateIssue = (source: ConfigSource, path: readonly PropertyKey[]): string => {
	const end = path.findIndex((segment) => typeof segment === 'symbol');
	const keys = (end === -1 ? path : path.slice(0, end)) as readonly (string | number)[];
	const position = source.position(keys);
	return position ? formatLocation(position) : source.file;
};

export interface ValidateOptions {
	readonly subject: string;
	readonly source?: ConfigSource | undefined;
	readonly redact?: Redact | undefined;
	readonly issues?: readonly ConfigIssue[] | undefined;
}

const redactorFor = (options: ValidateOptions): Redact => options.redact ?? options.source?.redact ?? ((text) => text);

export const configOptions = (value: unknown): ValidateOptions => {
	const source = configSource(value);
	return {
		subject: source ? `config ${source.file}` : 'config',
		source,
		// A scalar root has no object on which to attach a ConfigSource.
		redact: source?.redact ?? (typeof value === 'string' ? createRedactor([value]) : undefined),
	};
};

export const validationIssues = (result: StandardSchemaV1.Result<unknown>, options: ValidateOptions): ConfigIssue[] => {
	const issues = [...(options.issues ?? [])];
	const redact = redactorFor(options);
	for (const issue of result.issues ?? []) {
		const path = Array.from(issue.path ?? [], (segment) => (typeof segment === 'object' ? segment.key : segment));
		issues.push({
			path,
			message: redact(issue.message),
			location: options.source && locateIssue(options.source, path),
		});
	}
	return issues;
};

export const validationOutput = <T>(result: StandardSchemaV1.Result<T>, options: ValidateOptions): T => {
	const issues = validationIssues(result, options);
	if (result.issues || issues.length > 0) throw new ConfigValidationError(options.subject, issues);
	return result.value;
};

/**
 * A copy of an error a schema threw that holds only its redacted message, and its `name` and `code` when they are strings. The
 * original may carry the input in `input`, `cause` or other properties, which Node prints for an uncaught error.
 */
export const redactedError = (error: unknown, options: ValidateOptions): Error => {
	const copy = new Error(redactorFor(options)(error instanceof Error ? error.message : String(error)));
	if (typeof error !== 'object' || error === null) return copy;
	const { name, code } = error as { name?: unknown; code?: unknown };
	// Like Error.prototype.name, so that it isn't printed as a property.
	if (typeof name === 'string') {
		Object.defineProperty(copy, 'name', { value: redactorFor(options)(name), writable: true, configurable: true });
	}
	if (typeof code === 'string') Object.assign(copy, { code: redactorFor(options)(code) });
	return copy;
};

// Some custom validators throw or reject instead of returning issues.
export const validateStandard = <T>(schema: StandardSchemaV1<unknown, T>, value: unknown, options: ValidateOptions) => {
	const protect = (error: unknown): never => {
		throw redactedError(error, options);
	};
	try {
		const pending = schema['~standard'].validate(value);
		return 'then' in pending ? pending.catch(protect) : pending;
	} catch (error) {
		return protect(error);
	}
};

export const validateSync = <T>(schema: StandardSchemaV1<unknown, T>, value: unknown, options: ValidateOptions): T => {
	const result = validateStandard(schema, value, options);
	if ('then' in result) {
		void result.catch(() => undefined);
		throw new TypeError(`The schema for the ${options.subject} validates asynchronously. Use the async loader.`);
	}
	return validationOutput(result, options);
};

export const validateAsync = async <T>(
	schema: StandardSchemaV1<unknown, T>,
	value: unknown,
	options: ValidateOptions,
): Promise<T> => validationOutput(await validateStandard(schema, value, options), options);

export interface LoadEnvOptions extends EnvOptions {
	/**
	 * Where to start looking for `.env` files, which are searched there and then in the nearest directory with a
	 * `package.json`. Defaults to `process.cwd()`.
	 */
	readonly cwd?: string | undefined;
}
