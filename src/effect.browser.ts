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
export { ConfigError, ConfigService, layerConfig, loadConfig } from './effect/load.ts';
export type { EffectConfigSchema, SchemaServices } from './effect/load.ts';
export * from './effect/provider.ts';
export { ConfigError as ConfigValidationError } from './effect/load.ts';
export type {
	ConfigIssue,
	ConfigSchema,
	ConfigSource,
	LoadEnvOptions,
	LooseInput,
	SchemaInput,
	SchemaOutput,
} from './schema.ts';
