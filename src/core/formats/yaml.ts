import { isAlias, isMap, isNode, isScalar, isSeq, parseDocument } from 'yaml';

import { defineFormat, isStackOverflowMessage, ParseContext, parserMessage } from './format.ts';

import type { Path } from '../positions.ts';
import type { Format, ParseResult } from './format.ts';
import type { Node } from 'yaml';

type Range = readonly [number, number];

const nodeRange = (text: string, node: Node | null | undefined, fallback: number): Range => {
	if (!node?.range) return [fallback, fallback];
	const [start] = node.range;
	let end = node.range[1];
	while (end > start && /\s/u.test(text[end - 1] ?? '')) end--;
	return [start, end];
};

const parse = (text: string, file = ''): ParseResult => {
	const context = new ParseContext(text, file);
	const document = parseDocument(text, { prettyErrors: false });
	for (const error of document.errors) {
		if (isStackOverflowMessage(error.message)) {
			context.reportTooDeep(error.pos);
			continue;
		}
		context.problem(
			error.pos,
			error.code === 'DUPLICATE_KEY' ? 'duplicate-key' : 'parse-error',
			parserMessage(error.message, 'Invalid YAML', text, error.pos[0]),
		);
	}
	if (document.contents === null) {
		context.add([], [0, 0], [0, 0]);
		return context.result({});
	}

	const root = nodeRange(text, document.contents, 0);
	context.add([], root, root);
	const active = new Set<Node>();
	let aliases = 0;
	const dereference = (node: unknown) => {
		if (!isAlias(node)) return node;
		if (++aliases > 100) {
			if (aliases === 101) context.problem(nodeRange(text, node, 0), 'parse-error', 'Too many YAML aliases');
			return undefined;
		}
		const target = node.resolve(document);
		if (!target) context.problem(nodeRange(text, node, 0), 'parse-error', 'Unresolved YAML alias');
		else if (active.has(target)) {
			context.problem(nodeRange(text, node, 0), 'cyclic-value', 'Cyclic YAML alias');
			return undefined;
		}
		return target;
	};

	const walk = (node: unknown, path: Path): unknown => {
		const target = dereference(node);
		if (!isNode(target)) return null;
		if (isScalar(target)) return target.value;
		active.add(target);
		let result: unknown;
		if (isMap(target)) {
			const object: Record<string, unknown> = {};
			for (const pair of target.items) {
				const key = dereference(pair.key);
				const keyRange = nodeRange(text, pair.key as Node | null, 0);
				if (!isScalar(key)) {
					if (key !== undefined) context.problem(keyRange, 'parse-error', 'Expected a scalar YAML key');
					continue;
				}
				const name = String(key.value);
				if (!context.safeKey(name, keyRange)) continue;
				const childPath = [...path, name];
				if (context.tooDeep(childPath.length, keyRange)) break;
				context.add(childPath, keyRange, nodeRange(text, pair.value as Node | null, keyRange[1]));
				object[name] = walk(pair.value, childPath);
			}
			result = object;
		} else if (isSeq(target) && !context.tooDeep(path.length + 1, nodeRange(text, target, 0))) {
			result = target.items.map((item, index) => {
				const range = nodeRange(text, item as Node | null, target.range?.[0] ?? 0);
				const childPath = [...path, index];
				context.add(childPath, range, range);
				return walk(item, childPath);
			});
		}
		active.delete(target);
		return result;
	};
	const value = walk(document.contents, []);
	return context.result(
		context.problems.some(({ code }) => code === 'cyclic-value' || code === 'parse-error') ? undefined : value,
	);
};

const parseScalar = (text: string): unknown => {
	if (text === '') return text;
	const document = parseDocument(text, { prettyErrors: false });
	const node = document.contents;
	if (document.errors.length > 0 || !isScalar(node) || node.type !== 'PLAIN') return text;
	if (node.range[0] !== 0 || node.range[1] !== text.length) return text;
	return node.value;
};

export const yaml: Format = defineFormat({ name: 'yaml', parse, parseScalar });
