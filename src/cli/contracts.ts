import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parse } from 'jsonc-parser';

import { isFile, readText } from '../core/files.ts';
import { isPlainObject } from '../core/placeholders.ts';

import type { ContractData } from '../contract/evaluate.ts';

export class UsageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'UsageError';
	}
}

export interface LoadedContract extends ContractData {
	/**
	 * The contract module, as an absolute path.
	 */
	readonly path: string;
}

/**
 * The values of `contentMappers[].options.contracts`, resolved against the tsconfig's directory.
 */
const tsconfigContracts = (tsconfig: string): string[] => {
	if (!isFile(tsconfig)) return [];
	const text = readText(tsconfig).value;
	const config: unknown = text === undefined ? undefined : parse(text, [], { allowTrailingComma: true });
	if (!isPlainObject(config) || !Array.isArray(config.contentMappers)) return [];
	return config.contentMappers.flatMap((mapper: unknown) => {
		const contracts = isPlainObject(mapper) && isPlainObject(mapper.options) ? mapper.options.contracts : undefined;
		if (!isPlainObject(contracts)) return [];
		return Object.values(contracts).flatMap((path) =>
			typeof path === 'string' ? [resolve(dirname(tsconfig), path)] : [],
		);
	});
};

export const findContracts = (paths: readonly string[], cwd: string): string[] => {
	const found =
		paths.length > 0 ? paths.map((path) => resolve(cwd, path)) : tsconfigContracts(join(cwd, 'tsconfig.json'));
	if (found.length === 0) {
		throw new UsageError(
			'No contracts given. Pass contract paths, or list them in tsconfig.json under contentMappers[].options.contracts.',
		);
	}
	return [...new Set(found)];
};

const isContract = (value: unknown): value is ContractData =>
	isPlainObject(value) &&
	typeof value.file === 'string' &&
	(value.environments === undefined || Array.isArray(value.environments)) &&
	(value.env === undefined || isPlainObject(value.env)) &&
	(value.schema === undefined ||
		(typeof value.schema === 'object' && value.schema !== null) ||
		typeof value.schema === 'function');

export const importContract = async (path: string): Promise<LoadedContract> => {
	if (!isFile(path)) throw new UsageError(`Cannot find contract ${path}`);
	let module: { readonly default?: unknown };
	try {
		module = (await import(pathToFileURL(path).href)) as { readonly default?: unknown };
	} catch (error) {
		throw new UsageError(
			`Cannot import contract ${path}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const contract = module.default;
	if (!isContract(contract)) throw new UsageError(`${path} has no default export from defineConfig()`);
	const { file, environments, env, schema } = contract;
	return { path, file, environments, env, schema };
};
