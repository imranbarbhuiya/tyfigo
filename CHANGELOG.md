# Changelog
All notable changes to this project will be documented in this file.

# [0.3.0](https://github.com/imranbarbhuiya/tyfigo/compare/v0.2.1...v0.3.0) - (2026-12-21)

## 🚀 Features

- Contracts, CLI and an Effect-free core on TypeScript 7.1 (#23) ([e9691e5](https://github.com/imranbarbhuiya/tyfigo/commit/e9691e53db0074712dcbe9302989a51428c2e1cf))
  - 💥 **BREAKING CHANGE:** `effect` is now an optional peer dependency, used only by `tyfigo/effect`.
  - 💥 **BREAKING CHANGE:** The `configSource` symbol is removed; use `getConfigSource()`.
  - 💥 **BREAKING CHANGE:** `withTyfigo` no longer takes `local`, and type checks only when content mappers are configured.
  - 💥 **BREAKING CHANGE:** `.env` files load in Next.js order, and `.env.local` is skipped in `test`.
  - 💥 **BREAKING CHANGE:** `APP_ENV` wins over `NODE_ENV`, `local` is not a valid environment name, and local layers apply only in development outside CI.
  - 💥 **BREAKING CHANGE:** Importing a base file whose name has dots at runtime needs a contract.
  - 💥 **BREAKING CHANGE:** The CLI flag is `--dotenv`.
  - 💥 **BREAKING CHANGE:** Schema errors are thrown as new `ConfigError`s, and Effect defects become `ConfigError`.
  - 💥 **BREAKING CHANGE:** Files over 1 MiB and nesting deeper than 64 levels are rejected.
  - 💥 **BREAKING CHANGE:** Generated modules export `TyfigoBase`, and `check --format json` adds an `incomplete` field.

# [0.2.1](https://github.com/imranbarbhuiya/tyfigo/compare/v0.2.0...v0.2.1) - (2026-11-01)

## 🐛 Bug Fixes

- **vite:** Serve config in dev when a layer or .env file is missing (#20) ([e6cc589](https://github.com/imranbarbhuiya/tyfigo/commit/e6cc58966968e07531c95fc6dba0c96c18253246))

# [0.2.0](https://github.com/imranbarbhuiya/tyfigo/compare/v0.1.0...v0.2.0) - (2026-10-29)

## 🐛 Bug Fixes

- Pick a server bundle's environment when it starts (#17) ([ce8c251](https://github.com/imranbarbhuiya/tyfigo/commit/ce8c2515b46a7371198be048eda3ec9a397de5c4))

## 🚀 Features

- Support config files in a .config directory (#18) ([3197dcf](https://github.com/imranbarbhuiya/tyfigo/commit/3197dcf1738b0fd373719e433de90b643b7b4e43))

# [0.1.0]
(https://github.com/imranbarbhuiya/tyfigo/tree/v0.1.0) - (2026-10-29)

## 🐛 Bug Fixes

- Release fixes for browser builds, packaging and docs (#15) ([ffecb89](https://github.com/imranbarbhuiya/tyfigo/commit/ffecb8925f7c739ef0d07ac894e294de80888f62))
- Type whole-value placeholders as they resolve (#13) ([80376eb](https://github.com/imranbarbhuiya/tyfigo/commit/80376eb1530df4477e3d025b1c2fc5c0e70aeafc))

## 🚀 Features

- **site:** Add the docs site (#12) ([bc84ec3](https://github.com/imranbarbhuiya/tyfigo/commit/bc84ec3670b7459c48113d361800c71a91474c9b))
- Add example projects per target and run them in CI (#10) ([5a19ea7](https://github.com/imranbarbhuiya/tyfigo/commit/5a19ea7d0896823144b3741580af7fc2a8797ad0))
- Add INI, .properties and XML config formats (#11) ([8e5087f](https://github.com/imranbarbhuiya/tyfigo/commit/8e5087f65b49584dacf7b5fffcc2875d1c9bc96d))
- Bundler plugins, Next.js and Jest support (#9) ([ddcaab3](https://github.com/imranbarbhuiya/tyfigo/commit/ddcaab3bae209051b80c46a018bae4fb24b08bad))
- Add Node register hooks and Bun preload plugin (#7) ([d3c2bea](https://github.com/imranbarbhuiya/tyfigo/commit/d3c2bea5c8e97952975eef672886bae9fba80140))
- **mapper:** Content mapper process for tsc (#8) ([f085cb0](https://github.com/imranbarbhuiya/tyfigo/commit/f085cb05595a7efeef8986fe3579c88c49ee3343))
- Add Effect API with ConfigError, layers and ConfigProvider (#6) ([7724697](https://github.com/imranbarbhuiya/tyfigo/commit/77246973f1ca3bdadc24356d4f52dac107b23519))
- Add loadConfig and loadEnv with Standard Schema and Effect Schema (#4) ([d1e2fdf](https://github.com/imranbarbhuiya/tyfigo/commit/d1e2fdffc9360cb9fa4ae16bd95d58c4748e7a90))
- Runtime module generation for config imports (#3) ([398bcc7](https://github.com/imranbarbhuiya/tyfigo/commit/398bcc7c6edacc7cbb33a26cf4a709fd6f10f21f))
- Generate typed modules for config files (#5) ([b04f3f3](https://github.com/imranbarbhuiya/tyfigo/commit/b04f3f305b84bf9c394f7fec3219b72720dc516f))
- Core config parsing, layering, env and placeholders (#2) ([4294ee4](https://github.com/imranbarbhuiya/tyfigo/commit/4294ee49e8352a987075d6beecaef51bd6ae353b))

