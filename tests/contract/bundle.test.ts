import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { expect, it } from 'vitest';

import { processEnv } from '../../src/core/env.ts';
import { makeProject } from '../helpers.ts';

const tyfigo = fileURLToPath(new URL('../../src/index.ts', import.meta.url));

it('names the path a bundled contract looked for and how to supply its config', async () => {
	const root = await makeProject({
		'package.json': '{ "type": "module" }',
		'config/app.ts': `import { defineConfig } from ${JSON.stringify(tyfigo)};\nexport default defineConfig({ file: new URL('./app.config.yaml', import.meta.url) });\n`,
		'config/app.config.yaml': 'port: 3000\n',
		'src/main.ts': "import contract from '../config/app.ts';\nconsole.log(JSON.stringify(contract.loadSync()));\n",
	});
	await build({
		entryPoints: [join(root, 'src/main.ts')],
		bundle: true,
		platform: 'node',
		format: 'esm',
		mainFields: ['module', 'main'],
		outfile: join(root, 'dist/main.mjs'),
		banner: {
			js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
		},
		logLevel: 'silent',
	});
	const start = (env: Record<string, string> = {}) => {
		// Next.js types NODE_ENV as always set, but the app must also start without it.
		const childEnv: Record<string, string | undefined> = { PATH: processEnv().PATH, ...env };
		return spawnSync(process.execPath, ['dist/main.mjs'], {
			cwd: root,
			env: childEnv as NodeJS.ProcessEnv,
			encoding: 'utf8',
		});
	};

	const missing = start();
	expect(missing.status).toBe(1);
	expect(missing.stderr).toContain(
		`Cannot find ${join(realpathSync(root), 'dist/app.config.yaml')}. Copy the config files there, for example next to a bundled app, or set TYFIGO_CONFIG_DIR to the directory that has app.config.yaml. (file-not-found)`,
	);

	const mounted = start({ TYFIGO_CONFIG_DIR: join(root, 'config') });
	expect(mounted.stderr).toBe('');
	expect(mounted.stdout).toBe('{"port":3000}\n');
});
