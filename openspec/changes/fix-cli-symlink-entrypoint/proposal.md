## Why

`paperclip-a2a-adapter@1.1.0` on npmjs.org installs its CLI as a symlink (`node_modules/.bin/paperclip-a2a`). The CLI's main-module guard compared `import.meta.url` with the unresolved `process.argv[1]`, so when run through `npx` or a global install it exited silently with code 0 and did nothing.

## What Changes

- Resolve `process.argv[1]` with `fs.realpathSync` before comparing it to `import.meta.url`, so the CLI runs when invoked through a symlink.
- Add a regression test that runs the CLI through a symlink.
- Release `1.1.1`.

## Impact

- `bin/install.mjs`, `a2a-adapter.test.mjs`, `package.json`, `CHANGELOG.md`.
