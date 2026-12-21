<div align="center">

# tyfigo

**Catch configuration mistakes before deployment.**

[![GitHub](https://img.shields.io/github/license/imranbarbhuiya/tyfigo)](https://github.com/imranbarbhuiya/tyfigo/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/tyfigo?color=crimson&logo=npm&style=flat-square)](https://www.npmjs.com/package/tyfigo)

</div>

tyfigo loads layered config files (`app.config.yaml`, then `app.production.config.yaml`, then a mounted override) with
`${PLACEHOLDERS}` filled from `.env` files and the environment. A contract file declares the environments, the environment
variables and a schema. `tyfigo check` checks every environment in CI and reports each mistake at its line in the config
file, before the app starts anywhere.

Read the documentation at [tyfigo.vercel.app](https://tyfigo.vercel.app).

## Install

Node 24 or later, or Bun.

```bash
npm i tyfigo
```

## Five minutes

```bash
npx tyfigo init
```

This writes `config/app.ts` (the contract), `config/app.config.yaml` and `config/app.production.config.yaml`. When Zod,
Valibot or ArkType is installed, the contract starts with a schema in it. Grow the schema with the config, and declare the
environment variables the files use (Effect Schema works too):

```ts
// config/app.ts
import { defineConfig } from 'tyfigo';
import { z } from 'zod';

export default defineConfig({
	file: new URL('./app.config.yaml', import.meta.url),
	environments: ['development', 'test', 'production'],
	env: {
		PORT: z.coerce.number().int().positive(),
		DATABASE_URL: z.url(),
	},
	schema: z.object({
		server: z.object({ host: z.string(), port: z.number().int().positive() }),
		database: z.object({ url: z.string(), pool: z.object({ max: z.number().int().positive() }) }),
		features: z.array(z.string()),
	}),
});
```

```yaml
# config/app.config.yaml
server:
  host: localhost
  port: ${PORT:-3000}
database:
  url: ${DATABASE_URL}
  pool:
    max: 5
features: [search]
```

```yaml
# config/app.production.config.yaml
server:
  host: 0.0.0.0
database:
  pool:
    max: twenty
features: [search, billing]
```

Check every environment, without reading any `.env` file or secret:

```txt
$ npx tyfigo check config/app.ts
ok   config/app.ts (development), 1 value unchecked
ok   config/app.ts (test), 1 value unchecked
config/app.production.config.yaml:5:10 [schema] database.pool.max: Invalid input: expected number, received string
fail config/app.ts (production): 1 problem, 1 value unchecked
Unchecked values come from environment variables without a default. Check them with --dotenv or --process-env.
```

`DATABASE_URL` has no default, so it stays unchecked until you pass `--dotenv .env` or `--process-env`. The exit code is 0
when clean, 1 on problems and 2 on usage errors. A schema that throws on the unchecked values makes the result `incomplete`,
which also exits 1 unless you pass `--allow-incomplete`.

Load the config in your app:

```ts
import contract from '../config/app.ts';

const config = await contract.load();
config.server.port; // number
```

`load()` picks the environment from `APP_ENV`, then `NODE_ENV`, merges the layers, decodes `${PORT}` through its schema,
validates the result and returns it deep-frozen. `loadSync()` does the same synchronously.

## Upgrade: type checking inside the config files

With TypeScript 7.1, tyfigo's content mapper types config imports and checks every layer against the contract in `tsc`
and the editor:

```bash
npm i -D typescript@^7.1.2
```

```jsonc
// tsconfig.json, next to your compilerOptions
{
	"contentMappers": [
		{ "package": "tyfigo", "options": { "contracts": { "config/app.config.yaml": "config/app.ts" } } },
	],
	"include": ["src", "config"],
}
```

```txt
$ npx tsc --noEmit --runExternalCode
config/app.production.config.yaml(5,5): error TS2322: Type 'string' is not assignable to type 'number'.
```

`bun check --no-script --runExternalCode` reports the same errors. See
[Type checking](https://tyfigo.vercel.app/docs/type-checking) and [Editor setup](https://tyfigo.vercel.app/docs/editor-setup).

The mapper follows the contract map for inherited tsconfigs. A dotted base such as `my.app.config.yaml` can be used by its
contract and its layers, but only `contract.load()` can load it, so tsc reports any use of its default export:
`Property 'port' does not exist on type 'unique symbol'`.
Use the contract's named type only for type-only layer checks. A dotted base's default export is a sentinel and cannot be used as
the loaded configuration value.

## Why tyfigo

|                                        | tyfigo                             | Motherload                | node-config             | c12                        | t3-env                                         |
| -------------------------------------- | ---------------------------------- | ------------------------- | ----------------------- | -------------------------- | ---------------------------------------------- |
| What it is                             | Layered app config with a CI check | Static data-file importer | Layered app config      | Layered config loader      | Environment variable validation                |
| Layered files per environment          | Yes, plus a mounted directory      | No                        | Yes                     | Yes                        | No                                             |
| Schema validation at run time          | Standard Schema or Effect Schema   | No                        | No                      | Standard Schema            | Environment variables only; never reads `.env` |
| tsc errors at the line in YAML or TOML | Yes, checked against the schema    | Types the data `as const` | No                      | No                         | No                                             |
| Checks every environment in CI         | `tyfigo check`                     | No                        | No                      | No                         | No                                             |
| Reading a value                        | Typed object                       | Typed object              | `config.get('db.host')` | Object from `loadConfig()` | Typed object                                   |

## Deployment

Bake the config files into the image and mount per-deployment overrides at run time:

```bash
docker run -e APP_ENV=production -e TYFIGO_CONFIG_DIR=/etc/app -v ./prod-config:/etc/app:ro my-app
```

With `TYFIGO_CONFIG_DIR=/etc/app`, tyfigo applies `/etc/app/app.config.yaml` and then `/etc/app/app.production.config.yaml`
over the packaged layers, when the config loads. Local layers (`app.local.config.yaml`) apply only in development and never
in CI. See [Deploy](https://tyfigo.vercel.app/docs/deploy).

## Testing

`load()` takes the environment, variables and overrides as options, and never reads or writes `process.env` when you pass
`env`:

```ts
const config = await contract.load({
	environment: 'test',
	env: { DATABASE_URL: 'postgres://localhost/test' },
	envFiles: false,
	overrides: { server: { port: 4000 } },
});
```

## Security

- Problems name variables, never their values. Schema messages, errors a schema throws, `tyfigo check` and
  `tyfigo explain --show-values` replace environment values with `[redacted]`: values of 8 or more characters anywhere
  (also lowercased, uppercased, trimmed, or as a quoted slice of 6 or more characters), values of 4 to 7 characters as whole
  tokens, and whole strings a set variable was substituted into. Values of 3 or fewer characters, booleans and plain integers of
  up to 7 characters, plus defaults, are never treated as secrets, so give secrets at least 8 characters. Other transforms can't be tracked. A thrown
  schema error is replaced by a new `Error` without `input`, `cause` or other properties. See
  [Redaction](https://tyfigo.vercel.app/docs/errors#redaction).
- Keys named `__proto__`, `constructor` or `prototype` are rejected in every format.
- Cyclic YAML aliases are rejected, and a file may use at most 100 aliases.
- Config and `.env` files larger than 1 MiB, and values nested deeper than 64 levels, are rejected.
- Environment names must match `/^[A-Za-z0-9][A-Za-z0-9_-]*$/`, so `APP_ENV=../../etc` can't pick a file outside the config
  directory, and `local` is reserved for the local layers.

## Formats and integrations

YAML, TOML, JSONC, JSON5, INI, `.properties` and XML, as `*.config.<ext>` files or in a `.config/` folder. Direct imports
(`import config from './app.config.yaml'`) work in Node (`--import tyfigo/register`), Bun, nub, Jest, Vite, Next.js, esbuild,
Rollup, Rolldown, webpack, Rspack and Rsbuild. `tyfigo/effect` is an [Effect](https://effect.website) adapter. See the
[docs](https://tyfigo.vercel.app/docs) and the [examples](https://github.com/imranbarbhuiya/tyfigo/tree/main/examples).

## Buy me some doughnuts

If you want to support me by donating, you can do so by using any of the following methods. Thank you very much in advance!

<a href="https://github.com/sponsors/imranbarbhuiya" target="_blank"><img src="https://img.shields.io/static/v1?label=Sponsor&message=%E2%9D%A4&logo=GitHub&color=%23fe8e86" alt="Buy Me A Coffee" height="41" width="174"></a>
<a href="https://www.buymeacoffee.com/parbez" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/default-orange.png" alt="Buy Me A Coffee" height="41" width="174"></a>
<a href='https://ko-fi.com/Y8Y1CBIJH' target='_blank'><img height='36' style='border:0px;height:36px;' src='https://cdn.ko-fi.com/cdn/kofi4.png?v=3' border='0' alt='Buy Me a Coffee at ko-fi.com' /></a>

## Contributors ✨

Thanks goes to these wonderful people:

<a href="https://github.com/imranbarbhuiya/tyfigo/graphs/contributors">
    <img src="https://contrib.rocks/image?repo=imranbarbhuiya/tyfigo" />
</a>
