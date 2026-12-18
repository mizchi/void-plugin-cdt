init:
    pnpm install --frozen-lockfile
    pnpm run hooks

check:
    pnpm check
    pnpm secrets

pack:
    npm pack --dry-run

# Start v1, stop preview with Ctrl+C, then run `just demo v2` on the same origin.
demo $version="v1":
    #!/bin/sh
    set -eu
    case "$version" in
        v1|v2) ;;
        *) echo "Usage: just demo [v1|v2]" >&2; exit 1 ;;
    esac
    pnpm build
    cd examples/public-spa
    if [ "$version" = v2 ] && [ ! -f .cdt-v1/cdt-manifest.json ]; then
        echo "Run just demo v1 first to save the previous build." >&2
        exit 1
    fi
    pnpm exec vite build --mode "$version"
    if [ "$version" = v1 ]; then
        mkdir -p .cdt-v1
        cp -R .cloudflare/output/v1/workers/default/assets/. .cdt-v1/
    fi
    exec pnpm exec vite preview --port 5200 --strictPort
