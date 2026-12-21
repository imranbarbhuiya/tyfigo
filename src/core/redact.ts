export type Redact = (message: string) => string;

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
			for (let index = message.indexOf(secret); index !== -1; index = message.indexOf(secret, index + 1)) {
				matches.push([index, index + secret.length]);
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
