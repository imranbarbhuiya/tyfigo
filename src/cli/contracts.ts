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
 * The message of a thrown value, which may be an object whose properties or conversion run the contract's code and throw.
 */
export const describeError = (error: unknown): string => {
	try {
		return error instanceof Error ? String(error.message) : String(error);
	} catch {
		return 'The contract threw a value that cannot be printed';
	}
};

/**
 * Why a contract module failed to import, without the error's message: the contract's code runs with the environment loaded,
 * and its message may hold a secret, as an env schema that parses `process.env` when the module loads does. Even reading the
 * error can run the contract's code, so a throw while reading it gives the plainest answer.
 */
const importFailure = (error: unknown, path: string): string => {
	const hint = `The message is hidden because it may hold a secret; import the file directly, as in node ${path}, to see it`;
	try {
		if (error instanceof Error && (error as { code?: unknown }).code === 'ERR_MODULE_NOT_FOUND') {
			return `a module it imports can't be found. ${hint}`;
		}
		const kind = [SyntaxError, TypeError, ReferenceError, RangeError].find((type) => error instanceof type)?.name;
		return `it threw ${kind ? `a ${kind}` : 'an error'}. ${hint}`;
	} catch {
		return `it threw an error. ${hint}`;
	}
};

export const importContract = async (path: string): Promise<LoadedContract> => {
	if (!isFile(path)) throw new UsageError(`Cannot find contract ${path}`);
	let contract: LoadedContract | undefined;
	try {
		const { default: value } = (await import(pathToFileURL(path).href)) as { readonly default?: unknown };
		if (isContract(value)) {
			const { file, environments, env, schema } = value;
			contract = { path, file, environments, env, schema };
		}
	} catch (error) {
		throw new UsageError(`Cannot import contract ${path}: ${importFailure(error, path)}`);
	}
	if (!contract) throw new UsageError(`${path} has no default export from defineConfig()`);
	return contract;
};
