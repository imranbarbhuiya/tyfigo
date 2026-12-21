import { parseTOML } from 'toml-eslint-parser';

import { defineFormat, isStackOverflowMessage, ParseContext, parserMessage } from './format.ts';

import { pathKey } from '../positions.ts';

import type { Path } from '../positions.ts';
import type { Format, ParseResult } from './format.ts';
import type { AST } from 'toml-eslint-parser';

type Range = readonly [number, number];

const keyName = (part: AST.TOMLBare | AST.TOMLQuoted) => (part.type === 'TOMLBare' ? part.name : part.value);

// Resolved table paths include numeric segments for arrays of tables.
const childTable = (parent: Record<string, unknown>, key: string | number, array = false) => {
	if (!Object.hasOwn(parent, key)) parent[key] = array ? [] : {};
	return parent[key] as Record<string, unknown>;
};

class TomlWalker {
	readonly context: ParseContext;
	readonly root: Record<string, unknown> = {};
	readonly #arrayStarts = new Map<string, { key: Range; start: number }>();

	constructor(context: ParseContext) {
		this.context = context;
	}

	table(table: AST.TOMLTable) {
		if (this.context.tooDeep(table.resolvedKey.length, table.key.range)) return;
		const parts = table.key.keys;
		let target = this.root;
		const path: (string | number)[] = [];
		let part = 0;
		for (const [index, segment] of table.resolvedKey.entries()) {
			path.push(segment);
			const isLast = index === table.resolvedKey.length - 1;
			if (typeof segment === 'number') {
				target = childTable(target, segment);
				this.context.add([...path], table.key.range, table.range, isLast);
				continue;
			}

			const keyRange = parts[part++]?.range ?? table.key.range;
			const nextIsIndex = typeof table.resolvedKey[index + 1] === 'number';
			if (!this.context.safeKey(segment, keyRange)) return;
			target = childTable(target, segment, nextIsIndex);
			if (nextIsIndex && table.kind === 'array' && index === table.resolvedKey.length - 2) {
				const id = pathKey(path);
				const first = this.#arrayStarts.get(id) ?? { key: keyRange, start: table.range[0] };
				this.#arrayStarts.set(id, first);
				this.context.add([...path], first.key, [first.start, table.range[1]]);
			} else this.context.add([...path], keyRange, isLast ? table.range : [keyRange[0], table.range[1]], isLast);
		}

		for (const keyValue of table.body) this.keyValue(keyValue, table.resolvedKey, target);
	}

	keyValue(keyValue: AST.TOMLKeyValue, base: Path, target = this.root) {
		if (this.context.tooDeep(base.length + keyValue.key.keys.length, keyValue.key.range)) return;
		const path = [...base];
		for (const [index, part] of keyValue.key.keys.entries()) {
			const name = keyName(part);
			if (!this.context.safeKey(name, part.range)) return;
			path.push(name);
			const isLast = index === keyValue.key.keys.length - 1;
			this.context.add(
				[...path],
				part.range,
				isLast ? keyValue.value.range : [part.range[0], keyValue.range[1]],
				isLast,
			);
			if (isLast) target[name] = this.value(keyValue.value, path);
			else target = childTable(target, name);
		}
	}

	value(node: AST.TOMLContentNode, path: Path): unknown {
		if (node.type === 'TOMLInlineTable') {
			const result = {};
			for (const keyValue of node.body) this.keyValue(keyValue, path, result);
			return result;
		}
		if (node.type === 'TOMLArray') {
			if (this.context.tooDeep(path.length + 1, node.range)) return undefined;
			return node.elements.map((item, index) => {
				const childPath = [...path, index];
				this.context.add(childPath, item.range, item.range);
				return this.value(item, childPath);
			});
		}
		return 'datetime' in node ? node.datetime : node.value;
	}
}

const parse = (text: string, file = ''): ParseResult => {
	const context = new ParseContext(text, file);
	let program: AST.TOMLProgram;
	try {
		program = parseTOML(text);
	} catch (error) {
		const { index = 0, message } = error as Error & { index?: number };
		if (isStackOverflowMessage(message)) {
			context.reportTooDeep([index, index + 1]);
			return context.result(undefined);
		}
		context.problem(
			[index, index + 1],
			message.startsWith('Defining a key multiple times') ? 'duplicate-key' : 'parse-error',
			parserMessage(message, 'Invalid TOML', text, index),
		);
		return context.result(undefined);
	}

	const top = program.body[0];
	context.add([], top.range, top.range);
	const walker = new TomlWalker(context);
	for (const item of top.body) {
		if (item.type === 'TOMLTable') walker.table(item);
		else walker.keyValue(item, []);
	}

	return context.result(walker.root);
};

const parseScalar = (text: string): unknown => {
	if (/[\n\r]/u.test(text)) return text;
	try {
		const item = parseTOML(`value = ${text}`).body[0].body[0];
		if (item?.type !== 'TOMLKeyValue' || item.value.type !== 'TOMLValue') return text;
		const { kind, value } = item.value;
		return kind === 'integer' || kind === 'float' || kind === 'boolean' ? value : text;
	} catch {
		return text;
	}
};

export const toml: Format = defineFormat({ name: 'toml', parse, parseScalar });
