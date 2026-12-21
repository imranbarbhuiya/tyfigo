import { toStandardSchema } from './effect/standard.ts';
import { envInput } from './env.ts';
import { configOptions, validateSync, validateAsync } from './schema.ts';

import type { ConfigSchema, LoadEnvOptions, LooseInput, SchemaInput, SchemaOutput } from './schema.ts';

export type {
	LocatedSpan,
	Path,
	Problem,
	ProblemCode,
	ResolvedConfig,
	ResolvedLayer,
	ResolveOptions,
	Span,
} from './core/index.ts';
export * from './contract/index.ts';
export { ConfigModuleError } from './runtime/resolve.ts';
export { ConfigValidationError } from './schema.ts';
export type {
	ConfigIssue,
	ConfigSchema,
	ConfigSource,
	LoadEnvOptions,
	LooseInput,
	SchemaInput,
	SchemaOutput,
} from './schema.ts';

/**
 * Validates a config import with a Standard Schema or a service-free Effect Schema.
 */
export const loadConfig = <S extends ConfigSchema>(config: LooseInput<SchemaInput<S>>, schema: S): SchemaOutput<S> =>
	validateSync(toStandardSchema(schema), config, configOptions(config));

export const loadConfigAsync = async <S extends ConfigSchema>(
	config: LooseInput<SchemaInput<S>>,
	schema: S,
): Promise<SchemaOutput<S>> => validateAsync(toStandardSchema(schema), config, configOptions(config));

/**
 * Validates dotenv files and the real environment without modifying process.env.
 */
export const loadEnv = <S extends ConfigSchema>(schema: S, options: LoadEnvOptions = {}): SchemaOutput<S> => {
	const { value, validation } = envInput(options);
	return validateSync(toStandardSchema(schema), value, validation);
};

export const loadEnvAsync = async <S extends ConfigSchema>(
	schema: S,
	options: LoadEnvOptions = {},
): Promise<SchemaOutput<S>> => {
	const { value, validation } = envInput(options);
	return validateAsync(toStandardSchema(schema), value, validation);
};
