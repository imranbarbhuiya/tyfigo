import { relative } from 'node:path';
import { parseArgs } from 'node:util';

import { checkContracts } from './check.ts';
import { describeError, findContracts, importContract, UsageError } from './contracts.ts';
import { envExample } from './env-example.ts';
import { explainContract } from './explain.ts';
import { init, initFormats, initSchemas } from './init.ts';
import { usage } from './usage.ts';

import { processEnv } from '../core/env.ts';
import { formatPath } from '../core/positions.ts';
import { formatLocation } from '../core/problems.ts';
import { createRedactor } from '../core/redact.ts';

import type { CheckResult, Diagnostic, Incomplete } from './check.ts';
import type { LoadedContract } from './contracts.ts';
import type { InitFormat, InitSchema } from './init.ts';
import type { ParseArgsOptionsConfig } from 'node:util';

export interface Io {
	readonly cwd: string;
	readonly stdout: (text: string) => void;
	readonly stderr: (text: string) => void;
}

const parse = <const Options extends ParseArgsOptionsConfig>(args: readonly string[], options: Options) => {
	try {
		return parseArgs({ args: [...args], options, allowPositionals: true, strict: true });
	} catch (error) {
		throw new UsageError(error instanceof Error ? error.message : String(error));
	}
};

const loadContracts = async (paths: readonly string[], cwd: string): Promise<LoadedContract[]> => {
	const contracts: LoadedContract[] = [];
	for (const path of findContracts(paths, cwd)) contracts.push(await importContract(path));
	return contracts;
};

const oneOf = <T extends string>(value: string | undefined, allowed: readonly T[], fallback: T, flag: string): T => {
	if (value === undefined) return fallback;
	if ((allowed as readonly string[]).includes(value)) return value as T;
	throw new UsageError(`${flag} must be one of ${allowed.join(', ')}`);
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

const describeIncomplete = ({ message, skipped }: Incomplete) => {
	const keys = skipped.map((key) => formatPath([key])).join(', ');
	const rest = keys
		? `It was checked again without ${keys}, so issues there may be hidden.`
		: 'Later checks were skipped, so issues may be hidden.';
	return `The schema threw on the partial config: ${message}. ${rest}`;
};

const check = async (args: readonly string[], io: Io): Promise<number> => {
	const { values, positionals } = parse(args, {
		env: { type: 'string', multiple: true },
		dotenv: { type: 'string', multiple: true },
		'process-env': { type: 'boolean' },
		'allow-incomplete': { type: 'boolean' },
		format: { type: 'string' },
	});
	const format = oneOf(values.format, ['text', 'json'], 'text', '--format');
	const allowIncomplete = values['allow-incomplete'] ?? false;
	const contracts = await loadContracts(positionals, io.cwd);
	const { structural, results } = await checkContracts(contracts, {
		environments: values.env ?? [],
		envFiles: values.dotenv ?? [],
		processEnv: values['process-env'] ?? false,
		cwd: io.cwd,
	});
	const name = (file: string) => relative(io.cwd, file) || file;
	const failed = results.some(
		(result) => result.diagnostics.length > 0 || (result.incomplete !== undefined && !allowIncomplete),
	);
	const diagnostic = (item: Diagnostic) => ({ ...item, file: name(item.file) });
	if (format === 'json') {
		const report = {
			mode: structural ? 'structural' : 'resolved',
			ok: !failed,
			results: results.map((result) => ({
				contract: name(result.contract),
				environment: result.environment ?? null,
				unchecked: result.unchecked,
				incomplete: result.incomplete ?? null,
				diagnostics: result.diagnostics.map(diagnostic),
			})),
		};
		io.stdout(`${JSON.stringify(report, null, 2)}\n`);
		return failed ? 1 : 0;
	}

	const summary = (result: CheckResult) => {
		const target = `${name(result.contract)} (${result.environment ?? 'no environment'})`;
		const unchecked = result.unchecked > 0 ? `, ${plural(result.unchecked, 'value')} unchecked` : '';
		if (result.diagnostics.length > 0) {
			return `fail ${target}: ${plural(result.diagnostics.length, 'problem')}${unchecked}`;
		}
		return result.incomplete ? `incomplete ${target}${unchecked}` : `ok   ${target}${unchecked}`;
	};
	let output = '';
	for (const result of results) {
		for (const item of result.diagnostics.map(diagnostic)) {
			output += `${formatLocation(item)} [${item.code}] ${item.message}\n`;
		}
		if (result.incomplete) {
			output += `${name(result.contract)} [incomplete] ${describeIncomplete(result.incomplete)}\n`;
		}
		output += `${summary(result)}\n`;
	}
	if (structural && results.some((result) => result.unchecked > 0)) {
		output +=
			'Unchecked values come from environment variables without a default. Check them with --dotenv or --process-env.\n';
	}
	io.stdout(output);
	return failed ? 1 : 0;
};

const explain = async (args: readonly string[], io: Io): Promise<number> => {
	const { values, positionals } = parse(args, {
		env: { type: 'string' },
		'show-values': { type: 'boolean' },
	});
	const [dotPath, ...paths] = positionals;
	if (!dotPath) throw new UsageError('explain needs a config path, such as server.port');
	const contracts = await loadContracts(paths, io.cwd);
	const options = { environment: values.env, showValues: values['show-values'] ?? false };
	const explanations = contracts.flatMap((contract) => explainContract(contract, dotPath, options) ?? []);
	if (explanations.length === 0) {
		io.stderr(
			`'${dotPath}' is not in the config of ${contracts.map((contract) => relative(io.cwd, contract.path)).join(', ')}\n`,
		);
		return 1;
	}
	const location = (setter: { readonly file: string; readonly line: number }) =>
		`${relative(io.cwd, setter.file) || setter.file}:${setter.line}`;
	let output = '';
	for (const item of explanations) {
		output += `${formatPath(item.path) || '(root)'} in ${relative(io.cwd, item.contract)} (${item.environment ?? 'no environment'})\n`;
		if (item.merges) {
			for (const setter of item.setters) output += `  merged from  ${location(setter)}\n`;
		} else {
			const winner = item.setters.at(-1);
			if (winner) output += `  set by       ${location(winner)}\n`;
			for (const setter of item.setters.slice(0, -1)) output += `  overrides    ${location(setter)}\n`;
		}
		for (const origin of item.origins) output += `  from         ${origin}\n`;
		if (item.value !== undefined) output += `  value        ${item.value.replaceAll('\n', '\n               ')}\n`;
	}
	io.stdout(output);
	return 0;
};

const env = async (args: readonly string[], io: Io): Promise<number> => {
	const { positionals } = parse(args, {});
	const [subcommand, ...paths] = positionals;
	if (subcommand !== 'example') throw new UsageError('Expected tyfigo env example [contract...]');
	io.stdout(await envExample(await loadContracts(paths, io.cwd)));
	return 0;
};

const initCommand = (args: readonly string[], io: Io): number => {
	const { values, positionals } = parse(args, {
		format: { type: 'string' },
		dir: { type: 'string' },
		schema: { type: 'string' },
	});
	if (positionals.length > 0) throw new UsageError(`init takes no arguments, got ${positionals.join(' ')}`);
	const format: InitFormat = oneOf(values.format, initFormats, 'yaml', '--format');
	const schema: InitSchema | undefined =
		values.schema === undefined ? undefined : oneOf(values.schema, initSchemas, 'none', '--schema');
	const result = init(io.cwd, values.dir ?? 'config', format, schema);
	const { files, snippet } = result;
	const contract = files[0] ?? '';
	io.stdout(
		[
			...files.map((file) => `created ${file}`),
			result.schema === 'none'
				? `\nThe contract has no schema. Install zod, valibot or arktype and add one to validate and type the config.`
				: `\nThe contract validates with ${result.schema}.`,
			'',
			`Check every environment with: tyfigo check ${contract}`,
			`Load it with: import contract from './${contract}'; const config = await contract.load();`,
			'',
			'Optional: type config imports in TypeScript 7.1 with the content mapper. Add to tsconfig.json:',
			snippet,
			'',
		].join('\n'),
	);
	return 0;
};

const commands: Readonly<Record<string, (args: readonly string[], io: Io) => number | Promise<number>>> = {
	check,
	explain,
	env,
	init: initCommand,
};

/**
 * Runs a command and returns its exit code: 0 when clean, 1 on problems, 2 on usage errors.
 */
export const main = async (argv: readonly string[], io: Io): Promise<number> => {
	const [name, ...args] = argv;
	if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
		(name === undefined ? io.stderr : io.stdout)(usage);
		return name === undefined ? 2 : 0;
	}
	const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
	try {
		if (!command) throw new UsageError(`Unknown command '${name}'`);
		if (args.includes('--help') || args.includes('-h')) {
			io.stdout(usage);
			return 0;
		}
		return await command(args, io);
	} catch (error) {
		if (error instanceof UsageError) {
			io.stderr(`tyfigo: ${error.message}\nRun tyfigo --help for usage.\n`);
			return 2;
		}
		io.stderr(`tyfigo: ${createRedactor(Object.values(processEnv()))(describeError(error))}\n`);
		return 1;
	}
};
