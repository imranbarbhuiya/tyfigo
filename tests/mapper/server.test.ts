import { Buffer } from 'node:buffer';
import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { generateTypes } from '../../src/mapper/generate.ts';
import { encodeMessage, MessageReader, RpcErrorCode, serve } from '../../src/mapper/rpc.ts';
import { createServer } from '../../src/mapper/server.ts';
import { makeProject } from '../helpers.ts';

import type { GeneratedModule } from '../../src/mapper/generate.ts';

/**
 * Sends `messages` (framed unless they are already bytes) to a server in chunks of `chunkSize` bytes and returns its responses.
 */
const exchange = async (messages: readonly unknown[], chunkSize = Infinity) => {
	const input = new PassThrough();
	const output = new PassThrough();
	const chunks: Buffer[] = [];
	output.on('data', (chunk: Buffer) => chunks.push(chunk));
	const done = serve(createServer(), input, output);
	const bytes = Buffer.concat(
		messages.map((message) => (Buffer.isBuffer(message) ? message : encodeMessage(message))),
	);
	for (let start = 0; start < bytes.length; start += chunkSize) input.write(bytes.subarray(start, start + chunkSize));
	input.end();
	await done;
	return new MessageReader().push(Buffer.concat(chunks)).map((body) => JSON.parse(body) as unknown);
};

describe('mapper server', () => {
	it('answers the content mapper protocol', async () => {
		const responses = await exchange(
			[
				{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
				{
					jsonrpc: '2.0',
					id: 2,
					method: 'openProject',
					params: { configFileName: '/p/tsconfig.json', projectHandle: 1 },
				},
				{
					jsonrpc: '2.0',
					id: 3,
					method: 'transform',
					params: { fileName: '/p/app.config.yaml', content: 'näme: ✓\n', projectHandle: 1 },
				},
				{ jsonrpc: '2.0', method: 'closeProject', params: { projectHandle: 1 } },
				{ jsonrpc: '2.0', id: 4, method: 'closeProject', params: { projectHandle: 1 } },
			],
			7,
		);
		expect(responses).toEqual([
			// oxlint-disable-next-line unicorn/text-encoding-identifier-case
			{ jsonrpc: '2.0', id: 1, result: { positionEncoding: 'utf-8', diagnosticSource: 'tyfigo' } },
			{ jsonrpc: '2.0', id: 2, result: {} },
			{
				jsonrpc: '2.0',
				id: 3,
				result: generateTypes('/p/app.config.yaml', 'näme: ✓\n'),
			},
			{ jsonrpc: '2.0', id: 4, result: null },
		]);
	});

	it('reports unknown methods, bad params and bad JSON', async () => {
		const body = Buffer.from('{oops');
		const responses = await exchange([
			{ jsonrpc: '2.0', id: 1, method: 'shutdown' },
			{ jsonrpc: '2.0', id: 2, method: 'transform', params: { fileName: 1 } },
			Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]),
		]);
		expect(responses).toMatchObject([
			{ id: 1, error: { code: RpcErrorCode.MethodNotFound } },
			{ id: 2, error: { code: RpcErrorCode.InvalidParams } },
			{ id: null, error: { code: RpcErrorCode.ParseError } },
		]);
	});

	it('resolves contract paths relative to each project tsconfig', () => {
		const server = createServer();
		server('openProject', {
			configFileName: '/project/tsconfig.json',
			projectHandle: 'with-contract',
			options: { contracts: { 'config/app.config.yaml': 'config/app.ts' } },
		});
		server('openProject', {
			configFileName: '/other/tsconfig.json',
			projectHandle: 'without-contract',
			options: {},
		});
		const contracted = server('transform', {
			fileName: '/project/config/app.config.yaml',
			content: 'port: 1\n',
			projectHandle: 'with-contract',
		}) as GeneratedModule;
		const plain = server('transform', {
			fileName: '/other/config/app.config.yaml',
			content: 'port: 1\n',
			projectHandle: 'without-contract',
		}) as GeneratedModule;
		expect(contracted.text).toContain('import type contract from "./app.ts";');
		expect(plain.text).toContain('declare const config: {\n\treadonly port: number;\n};');
	});

	it('resolves inherited contracts relative to the tsconfig that declares them', async () => {
		const root = await makeProject({
			'cfg/tsconfig.base.json': JSON.stringify({
				contentMappers: [
					{ package: 'tyfigo', options: { contracts: { '../config/app.config.yaml': '../config/app.ts' } } },
				],
			}),
			'tsconfig.json': '{ "extends": "./cfg/tsconfig.base.json" }',
		});
		const server = createServer();
		server('openProject', {
			configFileName: `${root}/tsconfig.json`,
			projectHandle: 'inherited',
			options: { contracts: { '../config/app.config.yaml': '../config/app.ts' } },
		});
		const result = server('transform', {
			fileName: `${root}/config/app.config.yaml`,
			content: 'port: 1\n',
			projectHandle: 'inherited',
		}) as GeneratedModule;
		expect(result.text).toContain('import type contract from "./app.ts";');
	});
});
