import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const env = { PATH: process.env.PATH };
const cli = fileURLToPath(new URL('dist/cli.mjs', import.meta.resolve('tyfigo/package.json')));
const tyfigo = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });

// Structural: every environment, without reading .env or the environment. DATABASE_URL has no default.
assert.match(tyfigo('check'), /^ok {3}config\/app\.ts \(production\), 1 value unchecked$/mu);
// Resolved: every value, with the example .env.
assert.match(tyfigo('check', '--env-file', '.env'), /^ok {3}config\/app\.ts \(production\)$/mu);

const output = execFileSync(process.execPath, ['src/main.ts'], {
	env: { ...env, NODE_ENV: 'production' },
	encoding: 'utf8',
});

assert.deepEqual(JSON.parse(output), {
	name: 'tyfigo-node-example',
	server: { host: '0.0.0.0', port: 8080 },
	database: { url: 'postgres://localhost:5432/app', pool: { min: 1, max: 20 } },
	features: ['search', 'billing'],
});
console.log('node example: contract check and merged config ok');
