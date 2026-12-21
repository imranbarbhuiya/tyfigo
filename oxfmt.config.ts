import config from '@imranbarbhuiya/oxc-config/oxfmt';
import { defineConfig } from 'oxfmt';

export default defineConfig({
	...config,
	// bun fmt ignores .editorconfig's indent_size, so set the tab width each file type is measured with. Markdown stays at 2,
	// so YAML code blocks indent like .yaml files.
	tabWidth: 2,
	overrides: [{ files: ['*.js', '*.ts', '*.mjs', '*.mts', '*.cjs', '*.cts'], options: { tabWidth: 4 } }],
	ignorePatterns: [...config.ignorePatterns, 'dist', 'coverage', 'CHANGELOG.md'],
});
