import { basename, dirname, join, resolve } from 'node:path';

import { validEnvironment } from './env.ts';
import { findFile, isFile, layerDirectories, listDirectory } from './files.ts';
import { parseConfigPath } from './formats/index.ts';

import type { EnvVariables } from './env.ts';

export type LayerKind = 'base' | 'environment' | 'local' | 'environment-local' | 'mounted' | 'mounted-environment';

export interface LayerFile {
	readonly file: string;
	readonly kind: LayerKind;
}

export const allowLocal = (env: EnvVariables, environment?: string, local?: boolean) =>
	local ?? (!env.CI && (environment === undefined || environment === 'development'));

/**
 * The name 'local' belongs to the local layer, even when APP_ENV is set to 'local'.
 */
export const environmentFileName = (baseFile: string, environment?: string): string | undefined => {
	const name = parseConfigPath(baseFile);
	if (!name || !environment || !validEnvironment(environment) || environment.toLowerCase() === 'local') {
		return undefined;
	}
	return `${name.stem}.${environment}${name.suffix}`;
};

export const mountedFiles = (file: string, dir: string, environment?: string): LayerFile[] => {
	const files: LayerFile[] = [{ file: resolve(dir, basename(file)), kind: 'mounted' }];
	const specific = environmentFileName(file, environment);
	if (specific) files.push({ file: resolve(dir, specific), kind: 'mounted-environment' });
	return files;
};

/**
 * Existing packaged files in precedence order. The caller decides whether to search for local layers.
 */
export const discoverLayers = (baseFile: string, environment?: string, local = false): LayerFile[] => {
	const file = resolve(baseFile);
	const name = parseConfigPath(file);
	if (!name || (environment !== undefined && !validEnvironment(environment))) return [];
	const layers: LayerFile[] = [];
	if (isFile(file)) layers.push({ file, kind: 'base' });
	const specific = environmentFileName(file, environment);
	if (specific) {
		const path = join(dirname(file), specific);
		if (isFile(path)) layers.push({ file: path, kind: 'environment' });
	}
	if (local) {
		const directories = layerDirectories(file);
		const general = findFile(directories, `${name.stem}.local${name.suffix}`);
		if (general) layers.push({ file: general, kind: 'local' });
		if (environment) {
			const path = findFile(directories, `${name.stem}.${environment}.local${name.suffix}`);
			if (path) layers.push({ file: path, kind: 'environment-local' });
		}
	}
	return layers;
};

/**
 * Only packaged environment layers can be included in server bundles.
 */
export const discoverEnvironments = (baseFile: string): string[] => {
	const name = parseConfigPath(baseFile);
	if (!name) return [];
	const environments: string[] = [];
	for (const entry of listDirectory(dirname(baseFile))) {
		if (!entry.startsWith(`${name.stem}.`) || !entry.endsWith(name.suffix)) continue;
		const environment = entry.slice(name.stem.length + 1, -name.suffix.length);
		if (validEnvironment(environment) && environment.toLowerCase() !== 'local') environments.push(environment);
	}
	return environments.toSorted((a, b) => a.localeCompare(b));
};
