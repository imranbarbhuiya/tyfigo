import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isFile } from '../core/files.ts';
import { isPlainObject } from '../core/placeholders.ts';
import { contentMappers, declaringTsconfig } from '../tsconfig.ts';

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
 * The values of `options.contracts` of tyfigo's `contentMappers` entries, resolved against the directory of the tsconfig that
 * declares them. Other mappers' options mean something else.
 */
const tsconfigContracts = (tsconfig: string): string[] => {
	const declared = contentMappers(tsconfig);
	if (!declared) return [];
	return declared.mappers.flatMap((mapper) => {
		const contracts =
			mapper.package === 'tyfigo' && isPlainObject(mapper.options) ? mapper.options.contracts : undefined;
		if (!isPlainObject(contracts)) return [];
		return Object.values(contracts).flatMap((path) =>
			typeof path === 'string' ? [resolve(dirname(declaringTsconfig(tsconfig)), path)] : [],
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

/**
 * Why a contract module failed to import. A missing module's message names only module specifiers and paths, so it is shown.
 * Any other error comes from the contract's own code, which runs with the environment loaded and may have put a secret in the
 * message, as an env schema that parses `process.env` when the module loads does. Only its class is shown.
 */
const importFailure = (error: unknown, path: string): string => {
	if (error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND') return error.message;
	const kind = [SyntaxError, TypeError, ReferenceError, RangeError].find((type) => error instanceof type)?.name;
	return `it threw ${kind ? `a ${kind}` : 'an error'}. The message is hidden because it may hold a secret; import the file directly, as in node ${path}, to see it`;
};

export const importContract = async (path: string): Promise<LoadedContract> => {
	if (!isFile(path)) throw new UsageError(`Cannot find contract ${path}`);
	let module: { readonly default?: unknown };
	try {
		module = (await import(pathToFileURL(path).href)) as { readonly default?: unknown };
	} catch (error) {
		throw new UsageError(`Cannot import contract ${path}: ${importFailure(error, path)}`);
	}
	const contract = module.default;
	if (!isContract(contract)) throw new UsageError(`${path} has no default export from defineConfig()`);
	const { file, environments, env, schema } = contract;
	return { path, file, environments, env, schema };
};
