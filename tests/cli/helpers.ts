import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { processEnv } from '../../src/core/env.ts';

const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

/**
 * Import specifiers a contract written to a temporary directory can resolve.
 */
export const imports = {
	tyfigo: new URL('../../src/index.ts', import.meta.url).href,
	zod: import.meta.resolve('zod'),
	valibot: import.meta.resolve('valibot'),
	arktype: import.meta.resolve('arktype'),
};

export interface CliResult {
	readonly status: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

/**
 * Runs the real CLI in a child process with only `PATH` and `env` set.
 */
export const tyfigo = (
	args: readonly string[],
	cwd: string,
	env: Record<string, string> = {},
	timeout = 30_000,
): CliResult => {
	// Next.js types NODE_ENV as always set, but the CLI must also run without it.
	const childEnv: Record<string, string | undefined> = { PATH: processEnv().PATH, ...env };
	const result = spawnSync(process.execPath, [cli, ...args], {
		cwd,
		env: childEnv as NodeJS.ProcessEnv,
		encoding: 'utf8',
		timeout,
	});
	if (result.error) throw result.error;
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};
