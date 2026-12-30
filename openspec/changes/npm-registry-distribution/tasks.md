# Tasks

- [x] 1. Add `"publishConfig": { "access": "public" }` to `package.json` and `--npm` / `--package` / `--package-version` remote install support to `bin/install.mjs`.
- [x] 2. Add `.github/workflows/release-npm.yml` with test + version gates and `npm publish --provenance --access public`.
- [x] 3. Update `README.md`, `AGENT_SETUP.md`, and `CHANGELOG.md` with npm UI installation and `npx paperclip-a2a-adapter` usage, plus unit test for `cmdInstall --npm`.
- [x] 4. Validate OpenSpec (`--strict`), pass full test suites, configure encrypted `NPM_TOKEN` GitHub Secret, publish `paperclip-a2a-adapter@1.1.0` to npmjs.org, and verify registry + `npx` availability.
- [x] 5. Normalize `bin` path (`bin/install.mjs`, no `./`) and restore executable bit so `npm publish` emits no auto-correction warnings.
