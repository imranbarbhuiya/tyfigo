import { registerHooks } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { configPathPattern, formatProblems, parseConfigPath, processEnv } from './core/index.ts';
import { load } from './runtime/index.ts';

// The runtime next to this module, so it resolves from config files outside the dependency tree: `.ts` in this repo, `.mjs` once built.
const runtime = new URL(`runtime/index${extname(import.meta.url)}`, import.meta.url).href;

registerHooks({
	resolve(specifier, context, nextResolve) {
		// A mounted base may be the only copy. Keep its packaged URL for format and dotenv discovery.
		if (
			configPathPattern.test(specifier) &&
			/^(?:file:|\.{0,2}\/)/u.test(specifier) &&
			processEnv().TYFIGO_CONFIG_DIR
		) {
			const url = new URL(specifier, context.parentURL);
			if (url.protocol === 'file:' && parseConfigPath(fileURLToPath(url))) {
				return { url: url.href, shortCircuit: true };
			}
		}
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (!url.startsWith('file:')) return nextLoad(url, context);
		const file = fileURLToPath(url);
		if (!parseConfigPath(file)) return nextLoad(url, context);

		const result = load(file, { target: 'server', runtime });
		if (result.problems.length > 0) throw new Error(`Invalid config ${file}\n${formatProblems(result.problems)}`);
		return { format: 'module', source: result.code, shortCircuit: true };
	},
});
