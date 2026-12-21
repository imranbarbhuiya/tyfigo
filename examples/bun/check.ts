import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const env = { PATH: process.env.PATH };
const cli = fileURLToPath(new URL('dist/cli.mjs', import.meta.resolve('tyfigo/package.json')));
const tyfigo = (...args: string[]) => execFileSync('bun', [cli, ...args], { env, encoding: 'utf8' });

// Structural: every environment, without reading .env or the environment. REDIS_URL has no default.
assert.match(tyfigo('check', 'config/app.ts'), /^ok {3}config\/app\.ts \(production\), 1 value unchecked$/mu);
// Resolved: every value, with the example .env.
assert.match(tyfigo('check', 'config/app.ts', '--env-file', '.env'), /^ok {3}config\/app\.ts \(production\)$/mu);

const output = execFileSync('bun', ['src/main.ts'], {
	env: { ...env, APP_ENV: 'production', NODE_ENV: 'test' },
	encoding: 'utf8',
});

assert.deepEqual(JSON.parse(output), {
	config: {
		name: 'tyfigo-bun-example',
		log_level: 'warn',
		server: { port: 8080, idle_timeout: 30 },
		redis: { url: 'redis://localhost:6379', ttl: 3600 },
	},
	listen: { port: 8080, idleTimeout: 30 },
});
console.log('bun example: contract check and merged config ok');
