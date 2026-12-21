import { describe, expect, it } from 'vitest';

import { formatExtensions, ini, json5, properties, toml, xml, yaml } from '../../src/core/formats/index.ts';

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

/**
 * A document of each format whose deepest value has a path of `depth` keys, with a key or index at every level.
 */
const nested: Record<string, (depth: number) => string> = {
	'.yaml': (depth) => `${'['.repeat(depth)}1${']'.repeat(depth)}`,
	'.yml': (depth) => Array.from({ length: depth }, (_, level) => `${' '.repeat(level)}a:`).join('\n') + ' 1\n',
	'.jsonc': (depth) => `${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}`,
	'.json5': (depth) => `${'['.repeat(depth)}1${']'.repeat(depth)}`,
	'.toml': (depth) => `${Array.from({ length: depth }, () => 'a').join('.')} = 1\n`,
	'.ini': (depth) => `[${Array.from({ length: depth - 1 }, () => 'a').join('.')}]\nkey = 1\n`,
	'.properties': (depth) => `${Array.from({ length: depth }, () => 'a').join('.')} = 1\n`,
	'.xml': (depth) => `${'<a>'.repeat(depth)}1${'</a>'.repeat(depth)}`,
};

describe.each(Object.entries(formatExtensions))('nesting in %s', (extension, format) => {
	it('reads 64 levels', () => {
		const result = format.parse(nested[extension]!(64));
		expect(result.problems).toEqual([]);
		expect(result.value).toBeDefined();
	});

	// Block YAML indents every level, so 1 MiB holds about 1,400 levels.
	const depths = extension === '.yml' ? [65, 1_400] : [65, 3_000, 100_000];
	it.each(depths)('reports %i levels as too-deep without throwing', (depth) => {
		const started = performance.now();
		const result = format.parse(nested[extension]!(depth));
		// Well under a second alone; the bound leaves room for a busy machine and still catches quadratic work.
		expect(performance.now() - started).toBeLessThan(10_000);
		expect(result.value).toBeUndefined();
		expect(result.problems).toMatchObject([{ code: 'too-deep', message: 'Nesting is deeper than 64 levels' }]);
	});
});

it('reports deeply nested TOML arrays and tables', () => {
	for (const text of [
		`a = ${'['.repeat(100)}1${']'.repeat(100)}`,
		`[${Array.from({ length: 65 }, () => 'a').join('.')}]`,
	]) {
		expect(toml.parse(text).problems).toMatchObject([{ code: 'too-deep' }]);
	}
});

describe('parse errors', () => {
	it.each([
		[json5, `{ password: ${sentinel} }`, 'Unexpected identifier'],
		[xml, `<root><password>x<${sentinel}</password></root>`, 'Unclosed start tag for an element'],
		[xml, `<root>&${sentinel};</root>`, "Named entity isn't defined"],
		[xml, `<root><${sentinel}>x</root>`, 'Missing end tag for an element'],
		[yaml, `password: "${sentinel}`, 'Missing closing'],
		[yaml, `> ${sentinel}`, 'Not a YAML token'],
		[yaml, `password: !${sentinel}! x`, 'Invalid YAML'],
		[yaml, `%YAML ${sentinel}\n---\na: 1`, 'Invalid YAML'],
		[toml, `a = 1${sentinel}`, 'Must be a newline'],
		[json5, `{ password: /${sentinel}(/ }`, 'Invalid regular expression'],
		[toml, `password = ${sentinel}`, 'Unexpected character'],
	])('keeps file text out of message %#', (format, text, message) => {
		const { problems } = format.parse(text, 'app.config');
		expect(problems[0]).toMatchObject({ code: 'parse-error', message });
		expect(JSON.stringify(problems)).not.toContain(sentinel);
	});
});
