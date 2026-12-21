import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { defineConfig } from '../../src/index.ts';

import type {
	ContractEnvName,
	ContractEnvOutput,
	ContractInput,
	ContractLoadOptions,
	ContractOutput,
	TyfigoContract,
} from '../../src/index.ts';

const file = '/config/app.config.yaml';

const typed = () =>
	defineConfig({
		file,
		env: { PORT: z.coerce.number(), SENTRY_DSN: z.url().optional() },
		schema: z.object({ port: z.number(), tags: z.array(z.string()), retries: z.number().default(3) }),
	});

const bare = () => defineConfig({ file });

describe('contract types', () => {
	it('exposes the schema input and output', () => {
		type Contract = ReturnType<typeof typed>;
		expectTypeOf<Contract>().toExtend<TyfigoContract<z.ZodObject, NonNullable<Contract['env']>>>();
		expectTypeOf<ContractInput<Contract>>().toEqualTypeOf<{
			port: number;
			tags: string[];
			retries?: number | undefined;
		}>();
		expectTypeOf<ContractOutput<Contract>>().toEqualTypeOf<{
			readonly port: number;
			readonly tags: readonly string[];
			readonly retries: number;
		}>();
		expectTypeOf<ReturnType<Contract['loadSync']>>().toEqualTypeOf<ContractOutput<Contract>>();
		expectTypeOf<ReturnType<Contract['load']>>().toEqualTypeOf<Promise<ContractOutput<Contract>>>();
	});

	it('exposes the env names and decoded outputs', () => {
		type Contract = ReturnType<typeof typed>;
		expectTypeOf<ContractEnvName<Contract>>().toEqualTypeOf<'PORT' | 'SENTRY_DSN'>();
		expectTypeOf<ContractEnvOutput<Contract, 'PORT'>>().toEqualTypeOf<number>();
		expectTypeOf<ContractEnvOutput<Contract, 'SENTRY_DSN'>>().toEqualTypeOf<string | undefined>();
	});

	it('falls back to unknown config and string variables without a schema or env', () => {
		type Contract = ReturnType<typeof bare>;
		expectTypeOf<ContractInput<Contract>>().toBeUnknown();
		expectTypeOf<ContractOutput<Contract>>().toBeUnknown();
		expectTypeOf<ContractEnvName<Contract>>().toEqualTypeOf<string>();
		expectTypeOf<ContractEnvOutput<Contract, 'ANY'>>().toEqualTypeOf<string>();
	});

	it('types overrides as a deep partial of the input', () => {
		type Overrides = NonNullable<ContractLoadOptions<ContractInput<ReturnType<typeof typed>>>['overrides']>;
		expectTypeOf<{ port: 1 }>().toExtend<Overrides>();
		expectTypeOf<{ port: '1' }>().not.toExtend<Overrides>();
		expectTypeOf<{ other: 1 }>().not.toExtend<Overrides>();
		expectTypeOf<Record<string, unknown>>().toExtend<
			NonNullable<ContractLoadOptions<ContractInput<ReturnType<typeof bare>>>['overrides']>
		>();
	});
});
