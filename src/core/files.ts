import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { maxFileBytes, tooLarge } from './formats/format.ts';
import { fileProblem } from './problems.ts';

import type { Problem } from './problems.ts';

/**
 * The name of a directory whose files of a format extension are config files, `.config/app.yaml` for example.
 */
export const configDirectory = '.config';

/**
 * Whether `path` is directly inside a `.config` directory.
 */
export const isInConfigDirectory = (path: string): boolean => basename(dirname(path)) === configDirectory;

const stat = (path: string) => {
	try {
		return statSync(path, { throwIfNoEntry: false });
	} catch {
		return undefined;
	}
};

export const isFile = (path: string): boolean => stat(path)?.isFile() ?? false;
export const isDirectory = (path: string): boolean => stat(path)?.isDirectory() ?? false;

export const readText = (file: string): { value: string | undefined; problems: readonly Problem[] } => {
	try {
		if (statSync(file).size > maxFileBytes) return { value: undefined, problems: [tooLarge(file)] };
		const data = readFileSync(file);
		if (data.length > maxFileBytes) return { value: undefined, problems: [tooLarge(file)] };
		return { value: data.toString('utf8'), problems: [] };
	} catch {
		return { value: undefined, problems: [fileProblem(file, 'read-error', 'Cannot read file')] };
	}
};

export const listDirectory = (directory: string): readonly string[] => {
	try {
		return readdirSync(directory);
	} catch {
		return [];
	}
};

/**
 * The nearest directory at or above `directory` that has a `package.json`.
 */
export const findProjectRoot = (directory: string) => {
	for (let current = directory; ; current = dirname(current)) {
		if (isFile(join(current, 'package.json'))) return current;
		if (dirname(current) === current) return undefined;
	}
};

/**
 * The first existing `name` in `directories`.
 */
export const findFile = (directories: readonly string[], name: string) => {
	for (const directory of directories) {
		const path = join(directory, name);
		if (isFile(path)) return path;
	}
	return undefined;
};

const withRoot = (directory: string, inRoot: (root: string) => string = (root) => root) => {
	const root = findProjectRoot(directory);
	if (root === undefined) return [directory];
	const second = inRoot(root);
	return second === directory ? [directory] : [directory, second];
};

/**
 * Where the local layers of a base file are searched: its directory, then the project root (the nearest directory with a
 * `package.json`). For a file in a `.config` directory, the project root's `.config` directory.
 */
export const layerDirectories = (baseFile: string) => {
	const directory = dirname(baseFile);
	return isInConfigDirectory(baseFile)
		? withRoot(directory, (root) => join(root, configDirectory))
		: withRoot(directory);
};

/**
 * Where the `.env` files of a base file are searched: its directory, or the directory containing its `.config` directory, then
 * the project root.
 */
export const envDirectories = (baseFile: string) => {
	const directory = dirname(baseFile);
	return withRoot(isInConfigDirectory(baseFile) ? dirname(directory) : directory);
};
