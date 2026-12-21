import { configOptions, validateSync, validateAsync } from './schema.ts';

import type { LooseInput, SchemaInput, SchemaOutput } from './schema.ts';
import type { StandardSchemaV1 } from '@standard-schema/spec';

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
export type * from './contract/types.ts';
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
 * Validates a config import (or any value) with a Standard Schema and returns the schema's output.
 *
 * @throws {@link ConfigValidationError} listing every issue, with `file:line:column` when `config` is a config import.
 * @throws TypeError when the schema validates asynchronously; use {@link loadConfigAsync} for those.
 */
export const loadConfig = <S extends StandardSchemaV1>(
	config: LooseInput<SchemaInput<S>>,
	schema: S,
): SchemaOutput<S> => validateSync(schema, config, configOptions(config)) as SchemaOutput<S>;

/**
 * {@link loadConfig} for schemas that may validate asynchronously.
 */
export const loadConfigAsync = async <S extends StandardSchemaV1>(
	config: LooseInput<SchemaInput<S>>,
	schema: S,
): Promise<SchemaOutput<S>> => validateAsync(schema, config, configOptions(config)) as Promise<SchemaOutput<S>>;
