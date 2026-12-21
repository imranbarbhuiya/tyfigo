import { toStandardSchema } from '../effect/standard.ts';
import { validateStandard } from '../schema.ts';

import type { ConfigSchema } from '../schema.ts';
import type { LoadedContract } from './contracts.ts';

const acceptsUndefined = async (name: string, schema: ConfigSchema): Promise<boolean> => {
	try {
		const result = await validateStandard(toStandardSchema(schema), undefined, {
			subject: `environment variable ${name}`,
		});
		return !result.issues;
	} catch {
		return false;
	}
};

/**
 * `NAME=` lines for every declared variable, in declaration order, with `# optional` above those whose schema accepts
 * `undefined` in every contract that declares them.
 */
export const envExample = async (contracts: readonly LoadedContract[]): Promise<string> => {
	const optional = new Map<string, boolean>();
	for (const contract of contracts) {
		for (const [name, schema] of Object.entries(contract.env ?? {})) {
			const accepts = await acceptsUndefined(name, schema);
			optional.set(name, (optional.get(name) ?? true) && accepts);
		}
	}
	return [...optional].map(([name, isOptional]) => `${isOptional ? '# optional\n' : ''}${name}=\n`).join('');
};
