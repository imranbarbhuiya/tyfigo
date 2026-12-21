export type Redact = (message: string) => string;

const substringLength = 8;
const tokenLength = 4;
const sliceLength = 6;

const notSecret = /^(?:true|false|yes|no|on|off|-?\d+)$/iu;
const tokenChar = /[\p{L}\p{N}_]/u;
const quotedRun = new RegExp(`(["'\`])([^"'\`\\n]{${sliceLength},})(?=\\1)`, 'gu');

const variants = (value: string): string[] => {
	if (value.length < substringLength) return [value, JSON.stringify(value).slice(1, -1)];
	const forms = [value, value.trim()].flatMap((form) => [form, form.toLowerCase(), form.toUpperCase()]);
	// A message may quote the value as JSON.
	return forms.flatMap((form) => [form, JSON.stringify(form).slice(1, -1)]);
};

const isTokenAt = (message: string, start: number, end: number) =>
	!tokenChar.test(message[start - 1] ?? '') && !tokenChar.test(message[end] ?? '');

/**
 * tyfigo's redaction policy. Every message built from a schema issue or a thrown validator error, and every value
 * `tyfigo explain --show-values` prints, passes through a redactor made here from the environment values that reached it: all
 * variables for `loadEnv`, and the substituted ones for a config.
 *
 * 1. A value of {@link substringLength} or more characters is redacted wherever it appears, even inside a word.
 * 2. A value of {@link tokenLength} to 7 characters is redacted where it is a whole token, unless it is a boolean-like word
 *    (`true`, `false`, `yes`, `no`, `on`, `off`) or a plain integer.
 * 3. A shorter value, a boolean-like word and a plain integer of up to 7 characters are never treated as secrets, so `WORKERS=x`,
 *    `SHLVL=1`, `CI=true` and `LANG=en` can't turn a message into `e[redacted]pected`.
 * 4. A string with placeholders is a value too, when at least one set variable was substituted into it. A value that came
 *    only from a default is never one. `resolvePlaceholders` reports these through `onSubstitute`.
 * 5. A quoted run of {@link sliceLength} or more characters that is part of a value of {@link substringLength} or more is
 *    redacted, so a validator that prints a slice of its input (`received "postgres"`) doesn't leak it.
 * 6. The lowercase, uppercase and trimmed forms of a value of {@link substringLength} or more are values too. Any other
 *    transform of a value can't be tracked.
 */
export const createRedactor = (values: Iterable<string | undefined>): Redact => {
	const anywhere = new Set<string>();
	const tokens = new Set<string>();
	for (const value of values) {
		if (!value) continue;
		for (const form of variants(value)) {
			if (form.length >= substringLength) anywhere.add(form);
			else if (form.length >= tokenLength && !notSecret.test(form)) tokens.add(form);
		}
	}
	if (anywhere.size === 0 && tokens.size === 0) return (message) => message;

	return (message) => {
		const ranges: [number, number][] = [];
		const find = (secret: string, whole: boolean) => {
			for (let index = message.indexOf(secret); index !== -1; index = message.indexOf(secret, index + 1)) {
				const end = index + secret.length;
				if (!whole || isTokenAt(message, index, end)) ranges.push([index, end]);
			}
		};
		for (const secret of anywhere) find(secret, false);
		for (const secret of tokens) find(secret, true);
		for (const match of message.matchAll(quotedRun)) {
			const run = match[2] ?? '';
			if ([...anywhere].some((secret) => secret.includes(run))) {
				const start = match.index + 1;
				ranges.push([start, start + run.length]);
			}
		}
		if (ranges.length === 0) return message;
		let text = '';
		let offset = 0;
		for (const [start, end] of ranges.sort(([a], [b]) => a - b)) {
			if (start >= offset) text += message.slice(offset, start) + '[redacted]';
			offset = Math.max(offset, end);
		}
		return text + message.slice(offset);
	};
};
