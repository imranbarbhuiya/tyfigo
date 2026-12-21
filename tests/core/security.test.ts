import { describe, expect, it } from 'vitest';

import { formatExtensions, ini, properties, toml, xml, yaml } from '../../src/core/formats/index.ts';

const sentinel = 'tyfigoSentinelSecret';
const unsafe = ['__proto__', 'constructor', 'prototype'];
const pollution = 'tyfigoPolluted';

const documents: Record<string, (key: string) => string> = {
	'.yaml': (key) => `ok: true\n${key}: { ${pollution}: ${sentinel} }`,
	'.yml': (key) => `ok: true\n${key}: { ${pollution}: ${sentinel} }`,
	'.jsonc': (key) => `{"ok":true,"${key}":{"${pollution}":"${sentinel}"}}`,
	'.json5': (key) => `{ok:true,${key}:{${pollution}:'${sentinel}'}}`,
	'.toml': (key) => `ok = true\n[${key}]\n${pollution} = "${sentinel}"`,
	'.ini': (key) => `ok=true\n[${key}]\n${pollution}=${sentinel}`,
	'.properties': (key) => `ok=true\n${key}.${pollution}=${sentinel}`,
	'.xml': (key) => `<root><ok>true</ok><${key}><${pollution}>${sentinel}</${pollution}></${key}></root>`,
};

describe.each(Object.entries(formatExtensions))('unsafe keys in %s', (extension, format) => {
	it.each(unsafe)('rejects %s without modifying the prototype or discarding siblings', (key) => {
		const result = format.parse(documents[extension]!(key));
		expect(Object.hasOwn(Object.prototype, pollution)).toBe(false);
		expect(result.problems).toMatchObject([{ code: 'unsafe-key' }]);
		expect(JSON.stringify(result.problems)).not.toContain(sentinel);
		expect(result.value).toStrictEqual(format === xml ? { root: { ok: true } } : { ok: true });
	});
});

it('guards decoded, nested, inline and root keys', () => {
	for (const result of [
		properties.parse('\\u005f_proto__.tyfigoPolluted=x'),
		ini.parse('constructor[]=1'),
		toml.parse('ok = [{ __proto__.tyfigoPolluted = 1 }]'),
		xml.parse('<__proto__/>'),
		yaml.parse('items: [{ constructor: true }]'),
	]) {
		expect(result.problems).toMatchObject([{ code: 'unsafe-key' }]);
		expect(Object.hasOwn(Object.prototype, pollution)).toBe(false);
	}
});

it('allows safe inherited names as own keys', () => {
	for (const result of [
		ini.parse('[toString]\nok=true'),
		properties.parse('toString.ok=true'),
		toml.parse('toString.ok=true'),
	]) {
		expect(result.value).toStrictEqual({ toString: { ok: true } });
		expect(Object.hasOwn(Object.prototype.toString, 'ok')).toBe(false);
	}
});

it.each(['loop: &loop [*loop]', 'loop: &loop {child: {parent: *loop}}'])('rejects cyclic aliases in %s', (text) => {
	const result = yaml.parse(`secret: ${sentinel}\n${text}`);
	expect(result.value).toBeUndefined();
	expect(result.problems).toMatchObject([{ code: 'cyclic-value', line: 2 }]);
	expect(JSON.stringify(result.problems)).not.toContain(sentinel);
});

it('bounds YAML alias expansion during the position walk', () => {
	const result = yaml.parse(`a: &a ${sentinel}\nb: [${Array.from({ length: 101 }, () => '*a').join(', ')}]`);
	expect(result.value).toBeUndefined();
	expect(result.problems).toMatchObject([{ code: 'parse-error' }]);
	expect(JSON.stringify(result.problems)).not.toContain(sentinel);
});

it('limits in-memory config by UTF-8 byte length', () => {
	const tooBig = yaml.parse(`#${'é'.repeat(512 * 1_024)}`);
	expect(tooBig.problems).toMatchObject([{ code: 'file-too-large' }]);
	expect(yaml.parse('#'.repeat(1_024 * 1_024)).problems).toEqual([]);
});
