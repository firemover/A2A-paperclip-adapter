# Design: Public npm Distribution & Remote CLI Install

## Decisions
1. **Remote npm install flag (`--npm`)**: When `--npm` is passed to `cmdInstall` (or forwarded by `cmdConnect`), call `POST /api/adapters/install` with `{ packageName: args.package || "paperclip-a2a-adapter", isLocalPath: false }` when the adapter is not yet loaded (or reload when already loaded unless `--package` / `--package-version` requests an explicit install). Default local-directory behavior remains unchanged when `--npm` is omitted.
2. **Signed provenance publishing**: Configure `.github/workflows/release-npm.yml` with `id-token: write` permission and `npm publish --provenance --access public` gated on full Python + Node tests and `package.json` tag version alignment.
