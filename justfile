init:
    pnpm install --frozen-lockfile
    pnpm run hooks

check:
    pnpm check
    pnpm secrets

pack:
    npm pack --dry-run
