import { Effect, Layer } from 'effect';

import { decode } from './load.ts';

import { envInput } from '../env.ts';

import type { LoadEnvOptions, SchemaOutput } from '../schema.ts';
import type { ConfigError, EffectConfigSchema, SchemaServices } from './load.ts';
import type { Context } from 'effect';

/**
 * Validates `.env`, `.env.<environment>`, `.env.local` and `.env.<environment>.local` with the real environment on top.
 * Never writes `process.env`.
 */
export const loadEnv = <S extends EffectConfigSchema>(
	schema: S,
	options: LoadEnvOptions = {},
): Effect.Effect<SchemaOutput<S>, ConfigError, SchemaServices<S>> =>
	Effect.suspend(() => {
		const { value, validation } = envInput(options);
		return decode(schema, value, validation);
	});

/**
 * A layer that provides `service` with the validated environment variables.
 */
export const layerEnv = <I, S extends EffectConfigSchema>(
	service: Context.Key<I, SchemaOutput<S>>,
	schema: S,
	options: LoadEnvOptions = {},
): Layer.Layer<I, ConfigError, SchemaServices<S>> => Layer.effect(service, loadEnv(schema, options));
