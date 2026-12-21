import { defineConfig } from 'tyfigo';
import { z } from 'zod';

export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	environments: ['development', 'test', 'production'],
	env: {
		PORT: z.coerce.number().int().positive(),
		DATABASE_URL: z.url({ protocol: /^postgres$/ }),
	},
	schema: z.object({
		name: z.string(),
		server: z.object({ host: z.string(), port: z.number().int().positive() }),
		database: z.object({
			url: z.string(),
			pool: z.object({ min: z.number().int(), max: z.number().int() }),
		}),
		features: z.array(z.string()),
	}),
});
