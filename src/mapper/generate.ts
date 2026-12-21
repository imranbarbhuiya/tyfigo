import { Buffer } from 'node:buffer';
import { basename, dirname, extname, relative, resolve } from 'node:path';

import { validEnvironment } from '../core/env.ts';
import { isFile } from '../core/files.ts';
import { formatExtensions, formatOfExtension, parseConfigPath } from '../core/formats/index.ts';
import { isPlainObject, scanPlaceholders } from '../core/placeholders.ts';
import { pathKey, SourceIndex } from '../core/positions.ts';
import { fileProblem } from '../core/problems.ts';

import type { Format } from '../core/formats/index.ts';
import type { LayerKind } from '../core/layers.ts';
import type { Path, PositionMap } from '../core/positions.ts';
import type { Problem, ProblemCode } from '../core/problems.ts';

export const SpanMapKind = { Verbatim: 0, Atom: 1, Alias: 2 } as const;
export type SpanMapKind = (typeof SpanMapKind)[keyof typeof SpanMapKind];

/**
 * `[virtualStart, virtualLength, originalStart, originalLength, kind]` in UTF-8 bytes.
 */
export type SpanMapping = readonly [
	virtualStart: number,
	virtualLength: number,
	originalStart: number,
	originalLength: number,
	kind: SpanMapKind,
];

/**
 * A problem in the original file. `start` and `length` are UTF-8 byte offsets.
 */
export interface MapperDiagnostic {
	readonly messageText: string;
	readonly start: number;
	readonly length: number;
	readonly code: number;
}

export interface GeneratedModule {
	readonly text: string;
	readonly extension: '.ts';
	readonly mappings: readonly SpanMapping[];
	readonly diagnostics: readonly MapperDiagnostic[];
}

export interface GenerateOptions {
	/**
	 * The base config file this file layers on. Defaults to the name implied by `path` (`app.config.yaml` for
	 * `app.production.config.yaml`). When it is `path` itself, `path` is generated as the base file.
	 */
	readonly base?: string | undefined;
	/**
	 * The TypeScript contract file for the base config. When set, every layer is checked against its input type.
	 */
	readonly contract?: string | undefined;
}

export const diagnosticCodes: Readonly<Record<ProblemCode, number>> = {
	'parse-error': 1_001,
	'duplicate-key': 1_002,
	'file-not-found': 1_003,
	'read-error': 1_004,
	'unsupported-file': 1_005,
	'missing-variable': 1_006,
	'invalid-placeholder': 1_007,
	'unknown-key': 1_008,
	'type-mismatch': 1_009,
	'browser-placeholder': 1_010,
	'placeholder-type': 1_011,
	'unsafe-key': 1_012,
	'cyclic-value': 1_013,
	'file-too-large': 1_014,
	'invalid-environment': 1_015,
	'config-dir-not-found': 1_016,
	'unknown-variable': 1_017,
	'invalid-variable': 1_018,
	'unknown-environment': 1_019,
	'too-deep': 1_020,
};

export interface ConfigFileRole {
	readonly kind: LayerKind;
	/**
	 * The base file's name, `app.config.yaml` for `app.production.local.config.yaml` and `app.yaml` for
	 * `.config/app.production.yaml`.
	 */
	readonly base: string;
	readonly environment: string | undefined;
	readonly format: Format;
}

/**
 * Reads a config file's layer from its path: the first dot-separated part of the stem names the base file, a trailing `local`
 * marks a local file and anything in between is the environment.
 */
export const configFileRole = (path: string): ConfigFileRole | undefined => {
	const name = parseConfigPath(path);
	if (!name) return undefined;
	const [stem = '', ...rest] = name.stem.split('.');
	const base = `${stem}${name.suffix}`;
	const isLocal = rest.at(-1) === 'local';
	const environment = (isLocal ? rest.slice(0, -1) : rest).join('.') || undefined;
	if (environment !== undefined && !validEnvironment(environment)) return undefined;
	const kind: LayerKind = isLocal
		? environment
			? 'environment-local'
			: 'local'
		: environment
			? 'environment'
			: 'base';
	return { kind, base, environment, format: name.format };
};

/**
 * Reads a layer relative to a dotted base named by the contracts map. `null` marks an invalid environment name.
 */
const contractFileRole = (path: string, basePath: string): ConfigFileRole | null | undefined => {
	const name = parseConfigPath(path);
	const baseName = parseConfigPath(basePath);
	if (!name || !baseName || name.suffix !== baseName.suffix || !name.stem.startsWith(`${baseName.stem}.`)) {
		return undefined;
	}
	const rest = name.stem.slice(baseName.stem.length + 1).split('.');
	const isLocal = rest.at(-1) === 'local';
	const environment = (isLocal ? rest.slice(0, -1) : rest).join('.') || undefined;
	if (environment !== undefined && !validEnvironment(environment)) return null;
	const kind: LayerKind = isLocal
		? environment
			? 'environment-local'
			: 'local'
		: environment
			? 'environment'
			: 'base';
	return { kind, base: basename(basePath), environment, format: name.format };
};

const wholePlaceholder = /^\$\{[A-Za-z_]\w*(?:(:-|:\?)([^}]*))?\}$/u;

const wholePlaceholderWithName = /^\$\{([A-Za-z_]\w*)(?:(:-|:\?)([^}]*))?\}$/u;

const placeholderPattern = /\$\{([A-Za-z_]\w*)(?:(:-|:\?)([^}]*))?\}/gu;

const identifier = /^[A-Za-z_$][\w$]*$/u;

const isStringLiteral = (text: string, value: string) =>
	text === JSON.stringify(value) || (text === `'${value}'` && !/['\\\n\r\u2028\u2029]/u.test(value));

const numberLiteral = (value: number) =>
	Number.isNaN(value) ? 'NaN' : Number.isFinite(value) ? String(value) : value > 0 ? 'Infinity' : '-Infinity';

class Writer {
	text = '';
	bytes = 0;
	readonly mappings: SpanMapping[] = [];

	write(text: string): this {
		this.text += text;
		this.bytes += Buffer.byteLength(text);
		return this;
	}

	map(text: string, start: number, length: number, kind: SpanMapKind): this {
		this.mappings.push([this.bytes, Buffer.byteLength(text), start, length, kind]);
		return this.write(text);
	}

	append(other: Writer): this {
		for (const [start, ...rest] of other.mappings) this.mappings.push([start + this.bytes, ...rest]);
		return this.write(other.text);
	}
}

interface ContractContext {
	readonly specifier: string;
	/**
	 * Whether the file is the base file. A whole-value placeholder in another layer takes its type from the first layer that sets
	 * the path, which is usually the base file, so only the base file types one by its own default.
	 */
	readonly base: boolean;
}

interface ContractFeatures {
	readonly names: boolean;
	readonly values: boolean;
	readonly at: boolean;
}

const contractFeatures = (value: unknown): ContractFeatures => {
	let names = false;
	let values = false;
	let at = false;
	const visit = (item: unknown, path: Path) => {
		if (typeof item === 'string') {
			for (const match of item.matchAll(placeholderPattern)) {
				const index = match.index;
				if (index > 0 && item[index - 1] === '$') continue;
				names = true;
				if (wholePlaceholderWithName.test(item)) {
					values = true;
					if (path.length > 0) at = true;
				}
			}
			return;
		}
		if (Array.isArray(item)) {
			for (const [index, child] of item.entries()) visit(child, [...path, index]);
		} else if (isPlainObject(item)) {
			if (path.length > 0 && Object.keys(item).length > 0) at = true;
			for (const [key, child] of Object.entries(item)) visit(child, [...path, key]);
		}
	};
	visit(value, []);
	return { names, values, at };
};

class Generator {
	readonly source: SourceIndex;
	readonly positions: PositionMap;
	readonly format: Format;
	readonly placeholders: boolean;
	readonly contract: ContractContext | undefined;
	/**
	 * Whether a layer value used `Defaulted`, which `layerModule` then declares.
	 */
	defaulted = false;

	constructor(
		text: string,
		positions: PositionMap,
		format: Format,
		placeholders = true,
		contract: ContractContext | undefined = undefined,
	) {
		this.source = new SourceIndex(text);
		this.positions = positions;
		this.format = format;
		this.placeholders = placeholders;
		this.contract = contract;
	}

	#slice(start: number, length: number) {
		return this.source.text.slice(this.source.charIndex(start), this.source.charIndex(start + length));
	}

	#original(path: Path, part: 'key' | 'value') {
		const span = this.positions.get(pathKey(path));
		if (!span) return undefined;
		return part === 'key'
			? this.#slice(span.keyStart, span.keyLength)
			: this.#slice(span.valueStart, span.valueLength);
	}

	/**
	 * Writes a property name, reusing the original spelling when it is valid TypeScript for the same key.
	 */
	key(writer: Writer, key: string, path: Path) {
		const original = this.#original(path, 'key');
		const text =
			original !== undefined && isStringLiteral(original, key)
				? original
				: identifier.test(key)
					? key
					: JSON.stringify(key);
		return this.mapped(writer, text, path, 'key');
	}

	string(value: string, path: Path) {
		const original = this.#original(path, 'value');
		return original !== undefined && isStringLiteral(original, value) ? original : JSON.stringify(value);
	}

	/**
	 * Writes `text` mapped to the key or value of `path`: Verbatim when it is the original text, `fallback` otherwise.
	 */
	mapped(writer: Writer, text: string, path: Path, part: 'key' | 'value', fallback: SpanMapKind = SpanMapKind.Alias) {
		const span = this.positions.get(pathKey(path));
		if (!span) return writer.write(text);
		const [start, length] = part === 'key' ? [span.keyStart, span.keyLength] : [span.valueStart, span.valueLength];
		return writer.map(text, start, length, this.#slice(start, length) === text ? SpanMapKind.Verbatim : fallback);
	}

	/**
	 * The type a whole-value placeholder resolves to without a decoder: its default's kind, or `string` without a default.
	 */
	placeholderType(text: string) {
		const match = this.placeholders ? wholePlaceholderWithName.exec(text) : null;
		if (match?.[2] !== ':-') return 'string';
		const value = this.format.parseScalar(match[3] ?? '');
		return value === null ? 'null' : typeof value;
	}

	/**
	 * The type of a string value. With a contract, a whole-value placeholder is its declared variable's decoded output, `never`
	 * for an undeclared variable (already an error), and {@link placeholderType} when the contract declares no `env`.
	 */
	stringType(text: string) {
		const name = this.contract && wholePlaceholderWithName.exec(text)?.[1];
		const type = this.placeholderType(text);
		return name ? `EnvValue<${JSON.stringify(name)}, ${type}>` : type;
	}

	type(value: unknown, path: Path, indent: string): Writer {
		const writer = new Writer();
		if (Array.isArray(value)) return this.#arrayType(value, path, indent);
		if (isPlainObject(value)) {
			const entries = Object.entries(value);
			if (entries.length === 0) return this.mapped(writer, '{}', path, 'value', SpanMapKind.Atom);
			this.mapped(writer, '{', path, 'value', SpanMapKind.Atom).write('\n');
			for (const [key, item] of entries) {
				const childPath = [...path, key];
				writer.write(`${indent}\treadonly `);
				this.key(writer, key, childPath);
				writer
					.write(': ')
					.append(this.type(item, childPath, `${indent}\t`))
					.write(';\n');
			}
			return writer.write(`${indent}}`);
		}

		const text =
			value === null
				? 'null'
				: typeof value === 'string'
					? this.stringType(value)
					: typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
						? typeof value
						: 'unknown';
		return this.mapped(writer, text, path, 'value');
	}

	#arrayType(items: readonly unknown[], path: Path, indent: string) {
		const members = new Map<string, Writer>();
		for (const [index, item] of items.entries()) {
			const member = this.type(item, [...path, index], indent);
			if (!members.has(member.text)) members.set(member.text, member);
		}

		const writer = this.mapped(new Writer(), 'readonly', path, 'value', SpanMapKind.Atom).write(' ');
		if (members.size === 0) return writer.write('unknown[]');
		const [first] = members.values();
		const wrap = members.size > 1 || first?.text.startsWith('readonly');
		if (wrap) writer.write('(');
		for (const [index, member] of [...members.values()].entries()) {
			if (index > 0) writer.write(' | ');
			writer.append(member);
		}
		return writer.write(wrap ? ')[]' : '[]');
	}

	/**
	 * An expression for `value`. Objects that are not inside an array become `{}` when `shallow` is set, because their keys are
	 * checked by statements of their own.
	 */
	value(value: unknown, path: Path, shallow: boolean): Writer {
		const writer = new Writer();
		if (Array.isArray(value)) {
			writer.write('[');
			for (const [index, item] of value.entries()) {
				if (index > 0) writer.write(', ');
				writer.append(this.value(item, [...path, index], false));
			}
			return writer.write(']');
		}

		if (isPlainObject(value)) {
			if (shallow) return this.mapped(writer, '{}', path, 'value', SpanMapKind.Atom);
			const entries = Object.entries(value);
			if (entries.length === 0) return this.mapped(writer, '{}', path, 'value', SpanMapKind.Atom);
			writer.write('{ ');
			for (const [index, [key, item]] of entries.entries()) {
				const childPath = [...path, key];
				if (index > 0) writer.write(', ');
				this.key(writer, key, childPath);
				writer.write(': ').append(this.value(item, childPath, false));
			}
			return writer.write(' }');
		}

		if (typeof value === 'string' && wholePlaceholder.test(value)) {
			const match = wholePlaceholderWithName.exec(value);
			let text = '(undefined as never)';
			if (match?.[2] === ':-' && this.contract && !this.contract.base) {
				const name = match[1] ?? '';
				const target = path.reduce<string>(
					(type, segment) => `At<${type}, ${JSON.stringify(segment)}>`,
					'Contract',
				);
				text = `(undefined as unknown as EnvDefault<${JSON.stringify(name)}, Defaulted<${target}, ${this.placeholderType(value)}>, ${JSON.stringify(match[3] ?? '')}>)`;
			} else if (match?.[2] === ':-' && !this.contract) {
				// Without a contract, a layer's placeholder reads as the type of the base value at its path.
				this.defaulted = true;
				const target = path.reduce<string>(
					(type, segment) => `At<${type}, ${JSON.stringify(segment)}>`,
					'Config',
				);
				text = `(undefined as unknown as Defaulted<${target}, ${this.placeholderType(value)}>)`;
			}
			return this.mapped(writer, text, path, 'value');
		}

		const text =
			value === null || typeof value === 'boolean'
				? String(value)
				: typeof value === 'string'
					? this.string(value, path)
					: typeof value === 'number'
						? numberLiteral(value)
						: typeof value === 'bigint'
							? `${value}n`
							: '(undefined as never)';
		return this.mapped(writer, text, path, 'value');
	}

	/**
	 * Emits one environment-name check for each valid placeholder occurrence. The generated string literal is mapped to the
	 * placeholder itself, so an undeclared name is reported on the config line.
	 */
	placeholderChecks(value: unknown): Writer {
		const writer = new Writer();
		const { contract } = this;
		if (!contract) return writer;
		const contractBase = contract.base;
		const visit = (item: unknown, path: Path) => {
			if (typeof item === 'string') {
				const span = this.positions.get(pathKey(path));
				if (!span) return;
				const originalStart = this.source.charIndex(span.valueStart);
				const original = this.#slice(span.valueStart, span.valueLength);
				for (const match of original.matchAll(placeholderPattern)) {
					const index = match.index;
					if (index > 0 && original[index - 1] === '$') continue;
					const name = match[1];
					const start = this.source.byteOffset(originalStart + index);
					const end = this.source.byteOffset(originalStart + index + match[0].length);
					writer
						.map(
							`${JSON.stringify(name)} satisfies ContractEnvName<typeof contract>;`,
							start,
							end - start,
							SpanMapKind.Atom,
						)
						.write('\n');
					const whole = wholePlaceholderWithName.exec(item);
					if (whole?.[1] === name) {
						const target = path.reduce<string>(
							(type, segment) => `At<${type}, ${JSON.stringify(segment)}>`,
							'Contract',
						);
						const fallback =
							whole?.[2] === ':-'
								? `Defaulted<${target}, ${this.placeholderType(item)}>`
								: contractBase
									? this.placeholderType(item)
									: target;
						if (whole?.[2] === ':-' && !contractBase) continue;
						const valueType = whole?.[2] === ':-' ? 'EnvDefault' : 'EnvValue';
						const valueArguments =
							valueType === 'EnvDefault'
								? `${JSON.stringify(name)}, ${fallback}, ${JSON.stringify(whole?.[3] ?? '')}`
								: `${JSON.stringify(name)}, ${fallback}`;
						writer
							.map(
								`((undefined as unknown as ${valueType}<${valueArguments}>) satisfies ${target});`,
								start,
								end - start,
								SpanMapKind.Atom,
							)
							.write('\n');
					}
				}
				return;
			}
			if (Array.isArray(item)) {
				for (const [index, child] of item.entries()) visit(child, [...path, index]);
			} else if (isPlainObject(item)) {
				for (const [key, child] of Object.entries(item)) visit(child, [...path, key]);
			}
		};
		visit(value, []);
		return writer;
	}
}

const toDiagnostic = (problem: Problem): MapperDiagnostic => ({
	messageText: problem.message,
	start: problem.start,
	length: problem.length,
	code: diagnosticCodes[problem.code],
});

/**
 * Transform diagnostics are parse errors to TypeScript and suppress semantic checks across the project. When the
 * parser recovered, put the message in a failing type check instead, mapped back to the problem's original span.
 */
const finish = (module: Writer | undefined, problems: readonly Problem[]): GeneratedModule => {
	const writer = module ?? new Writer().write('declare const config: any;\nexport default config;\n');
	const diagnostics: MapperDiagnostic[] = [];
	for (const problem of problems) {
		if (!module && problem.code === 'parse-error') {
			diagnostics.push(toDiagnostic(problem));
			continue;
		}
		const message = `tyfigo${diagnosticCodes[problem.code]}: ${problem.message}`;
		writer
			.map(`${JSON.stringify(message)} satisfies never;`, problem.start, problem.length, SpanMapKind.Atom)
			.write('\n');
	}
	return { text: writer.text, extension: '.ts', mappings: writer.mappings, diagnostics };
};

/**
 * A base file's type is also exported as `TyfigoBase`, which its layers import. A type-only import keeps working when the
 * default export can't be used, as for a dotted base file with a contract.
 */
const baseExports = 'export type TyfigoBase = typeof config;\nexport default config;\n';

const baseModule = (generator: Generator, value: unknown) =>
	new Writer()
		.write('declare const config: ')
		.append(generator.type(value, [], ''))
		.write(';\n')
		.write(baseExports);

const importSpecifier = (from: string, to: string) => {
	const specifier = relative(dirname(from), to).replaceAll('\\', '/');
	return specifier.startsWith('.') ? specifier : `./${specifier}`;
};

const overrideType =
	'type Override<T> = T extends readonly unknown[]\n\t? T\n\t: T extends object\n\t\t? [keyof T] extends [never]\n\t\t\t? { readonly [key: string]: never }\n\t\t\t: { readonly [K in keyof T]?: Override<T[K]> }\n\t\t: T;\n';

/**
 * Imports the base file's type for a layer. The import may fail: the base file can exist only in the mounted directory, which a
 * contract with a schema allows. `missingBase` reports a failed import when the layer needs the base file's type.
 */
const baseImport = (writer: Writer, specifier: string) =>
	writer
		.write(
			'// @ts-ignore The base file may exist only where the app runs.\nimport type { TyfigoBase as Base } from ',
		)
		.map(JSON.stringify(specifier), 0, 0, SpanMapKind.Atom)
		.write(';\n');

/**
 * A check, mapped to the start of the layer, that fails when TypeScript can't read the base file and the layer is typed by it.
 */
const missingBase = (writer: Writer, file: string, base: string, schemaless: boolean) => {
	const parsed = parseConfigPath(base);
	const reason = schemaless
		? 'A contract without a schema types its layers by the base file.'
		: parsed?.stem.includes('.')
			? "Base file names can't contain dots unless the mapper's contracts option names them."
			: isFile(base)
				? 'The base file exists but could not be typed.'
				: `The base file is missing. If ${basename(file)} is itself a base file, base names can't contain dots unless a contract maps them.`;
	const message = `tyfigo${diagnosticCodes['file-not-found']}: Cannot read ${basename(base)}, the base file that ${basename(file)} layers on. ${reason}`;
	// A failed import is an error type, which turns any conditional type it appears in into `any`. Its keys are still those of
	// `any`, and only they include `symbol`.
	const condition = `symbol extends keyof Base ? ${JSON.stringify(message)} : never`;
	return writer
		.map(
			`(undefined as unknown as (${schemaless ? `unknown extends Input ? ${condition} : never` : condition})) satisfies never;`,
			0,
			0,
			SpanMapKind.Atom,
		)
		.write('\n');
};

const layerModule = (generator: Generator, value: unknown, file: string, base: string) => {
	const statements = new Writer();

	const visit = (object: Record<string, unknown>, path: Path, target: string): boolean => {
		let nested = false;
		for (const [key, item] of Object.entries(object)) {
			const childPath = [...path, key];
			statements.write('({ ');
			generator.key(statements, key, childPath);
			statements.write(': ').append(generator.value(item, childPath, true));
			statements.write(` }) satisfies Override<${target}>;\n`);
			if (isPlainObject(item)) {
				nested = true;
				visit(item, childPath, `At<${target}, ${JSON.stringify(key)}>`);
			}
		}
		return nested;
	};

	let nested = false;
	if (isPlainObject(value)) nested = visit(value, [], 'Config');
	else {
		statements.write('(').append(generator.value(value, [], false));
		statements.write(') ');
		generator.mapped(statements, 'satisfies', [], 'value', SpanMapKind.Atom).write(' Override<Config>;\n');
	}

	const writer = baseImport(new Writer(), importSpecifier(file, base)).write('\ntype Config = Base;\n');
	if (statements.text !== '') writer.write(overrideType);
	if (nested || generator.defaulted) {
		writer.write('type At<T, K> = T extends object ? (K extends keyof T ? T[K] : any) : any;\n');
	}
	// A string base value keeps the placeholder's text, and a null, boolean or number base value needs a default of its kind.
	if (generator.defaulted) writer.write('type Defaulted<T, D> = string extends T ? string : D;\n');
	missingBase(writer.write('\n'), file, base, false);
	if (statements.text !== '') writer.append(statements);
	return writer.write('\ndeclare const config: Config;\nexport default config;\n');
};

/**
 * The start of a module whose base file has a contract. `Contract` is the schema's input type. A contract without a schema
 * keeps the type the file would have without one: `inferred` for the base file, and the base file's type for another layer.
 */
const contractPrelude = (contract: string, features: ContractFeatures, inferred: Writer | undefined, base?: string) => {
	const imports = ['ContractInput', 'DeepPartial', 'DeepReadonly'];
	if (features.names || features.values) imports.unshift('ContractEnvName');
	if (features.values) imports.splice(1, 0, 'ContractEnvInput', 'ContractEnvOutput');
	const writer = new Writer()
		.write('import type contract from ')
		.map(JSON.stringify(contract), 0, 0, SpanMapKind.Atom)
		.write(';\n');
	if (base !== undefined) baseImport(writer, base);
	writer.write(
		`import type { ${imports.join(', ')} } from "tyfigo";\n\ntype Input = ContractInput<typeof contract>;\n`,
	);
	if (features.values) {
		writer.write(
			'type EnvValue<K extends string, Fallback> = string extends ContractEnvName<typeof contract>\n\t? Fallback\n\t: K extends ContractEnvName<typeof contract>\n\t\t? ContractEnvOutput<typeof contract, K>\n\t\t: never;\n',
		);
		// oxlint-disable no-template-curly-in-string
		writer.write(
			"type EnvDefault<K extends string, Fallback, D extends string> = string extends ContractEnvName<typeof contract>\n\t? Fallback\n\t: K extends ContractEnvName<typeof contract>\n\t\t? unknown extends ContractEnvInput<typeof contract, K>\n\t\t\t? Fallback\n\t\t\t: [ContractEnvInput<typeof contract, K>] extends [string]\n\t\t\t\t? [ContractEnvOutput<typeof contract, K>] extends [boolean]\n\t\t\t\t\t? D extends 'true' | 'false' | 'yes' | 'no' | 'on' | 'off'\n\t\t\t\t\t\t? ContractEnvOutput<typeof contract, K>\n\t\t\t\t\t\t: ContractEnvInput<typeof contract, K>\n\t\t\t\t\t: [ContractEnvOutput<typeof contract, K>] extends [number]\n\t\t\t\t\t\t? D extends `${number}`\n\t\t\t\t\t\t\t? ContractEnvOutput<typeof contract, K>\n\t\t\t\t\t\t\t: ContractEnvInput<typeof contract, K>\n\t\t\t\t\t\t: ContractEnvOutput<typeof contract, K>\n\t\t\t\t: ContractEnvOutput<typeof contract, K>\n\t\t: never;\n",
		);
		// oxlint-enable no-template-curly-in-string
		writer.write('type Defaulted<T, D> = string extends T ? string : D;\n');
	}
	// An optional section's input is `Section | undefined`. Only its object members have keys: keeping `unknown` for the
	// `undefined` member would widen the whole union to `unknown` and accept anything under the section.
	if (features.at) {
		writer.write(
			'type AtMember<T, K extends PropertyKey> = T extends object ? K extends keyof T ? T[K] : never : never;\n',
		);
		writer.write(
			'type At<T, K extends PropertyKey> = unknown extends T ? unknown : [AtMember<T, K>] extends [never] ? unknown : AtMember<T, K>;\n',
		);
	}
	writer.write('type Contract = unknown extends Input ? ');
	if (inferred) writer.append(inferred);
	else writer.write('Base');
	return writer.write(' : Input;\n');
};

const contractStatements = (generator: Generator, value: unknown) => {
	const statements = new Writer();
	const visit = (object: Record<string, unknown>, path: Path, target: string) => {
		for (const [key, item] of Object.entries(object)) {
			const childPath = [...path, key];
			statements.write('({ ');
			generator.key(statements, key, childPath);
			statements.write(': ').append(generator.value(item, childPath, true));
			statements.write(` }) satisfies DeepPartial<${target}>;\n`);
			if (isPlainObject(item)) visit(item, childPath, `At<${target}, ${JSON.stringify(key)}>`);
		}
	};
	if (isPlainObject(value)) visit(value, [], 'Contract');
	else {
		statements
			.write('(')
			.append(generator.value(value, [], false))
			.write(') satisfies DeepPartial<Contract>;\n');
	}
	return statements;
};

/**
 * A module whose base file has a contract. Every layer, the base included, is checked key by key against the contract's input
 * type, or against the type it would have without a contract when the contract has no schema.
 */
const contractModule = (generator: Generator, value: unknown, file: string, contract: string, base?: string) => {
	const features = contractFeatures(value);
	const inferred = base === undefined ? generator.type(value, [], '') : undefined;
	const writer = contractPrelude(
		contract,
		features,
		inferred,
		base === undefined ? undefined : importSpecifier(file, base),
	);
	if (base !== undefined) missingBase(writer.write('\n'), file, base, true);
	const checks = generator.placeholderChecks(value);
	const statements = contractStatements(generator, value);
	if (checks.text !== '') writer.write('\n').append(checks);
	if (statements.text !== '') writer.write('\n').append(statements);
	if (base !== undefined) {
		return writer.write('\ndeclare const config: DeepReadonly<Contract>;\nexport default config;\n');
	}
	// The runtime loader can't see contracts, so it can't load a dotted base file. Any use of its default export is an error
	// that says so, while its layers import `TyfigoBase`.
	if (parseConfigPath(file)?.stem.includes('.')) {
		const message = `Import through contract.load(): ${basename(file)} can't be imported directly`;
		return writer.write(
			`\nexport type TyfigoBase = DeepReadonly<Contract>;\n// ${message}\ndeclare const config: unique symbol;\nexport default config;\n`,
		);
	}
	return writer.write('\ndeclare const config: DeepReadonly<Contract>;\n').write(baseExports);
};

/**
 * Turns a config file into a TypeScript module for a content mapper. A base file declares its widened, readonly type. An
 * environment or local file checks each of its keys against the base file's type, with every key and value mapped back to the
 * config file, and exports the base file's type. Any other file of a format extension, such as `data.yaml` when a project
 * claims `.yaml`, declares its widened, readonly type as plain data, with no layers or placeholders.
 */
export const generateTypes = (path: string, text: string, options: GenerateOptions = {}): GeneratedModule => {
	const file = resolve(path);
	const parsedPath = parseConfigPath(file);
	const configuredBase = options.base === undefined ? undefined : resolve(options.base);
	const namedRole = configFileRole(file);
	const contractedRole =
		options.contract && configuredBase !== undefined && configuredBase !== file
			? contractFileRole(file, configuredBase)
			: undefined;
	if (contractedRole === null) {
		const problem = fileProblem(
			file,
			'invalid-environment',
			'Invalid environment name in a contracted layer. Use letters, digits, hyphens and underscores, starting with a letter or digit.',
		);
		return finish(undefined, [problem]);
	}
	const role =
		namedRole ??
		contractedRole ??
		(options.contract && parsedPath && configuredBase === file
			? { kind: 'base' as const, base: basename(file), environment: undefined, format: parsedPath.format }
			: undefined);
	const format = role?.format ?? formatOfExtension(extname(file));
	if (!format) {
		const message = `${basename(file)} is not a file tyfigo reads. tyfigo handles files ending in ${Object.keys(formatExtensions).join(', ')}`;
		return finish(undefined, [fileProblem(file, 'unsupported-file', message)]);
	}

	const parsed = format.parse(text, file);
	if (parsed.value === undefined) return finish(undefined, parsed.problems);

	if (!role) {
		return finish(baseModule(new Generator(text, parsed.positions, format, false), parsed.value), parsed.problems);
	}

	const base = options.base === undefined ? resolve(dirname(file), role.base) : configuredBase!;
	const contract = options.contract
		? { specifier: importSpecifier(file, resolve(options.contract)), base: base === file }
		: undefined;
	const generator = new Generator(text, parsed.positions, format, true, contract);

	const syntaxProblems = scanPlaceholders({
		value: parsed.value,
		positions: parsed.positions,
		source: generator.source,
		file,
	});
	const writer = contract
		? contractModule(generator, parsed.value, file, contract.specifier, base === file ? undefined : base)
		: base === file
			? baseModule(generator, parsed.value)
			: layerModule(generator, parsed.value, file, base);
	return finish(writer, [...parsed.problems, ...syntaxProblems]);
};
