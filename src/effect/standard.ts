import { createRequire } from 'node:module';

import type { ConfigSchema, SchemaOutput } from '../schema.ts';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type * as Schema from 'effect/Schema';

/**
 * Only resolve the optional peer when the caller actually supplies an Effect Schema.
 */
export const toStandardSchema = <S extends ConfigSchema>(schema: S): StandardSchemaV1<unknown, SchemaOutput<S>> => {
	if ('~standard' in schema) return schema as StandardSchemaV1<unknown, SchemaOutput<S>>;
	const api = createRequire(import.meta.url)('effect/Schema') as typeof Schema;
	if (!api.isSchema(schema)) throw new TypeError('Expected a Standard Schema or an Effect Schema');
	return api.toStandardSchemaV1(schema, { parseOptions: { errors: 'all' } }) as StandardSchemaV1<
		unknown,
		SchemaOutput<S>
	>;
};
