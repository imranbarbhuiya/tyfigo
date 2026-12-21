import { join } from 'node:path';
import process from 'node:process';

import { readEnv } from './core/env.ts';
import { formatLocation } from './core/problems.ts';
import { createRedactor } from './core/redact.ts';

import type { EnvVariables } from './core/env.ts';
import type { LoadEnvOptions, ValidateOptions } from './schema.ts';
import type { StandardSchemaV1 } from '@standard-schema/spec';

/**
 * Redacts the values of the variables the issues are about, named by the first key of each issue's path. An issue without a
 * path, or a thrown error, could be about any variable, so it redacts them all.
 */
const issueRedactor = (variables: EnvVariables) => (issues: readonly StandardSchemaV1.Issue[]) => {
	const names = issues.map(({ path: [first] = [] }) => (typeof first === 'object' ? first.key : first));
	if (names.length === 0 || names.includes(undefined)) return createRedactor(Object.values(variables));
	return createRedactor(
		names.map((name) => (Object.hasOwn(variables, String(name)) ? variables[String(name)] : undefined)),
	);
};

export const envInput = (options: LoadEnvOptions) => {
	const result = readEnv(join(options.cwd ?? process.cwd(), '.env'), options);
	const validation: ValidateOptions = {
		subject: 'environment variables',
		redactIssues: issueRedactor(result.variables),
		issues: result.problems.map((problem) => ({
			path: [],
			message: problem.message,
			location: formatLocation(problem),
		})),
	};
	return { value: result.variables, validation };
};
