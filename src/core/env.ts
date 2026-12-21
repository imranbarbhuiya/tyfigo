import { resolve } from 'node:path';
import process from 'node:process';
import { parseEnv } from 'node:util';

import { envDirectories, findFile, readText } from './files.ts';
import { fileProblem } from './problems.ts';

import type { Problem } from './problems.ts';

export type EnvVariables = Readonly<Record<string, string | undefined>>;

export interface EnvOptions {
	/**
	 * Replaces the process environment, taking priority over all files.
	 */
	readonly env?: EnvVariables | undefined;
	/**
	 * Overrides APP_ENV and NODE_ENV.
	 */
	readonly environment?: string | undefined;
	/**
	 * Set to false to skip dotenv discovery.
	 */
	readonly envFiles?: boolean | undefined;
}

export interface EnvResult {
	readonly variables: EnvVariables;
	readonly files: readonly string[];
	readonly problems: readonly Problem[];
}

export const processEnv = (): EnvVariables => ({ ...process.env });

export const selectEnvironment = (env: EnvVariables, explicit?: string): string | undefined =>
	explicit ?? (env.APP_ENV || env.NODE_ENV || undefined);

/**
 * Whether an environment name can name files: letters, digits, hyphens and underscores, starting with a letter or digit, and
 * not `local`, which names the local layers (`app.local.config.yaml`, `.env.local`).
 */
export const validEnvironment = (environment: string): boolean =>
	/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(environment) && environment.toLowerCase() !== 'local';

export const invalidEnvironment = (file: string) =>
	fileProblem(
		file,
		'invalid-environment',
		"Invalid environment name. Use letters, digits, hyphens and underscores, starting with a letter or digit. 'local' names the local layers, so it can't be an environment.",
	);

export const envFileNames = (environment?: string): readonly string[] => {
	if (environment === undefined) return ['.env', '.env.local'];
	if (!validEnvironment(environment)) return [];
	return [
		...new Set([
			'.env',
			`.env.${environment}`,
			...(environment === 'test' ? [] : ['.env.local']),
			`.env.${environment}.local`,
		]),
	];
};

/**
 * Looks beside the base file first, then at the nearest project root. Never writes process.env.
 */
export const readEnv = (baseFile: string, options: EnvOptions = {}): EnvResult => {
	const env = options.env ?? processEnv();
	const environment = selectEnvironment(env, options.environment);
	const variables: Record<string, string | undefined> = Object.create(null);
	const files: string[] = [];
	const problems: Problem[] = [];
	if (environment !== undefined && !validEnvironment(environment)) {
		problems.push(invalidEnvironment(baseFile));
	} else if (options.envFiles !== false) {
		const directories = envDirectories(resolve(baseFile));
		for (const name of envFileNames(environment)) {
			const file = findFile(directories, name);
			if (!file) continue;
			const result = readText(file);
			problems.push(...result.problems);
			if (result.value === undefined) continue;
			try {
				Object.assign(variables, parseEnv(result.value));
				files.push(file);
			} catch {
				problems.push(fileProblem(file, 'read-error', 'Cannot parse environment file'));
			}
		}
	}
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined) variables[key] = value;
	}
	return { variables: { ...variables }, files, problems };
};
