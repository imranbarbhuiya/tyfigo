import { getNodeValue, parseTree, printParseErrorCode } from 'jsonc-parser';

import { defineFormat, ParseContext } from './format.ts';

import type { Path } from '../positions.ts';
import type { Format, ParseResult } from './format.ts';
import type { Node, ParseError } from 'jsonc-parser';

const nodeRange = (node: Node): readonly [number, number] => [node.offset, node.offset + node.length];

const errorMessage = (error: ParseError) => {
	const words = printParseErrorCode(error.error)
		.replaceAll(/(?<=[a-z])(?=[A-Z])/gu, ' ')
		.toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
};

const walk = (context: ParseContext, node: Node, path: Path): unknown => {
	if ((node.type === 'object' || node.type === 'array') && context.tooDeep(path.length + 1, nodeRange(node))) {
		return undefined;
	}
	if (node.type === 'object') {
		const result: Record<string, unknown> = {};
		for (const property of node.children ?? []) {
			const [key, value] = property.children ?? [];
			if (key?.type !== 'string') continue;
			const name = String(key.value);
			if (!context.safeKey(name, nodeRange(key))) continue;
			if (Object.hasOwn(result, name)) {
				context.problem(nodeRange(key), 'duplicate-key', `Duplicate key '${name}'`);
			}

			const childPath = [...path, name];
			const keyRange = nodeRange(key);
			context.add(childPath, keyRange, value ? nodeRange(value) : [keyRange[1], keyRange[1]]);
			if (value) result[name] = walk(context, value, childPath);
		}
		return result;
	} else if (node.type === 'array') {
		const items: unknown[] = [];
		for (const [index, item] of (node.children ?? []).entries()) {
			const childPath = [...path, index];
			context.add(childPath, nodeRange(item), nodeRange(item));
			items.push(walk(context, item, childPath));
		}
		return items;
	}
	return getNodeValue(node);
};

const parse = (text: string, file = ''): ParseResult => {
	const context = new ParseContext(text, file);
	const errors: ParseError[] = [];
	const root = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
	if (!root) {
		const onlyComments = errors.length === 1 && printParseErrorCode(errors[0]!.error) === 'ValueExpected';
		if (onlyComments && errors[0]!.offset >= text.trimEnd().length) {
			context.add([], [0, 0], [0, 0]);
			return context.result({});
		}
	}

	for (const error of errors) {
		context.problem([error.offset, error.offset + error.length], 'parse-error', errorMessage(error));
	}
	if (!root) return context.result(undefined);
	context.add([], nodeRange(root), nodeRange(root));
	return context.result(walk(context, root, []));
};

const parseScalar = (text: string): unknown => {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === 'number' || typeof value === 'boolean' || value === null ? value : text;
	} catch {
		return text;
	}
};

export const jsonc: Format = defineFormat({ name: 'jsonc', parse, parseScalar });
