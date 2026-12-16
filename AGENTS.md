# Fast loop

Run from the repo root. Tests use Vitest through Turbo; never call `bun test` directly.

- `bun run check:affected` runs types, lint and tests only for packages changed against `origin/main` and their dependents.
- `bun run types:affected`, `bun run lint:affected`, `bun run test:affected` run one of those.
- One package: `bunx turbo run types test --filter=@keeper.sh/calendar`.
- One test file: `cd packages/calendar && bun x --bun vitest run tests/<file>.test.ts`.
- Only tests touched by your diff, inside a package: `bun x --bun vitest run --changed=origin/main`.
- `types` and `lint` are cached by Turbo with exact inputs, so a repeat run with no edits replays instantly. Use `--force` only to bypass the cache.
- Run `bun run types && bun run lint` over everything once before pushing.
