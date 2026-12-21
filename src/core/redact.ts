export type Redact = (message: string) => string;

/**
 * Values at least this long are redacted wherever they appear. A shorter value is redacted only as a whole token, so a
 * variable set to `x` can't turn `expected` into `e[redacted]pected`.
 */
const minSubstringLength = 8;

const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/**
 * Mark ranges in the original message so overlapping secrets and short values
 * cannot expose fragments or rewrite an earlier redaction.
 */
export const createRedactor = (values: Iterable<string | undefined>): Redact => {
	const secrets = new Set<string>();
	for (const value of values) {
		if (!value) continue;
		secrets.add(value);
		secrets.add(JSON.stringify(value).slice(1, -1));
	}
	return (message) => {
		const matches: [number, number][] = [];
		for (const secret of secrets) {
			const anywhere = secret.length >= minSubstringLength;
			for (let index = message.indexOf(secret); index !== -1; index = message.indexOf(secret, index + 1)) {
				const end = index + secret.length;
				if (anywhere || (!isWordChar(message[index - 1]) && !isWordChar(message[end]))) {
					matches.push([index, end]);
				}
			}
		}
		if (!matches.length) return message;
		let text = '';
		let offset = 0;
		for (const [start, end] of matches.sort(([a], [b]) => a - b)) {
			if (start >= offset) text += message.slice(offset, start) + '[redacted]';
			offset = Math.max(offset, end);
		}
		return text + message.slice(offset);
	};
};
