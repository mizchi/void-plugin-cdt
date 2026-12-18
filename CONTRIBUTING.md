# Contributing

Install [mise](https://mise.jdx.dev) and [just](https://just.systems). Review `mise.toml` and trust the checkout, then run `mise install` and `just init`. This installs pinned Node.js and pnpm versions, the locked dependencies and the pre-commit secret check.

Run `just check` to compile the public types and JS, run the Node tests and scan for secrets. The integration test builds a temporary Void application twice and decompresses both variants. `just pack` lists the package contents. For changes to routing, follow the two-release test in the [README](README.md) in a real browser.

Use a focused pull request and a Conventional Commit title. Include the observed headers or bytes for changes to wire behavior. Do not attach raw browser network logs.

## Releases

The initial 0.1.0 package is published locally with npm web authentication. Its tag verifies npm integrity before creating the GitHub Release. Protect `v*` tags and register `release.yml` as the [npm trusted publisher](https://docs.npmjs.com/trusted-publishers/) for `mizchi/void-plugin-cdt` before relying on automated publishing.

For subsequent releases, update the version in `package.json` without tagging. Run `pnpm changelog` with GitHub access for contributor attribution. Review the generated entries, write a short summary in `.github/releases/vX.Y.Z.md` and commit the changes. Run `just check` and `just pack`. After CI succeeds, push the matching `vX.Y.Z` tag. Check the Actions run, npm version and GitHub Release. Never move an existing tag.
