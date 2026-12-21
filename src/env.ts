import { join } from 'node:path';
import process from 'node:process';

import { readEnv } from './core/env.ts';
import { formatLocation } from './core/problems.ts';
import { createRedactor } from './core/redact.ts';

import type { EnvVariables } from './core/env.ts';
import type { LoadEnvOptions, ValidateOptions } from './schema.ts';
import type { StandardSchemaV1 } from '@standard-schema/spec';

/**
 * Redacts long values everywhere. Short values are only redacted as whole tokens, and only when the issue path identifies
 * their variable. A nested or root issue can mention any variable, so it uses every short value too.
 */
const issueRedactor = (variables: EnvVariables) => (issues: readonly StandardSchemaV1.Issue[]) => {
	const names = new Set<string>();
	let allShort = issues.length === 0;
	for (const issue of issues) {
		const path = Array.from(issue.path ?? [], (segment) => (typeof segment === 'object' ? segment.key : segment));
		if (
			path.length === 0 ||
			path.some((segment) => typeof segment !== 'string' || !Object.hasOwn(variables, segment))
		) {
			allShort = true;
			continue;
		}
		for (const segment of path) if (typeof segment === 'string') names.add(segment);
	}
	const values = Object.entries(variables).flatMap(([name, value]) =>
		allShort || names.has(name) ? [value] : value && value.length >= 8 ? [value] : [],
	);
	return createRedactor(values);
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
