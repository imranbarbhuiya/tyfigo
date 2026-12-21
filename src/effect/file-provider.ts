import { ConfigProvider, Effect } from 'effect';

import { ConfigError } from './load.ts';
import { configProvider } from './provider.ts';

import { formatLocation } from '../core/problems.ts';
import { resolveConfig } from '../core/resolve.ts';

import type { ResolveOptions } from '../core/resolve.ts';
import type { ConfigProviderLayerOptions } from './provider.ts';
import type { Layer } from 'effect';

/**
 * Resolves a config file with its layers, `.env` files and placeholders, like a config import does, and returns a
 * `ConfigProvider` over the merged value.
 */
export const configProviderFromFile = Effect.fn('configProviderFromFile')(function* (
	file: string,
	options: ResolveOptions = {},
): Effect.fn.Return<ConfigProvider.ConfigProvider, ConfigError> {
	const result = resolveConfig(file, options);
	if (result.problems.length > 0) {
		return yield* new ConfigError({
			subject: `config ${result.file}`,
			issues: result.problems.map((problem) => ({
				path: [],
				message: `${problem.message} (${problem.code})`,
				location: formatLocation(problem),
			})),
		});
	}
	return configProvider(result.value);
});

/**
 * Installs {@link configProviderFromFile} on top of the current `ConfigProvider`.
 */
export const layerConfigProviderFromFile = (
	file: string,
	options: ResolveOptions & ConfigProviderLayerOptions = {},
): Layer.Layer<never, ConfigError> =>
	ConfigProvider.layerAdd(configProviderFromFile(file, options), { asPrimary: options.asPrimary ?? true });
