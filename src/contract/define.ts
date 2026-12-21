import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluate, runAsync, runSync } from './evaluate.ts';

import { toStandardSchema } from '../effect/standard.ts';
import { ConfigModuleError, deepFreeze, sourceOf } from '../runtime/resolve.ts';
import { configSource } from '../runtime/source.ts';
import { validationOutput } from '../schema.ts';

import type { ConfigSchema } from '../schema.ts';
import type { ContractData, Steps } from './evaluate.ts';
import type { ContractDefinition, ContractLoadOptions, EnvSchemas, TyfigoContract } from './types.ts';

function* load(contract: ContractData, options: ContractLoadOptions = {}): Steps<unknown> {
	const evaluation = yield* evaluate(contract, options);
	if (evaluation.problems.length > 0 || !evaluation.resolved) {
		throw new ConfigModuleError(contract.file, evaluation.problems);
	}
	const source = sourceOf(evaluation.resolved);
	let output = evaluation.value;
	if (contract.schema) {
		const validation = { subject: `config ${contract.file}`, source, redact: source.redact };
		output = validationOutput(
			yield { schema: toStandardSchema(contract.schema), value: output, options: validation },
			validation,
		);
	}
	if (typeof output === 'object' && output !== null && !Object.isFrozen(output)) {
		Object.defineProperty(output, configSource, { value: source });
	}
	return deepFreeze(output);
}

const filePath = (file: URL | string): string => {
	const path = file instanceof URL ? fileURLToPath(file) : file;
	if (!isAbsolute(path)) {
		throw new TypeError(
			`The contract file must be a URL or an absolute path. Use new URL('./${path}', import.meta.url).`,
		);
	}
	return path;
};

/**
 * Declares a config: its packaged base file, environments, environment variables and schema. Export the result as the default
 * export of a contract file such as `config/app.ts`, which `tyfigo check` reads.
 */
export const defineConfig = <
	Schema extends ConfigSchema | undefined = undefined,
	Env extends EnvSchemas | undefined = undefined,
>(
	definition: ContractDefinition<Schema, Env>,
): TyfigoContract<Schema, Env> => {
	const contract: ContractData = {
		file: filePath(definition.file),
		environments: definition.environments,
		env: definition.env,
		schema: definition.schema,
	};
	// The schema's output type cannot be checked at runtime, so this is where it is asserted.
	return Object.freeze({
		...contract,
		load: async (options?: ContractLoadOptions) => runAsync(load(contract, options)),
		loadSync: (options?: ContractLoadOptions) => runSync(load(contract, options)),
	}) as TyfigoContract<Schema, Env>;
};
