import { getStaticJSONValue, parseJSON, tokenize } from 'jsonc-eslint-parser';

import { defineFormat, isStackOverflowMessage, ParseContext, parserMessage } from './format.ts';

import type { Path } from '../positions.ts';
import type { Format, ParseResult } from './format.ts';
import type { AST } from 'jsonc-eslint-parser';

const syntax = { jsonSyntax: 'JSON5' } as const;

const keyName = (key: AST.JSONProperty['key']) => (key.type === 'JSONIdentifier' ? key.name : String(key.value));

const walk = (context: ParseContext, node: AST.JSONExpression, path: Path): unknown => {
	const isCollection = node.type === 'JSONObjectExpression' || node.type === 'JSONArrayExpression';
	if (isCollection && context.tooDeep(path.length + 1, node.range)) return undefined;
	if (node.type === 'JSONObjectExpression') {
		const result: Record<string, unknown> = {};
		for (const property of node.properties) {
			const name = keyName(property.key);
			if (!context.safeKey(name, property.key.range)) continue;
			if (Object.hasOwn(result, name)) {
				context.problem(property.key.range, 'duplicate-key', `Duplicate key '${name}'`);
			}

			const childPath = [...path, name];
			context.add(childPath, property.key.range, property.value.range);
			result[name] = walk(context, property.value, childPath);
		}
		return result;
	} else if (node.type === 'JSONArrayExpression') {
		const items: unknown[] = [];
		for (const [index, item] of node.elements.entries()) {
			if (!item) continue;
			const childPath = [...path, index];
			context.add(childPath, item.range, item.range);
			items.push(walk(context, item, childPath));
		}
		return items;
	}
	return getStaticJSONValue(node);
};

const isEmpty = (text: string) => {
	try {
		return tokenize(text, syntax).length === 0;
	} catch {
		return false;
	}
};

const parse = (text: string, file = ''): ParseResult => {
	const context = new ParseContext(text, file);
	if (isEmpty(text)) {
		context.add([], [0, 0], [0, 0]);
		return context.result({});
	}

	let program: AST.JSONProgram;
	try {
		program = parseJSON(text, syntax);
	} catch (error) {
		const { index = 0, message } = error as Error & { index?: number };
		if (isStackOverflowMessage(message)) context.reportTooDeep([index, index + 1]);
		else context.problem([index, index + 1], 'parse-error', parserMessage(message, 'Invalid JSON5', text, index));
		return context.result(undefined);
	}

	const root = program.body[0].expression;
	context.add([], root.range, root.range);
	return context.result(walk(context, root, []));
};

const parseScalar = (text: string): unknown => {
	try {
		const node = parseJSON(text, syntax).body[0].expression;
		if (node.type === 'JSONObjectExpression' || node.type === 'JSONArrayExpression') return text;
		const value = getStaticJSONValue(node);
		return typeof value === 'number' || typeof value === 'boolean' || value === null ? value : text;
	} catch {
		return text;
	}
};

export const json5: Format = defineFormat({ name: 'json5', parse, parseScalar });
