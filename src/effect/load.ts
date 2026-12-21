import { Context, Layer, Data, Effect, Schema, SchemaIssue } from 'effect';

import { ConfigValidationError, configOptions, redactedError, validateStandard, validationIssues } from '../schema.ts';

import type { ConfigIssue, LooseInput, SchemaInput, SchemaOutput, ValidateOptions } from '../schema.ts';
import type { StandardSchemaV1 } from '@standard-schema/spec';

/**
 * A Standard Schema or any Effect Schema, including one that needs services to decode.
 */
export type EffectConfigSchema = StandardSchemaV1 | Schema.Top;

/**
 * The services an Effect Schema needs to decode, or `never` for a Standard Schema.
 */
export type SchemaServices<S> = S extends StandardSchemaV1
	? never
	: S extends Schema.Top
		? S['DecodingServices']
		: never;

export class ConfigError extends Data.TaggedError('ConfigValidationError')<{
	readonly subject: string;
	readonly issues: readonly ConfigIssue[];
}> {
	override get message() {
		return new ConfigValidationError(this.subject, this.issues).message;
	}
}

const standardFormatter = SchemaIssue.makeFormatterStandardSchemaV1();

export const decode = <S extends EffectConfigSchema>(
	schema: S,
	value: unknown,
	options: ValidateOptions,
): Effect.Effect<SchemaOutput<S>, ConfigError, SchemaServices<S>> =>
	Effect.gen(function* () {
		let result: StandardSchemaV1.Result<unknown>;
		if (Schema.isSchema(schema)) {
			result = yield* Schema.decodeUnknownEffect(schema)(value, { errors: 'all' }).pipe(
				Effect.map((output): StandardSchemaV1.Result<unknown> => ({ value: output })),
				Effect.catch((error) => Effect.succeed(standardFormatter(error.issue))),
			);
		} else {
			const pending = validateStandard(schema, value, options);
			result = 'then' in pending ? yield* Effect.promise(async () => pending) : pending;
		}
		const issues = validationIssues(result, options);
		if (result.issues || issues.length > 0) return yield* new ConfigError({ subject: options.subject, issues });
		return result.value;
	}).pipe(
		// A schema that throws dies with the raw error, which may hold the input. It fails with the redacted message instead.
		Effect.catchDefect((defect) =>
			Effect.fail(
				new ConfigError({
					subject: options.subject,
					issues: [{ path: [], message: redactedError(defect, options).message }],
				}),
			),
		),
	) as Effect.Effect<SchemaOutput<S>, ConfigError, SchemaServices<S>>;

/**
 * Validates a config import (or any value) with a Standard Schema or an Effect Schema. Effect Schemas are decoded by
 * Effect itself, so schemas that need services or decode asynchronously work, and so do async Standard Schemas.
 */
export const loadConfig = <S extends EffectConfigSchema>(
	config: LooseInput<SchemaInput<S>>,
	schema: S,
): Effect.Effect<SchemaOutput<S>, ConfigError, SchemaServices<S>> => decode(schema, config, configOptions(config));

/**
 * A layer that provides `service` with the validated config.
 */
export const layerConfig = <I, S extends EffectConfigSchema>(
	service: Context.Key<I, SchemaOutput<S>>,
	config: LooseInput<SchemaInput<S>>,
	schema: S,
): Layer.Layer<I, ConfigError, SchemaServices<S>> => Layer.effect(service, loadConfig(config, schema));

/**
 * Defines a service class for a validated config, with a `layer` that provides it.
 *
 * @example
 * ```ts
 * class AppConfig extends ConfigService<AppConfig>()('app/AppConfig', config, schema) {}
 *
 * const program = Effect.gen(function* () {
 * 	const { port } = yield* AppConfig;
 * }).pipe(Effect.provide(AppConfig.layer));
 * ```
 */
export const ConfigService =
	<Self>() =>
	<const Identifier extends string, S extends EffectConfigSchema>(
		id: Identifier,
		config: LooseInput<SchemaInput<S>>,
		schema: S,
	) => {
		const service = Context.Service<Self, SchemaOutput<S>>()(id);
		return Object.assign(service, {
			layer: Layer.effect(service, loadConfig(config, schema)),
		});
	};
