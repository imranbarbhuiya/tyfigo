export const usage = `Usage: tyfigo <command> [options]

Commands:
  check [contract...]           Check every environment of each contract
    --env <name>                Check only this environment (repeatable)
    --dotenv <path>             Resolve variables from this file (repeatable)
    --process-env               Resolve variables from the process environment
    --allow-incomplete          Exit 0 when the schema throws on unchecked values
    --format text|json          Output format (default: text)

  explain <path> [contract...]  Show which file sets a value, and what it overrides
    --env <name>                The environment (default: APP_ENV, then NODE_ENV)
    --show-values               Print the value; secrets stay [redacted]

  env example [contract...]     Print a NAME= line for every declared environment variable

  init                          Create a contract and config files
    --format yaml|toml|jsonc    Config format (default: yaml)
    --dir <path>                Directory to create them in (default: config)
    --schema zod|valibot|arktype|none
                                Schema library (default: the first one installed)

Without --dotenv or --process-env, check is structural: it reads no .env file and no
environment, substitutes \${NAME:-default} defaults and leaves other values unchecked.
If the schema throws on the partial config, the result is incomplete and check exits 1.

Without contract paths, contracts come from contentMappers[].options.contracts in
./tsconfig.json.

Exit codes: 0 no problems, 1 problems found, 2 usage error.
`;
