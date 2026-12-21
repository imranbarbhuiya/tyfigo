import { defineConfig } from 'tyfigo';
import { z } from 'zod';

export default defineConfig({
	file: new URL('./app.config.toml', import.meta.url),
	environments: ['development', 'test', 'production'],
	env: {
		PORT: z.coerce.number().int().positive(),
		REDIS_URL: z.url({ protocol: /^rediss?$/ }),
	},
	schema: z.object({
		name: z.string(),
		log_level: z.enum(['debug', 'info', 'warn', 'error']),
		server: z.object({ port: z.number().int().positive(), idle_timeout: z.number().int().positive() }),
		redis: z.object({ url: z.string(), ttl: z.number().int().positive() }),
	}),
});
