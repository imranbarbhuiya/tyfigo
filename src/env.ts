import { join } from 'node:path';
import process from 'node:process';

import { readEnv } from './core/env.ts';
import { formatLocation } from './core/problems.ts';
import { createRedactor } from './core/redact.ts';

import type { LoadEnvOptions, ValidateOptions } from './schema.ts';

export const envInput = (options: LoadEnvOptions) => {
	const result = readEnv(join(options.cwd ?? process.cwd(), '.env'), options);
	const validation: ValidateOptions = {
		subject: 'environment variables',
		redact: createRedactor(Object.values(result.variables)),
		issues: result.problems.map((problem) => ({
			path: [],
			message: problem.message,
			location: formatLocation(problem),
		})),
	};
	return { value: result.variables, validation };
};
