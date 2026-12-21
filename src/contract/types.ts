import type { EnvVariables } from '../core/env.ts';
import type { ConfigSchema, SchemaInput, SchemaOutput } from '../schema.ts';

/**
 * One schema per environment variable. Each decodes the variable's string.
 */
export type EnvSchemas = Readonly<Record<string, ConfigSchema>>;

type Primitive = string | number | bigint | boolean | symbol | null | undefined;

/**
 * What a loaded config is: frozen all the way down.
 */
export type DeepReadonly<T> = unknown extends T
	? T
	: T extends Primitive | Date | RegExp | ((...args: never[]) => unknown)
		? T
		: { readonly [K in keyof T]: DeepReadonly<T[K]> };

/**
 * Objects may leave out any key at any depth. Arrays and scalars replace the whole value.
 */
export type DeepPartial<T> = unknown extends T
	? Readonly<Record<string, unknown>>
	: T extends Primitive | readonly unknown[] | Date | RegExp
		? T
		: { readonly [K in keyof T]?: DeepPartial<T[K]> };

type InputOf<Schema> = Schema extends ConfigSchema ? SchemaInput<Schema> : unknown;

type OutputOf<Schema> = Schema extends ConfigSchema ? SchemaOutput<Schema> : unknown;

type EnvOutputs<Env> = Env extends EnvSchemas
	? { readonly [K in keyof Env & string]: SchemaOutput<Env[K]> }
	: Readonly<Record<string, string>>;

type EnvInputs<Env> = Env extends EnvSchemas
	? { readonly [K in keyof Env & string]: SchemaInput<Env[K]> }
	: Readonly<Record<string, string>>;

export interface ContractDefinition<
	Schema extends ConfigSchema | undefined = undefined,
	Env extends EnvSchemas | undefined = undefined,
> {
	/**
	 * The packaged base config file, as a URL (`new URL('./app.config.yaml', import.meta.url)`) or an absolute path.
	 */
	readonly file: URL | string;
	/**
	 * Every environment the config supports. When set, any other environment is an `unknown-environment` problem.
	 */
	readonly environments?: readonly string[] | undefined;
	/**
	 * The environment variables the config may use. When set, a placeholder naming any other variable is an `unknown-variable`
	 * problem, and a whole-value placeholder such as `${PORT}` or `${PORT:-3000}` is decoded by its variable's schema.
	 */
	readonly env?: Env;
	/**
	 * Validates the merged config. With a schema, layers may add keys and change types, and the schema decides.
	 */
	readonly schema?: Schema;
}

export interface ContractLoadOptions<Input = unknown> {
	/**
	 * Wins over `APP_ENV` and `NODE_ENV`.
	 */
	readonly environment?: string | undefined;
	/**
	 * Replaces `process.env`, which is never read or written when this is given.
	 */
	readonly env?: EnvVariables | undefined;
	/**
	 * Set to false to skip `.env` discovery.
	 */
	readonly envFiles?: boolean | undefined;
	/**
	 * Force local layers on or off. By default they apply only in development (or with no environment) outside CI.
	 */
	readonly local?: boolean | undefined;
	/**
	 * The mounted config directory. Defaults to `TYFIGO_CONFIG_DIR`.
	 */
	readonly dir?: string | undefined;
	/**
	 * Applied after every layer and before placeholders resolve.
	 */
	readonly overrides?: DeepPartial<Input> | undefined;
}

/**
 * What `defineConfig` returns. The default export of a contract file.
 */
export interface TyfigoContract<
	Schema extends ConfigSchema | undefined = undefined,
	Env extends EnvSchemas | undefined = undefined,
> {
	/**
	 * The packaged base config file, as an absolute path.
	 */
	readonly file: string;
	readonly environments: readonly string[] | undefined;
	readonly env: Env | undefined;
	readonly schema: Schema | undefined;
	/**
	 * Resolves and validates the config. Allows asynchronous schemas.
	 *
	 * @throws {@link ConfigModuleError} for problems in the files or the environment, then {@link ConfigValidationError} for
	 *   schema issues.
	 */
	readonly load: (options?: ContractLoadOptions<InputOf<Schema>>) => Promise<DeepReadonly<OutputOf<Schema>>>;
	/**
	 * {@link TyfigoContract.load}, synchronously.
	 *
	 * @throws TypeError when a schema validates asynchronously.
	 */
	readonly loadSync: (options?: ContractLoadOptions<InputOf<Schema>>) => DeepReadonly<OutputOf<Schema>>;
	/**
	 * Type-only. Never set at runtime.
	 */
	readonly '~types'?: {
		readonly input: InputOf<Schema>;
		readonly output: OutputOf<Schema>;
		readonly env: EnvOutputs<Env>;
		readonly envInput: EnvInputs<Env>;
	};
}

interface AnyContract {
	readonly '~types'?: {
		readonly input: unknown;
		readonly output: unknown;
		readonly env: object;
		readonly envInput: object;
	};
}

type ContractTypes<C extends AnyContract> = NonNullable<C['~types']>;

/**
 * The schema input, or `unknown` without a schema.
 */
export type ContractInput<C extends AnyContract> = ContractTypes<C>['input'];

/**
 * What `load` returns: the schema output, frozen. Without a schema it is `unknown`, because only the config files know the
 * shape: import the base file with the content mapper for its type, or add a schema.
 */
export type ContractOutput<C extends AnyContract> = DeepReadonly<ContractTypes<C>['output']>;

/**
 * The declared environment variable names, or `string` without `env`.
 */
export type ContractEnvName<C extends AnyContract> = keyof ContractTypes<C>['env'] & string;

/**
 * What a whole-value placeholder of `K` decodes to, or `string` without `env`.
 */
export type ContractEnvOutput<C extends AnyContract, K extends ContractEnvName<C>> = ContractTypes<C>['env'][K];

/**
 * What a whole-value placeholder's default is checked against, or `string` without `env`.
 */
export type ContractEnvInput<C extends AnyContract, K extends ContractEnvName<C>> = ContractTypes<C>['envInput'][K];
