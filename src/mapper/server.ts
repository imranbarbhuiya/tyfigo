import { dirname, resolve } from 'node:path';
import process from 'node:process';

import { configFileRole, generateTypes } from './generate.ts';
import { RpcError, RpcErrorCode } from './rpc.ts';

import type { RpcHandler } from './rpc.ts';

export const diagnosticSource = 'tyfigo';

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

interface ProjectState {
	readonly contracts: ReadonlyMap<string, string>;
}

const optionDiagnostic = (path: readonly (string | number)[], messageText: string, code: number) => ({
	path,
	messageText,
	code,
});

const projectOptions = (
	params: Record<string, unknown>,
): { readonly state: ProjectState; readonly diagnostics: readonly unknown[] } => {
	const configFileName = typeof params.configFileName === 'string' ? params.configFileName : '';
	const root = configFileName === '' ? process.cwd() : dirname(resolve(configFileName));
	const options = params.options;
	if (options === undefined) return { state: { contracts: new Map() }, diagnostics: [] };
	if (!isRecord(options)) {
		return {
			state: { contracts: new Map() },
			diagnostics: [optionDiagnostic([], 'Mapper options must be an object', 1)],
		};
	}
	const configured = options.contracts;
	if (configured === undefined) return { state: { contracts: new Map() }, diagnostics: [] };
	if (!isRecord(configured)) {
		return {
			state: { contracts: new Map() },
			diagnostics: [optionDiagnostic(['contracts'], 'The contracts option must be an object', 2)],
		};
	}
	const contracts = new Map<string, string>();
	const diagnostics: unknown[] = [];
	for (const [config, contract] of Object.entries(configured)) {
		if (typeof contract !== 'string') {
			diagnostics.push(optionDiagnostic(['contracts', config], 'A contract path must be a string', 3));
			continue;
		}
		contracts.set(resolve(root, config), resolve(root, contract));
	}
	return { state: { contracts }, diagnostics };
};

/**
 * A content mapper for TypeScript's `contentMappers`. Project options are keyed by the protocol's project handle because one
 * mapper process can serve several tsconfigs at once.
 */
export const createServer = (): RpcHandler => {
	const projects = new Map<unknown, ProjectState>();
	return (method, params) => {
		switch (method) {
			case 'initialize':
				// The protocol spells the encoding `utf-8`.
				// oxlint-disable-next-line unicorn/text-encoding-identifier-case
				return { positionEncoding: 'utf-8', diagnosticSource };
			case 'openProject': {
				if (!isRecord(params)) throw new RpcError(RpcErrorCode.InvalidParams, 'openProject expects an object');
				const { state, diagnostics } = projectOptions(params);
				projects.set(params.projectHandle, state);
				return diagnostics.length > 0 ? { optionDiagnostics: diagnostics } : {};
			}
			case 'transform':
				if (!isRecord(params) || typeof params.fileName !== 'string' || typeof params.content !== 'string') {
					throw new RpcError(RpcErrorCode.InvalidParams, 'transform expects a fileName and content');
				}
				{
					const file = resolve(params.fileName);
					const role = configFileRole(file);
					const state = projects.get(params.projectHandle);
					const contract = role ? state?.contracts.get(resolve(dirname(file), role.base)) : undefined;
					return generateTypes(file, params.content, contract ? { contract } : undefined);
				}
			case 'closeProject':
				if (isRecord(params)) projects.delete(params.projectHandle);
				return null;
			default:
				throw new RpcError(RpcErrorCode.MethodNotFound, `Unknown method ${method}`);
		}
	};
};
