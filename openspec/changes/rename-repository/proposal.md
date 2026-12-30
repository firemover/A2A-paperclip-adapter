## Why

The GitHub repository was renamed from `firemover/continuum-paperclip-adapter` to `firemover/A2A-paperclip-adapter` so that its name describes the product (an A2A connector for Paperclip) rather than one deployment.

## What Changes

- Point `package.json` `repository`, `homepage` and `bugs` at `https://github.com/firemover/A2A-paperclip-adapter`.
- Update clone and raw URLs in `README.md`, `AGENT_SETUP.md` and `install.sh`.
- Historical OpenSpec changes keep the old name as a record.

## Impact

- npm provenance checks that `repository.url` matches the publishing repository, so later releases need the new URL.
- GitHub redirects the old URLs, so existing clones keep working.
