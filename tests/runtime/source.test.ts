import { afterEach, expect, it, vi } from 'vitest';

const legacyKey = Symbol.for('tyfigo.sources');
const globals = globalThis as unknown as Record<PropertyKey, unknown>;
const previousLegacyRegistry = globals[legacyKey];

afterEach(() => {
	if (previousLegacyRegistry === undefined) Reflect.deleteProperty(globals, legacyKey);
	else globals[legacyKey] = previousLegacyRegistry;
});

it('does not reuse the unversioned source registry', async () => {
	globals[legacyKey] = Object.freeze({});
	vi.resetModules();
	const { getConfigSource, setConfigSource } = await import('../../src/runtime/source.ts');
	const value = {};
	const source = { file: '/project/app.config.yaml' } as never;

	expect(() => setConfigSource(value, source)).not.toThrow();
	expect(getConfigSource(value)).toBe(source);
});
