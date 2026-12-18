#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/firemover/continuum-paperclip-adapter.git}"
INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/share/paperclip-a2a-adapter}"
PAPERCLIP_URL="${PAPERCLIP_URL:-http://127.0.0.1:3100}"
SKIP_TESTS="${SKIP_TESTS:-0}"

echo "==> Paperclip Universal A2A Adapter Installer"
echo "    Install dir:   $INSTALL_DIR"
echo "    Paperclip URL: $PAPERCLIP_URL"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js >= 20 is required but 'node' was not found in PATH." >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "ERROR: 'git' is required to clone/update the adapter repository." >&2
  exit 1
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "==> Updating existing checkout in $INSTALL_DIR..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  echo "==> Cloning adapter repository to $INSTALL_DIR..."
  mkdir -p "$(dirname "$INSTALL_DIR")"
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

if [ "$SKIP_TESTS" != "1" ]; then
  echo "==> Running self-tests..."
  (cd "$INSTALL_DIR" && node --test a2a-adapter.test.mjs)
fi

echo "==> Installing / reloading a2a_agent in Paperclip..."
INSTALL_ARGS=(install --paperclip "$PAPERCLIP_URL")
if [ -n "${PAPERCLIP_EMAIL:-}" ]; then
  INSTALL_ARGS+=(--email "$PAPERCLIP_EMAIL")
fi
if [ -n "${PAPERCLIP_PASSWORD:-}" ]; then
  INSTALL_ARGS+=(--password "$PAPERCLIP_PASSWORD")
fi

node "$INSTALL_DIR/bin/install.mjs" "${INSTALL_ARGS[@]}"

if [ -n "${A2A_ENDPOINT:-}" ]; then
  echo "==> Connecting A2A agent ($A2A_ENDPOINT)..."
  CONNECT_ARGS=(connect --paperclip "$PAPERCLIP_URL" --endpoint "$A2A_ENDPOINT")
  [ -n "${PAPERCLIP_EMAIL:-}" ] && CONNECT_ARGS+=(--email "$PAPERCLIP_EMAIL")
  [ -n "${PAPERCLIP_PASSWORD:-}" ] && CONNECT_ARGS+=(--password "$PAPERCLIP_PASSWORD")
  [ -n "${PAPERCLIP_COMPANY:-}" ] && CONNECT_ARGS+=(--company "$PAPERCLIP_COMPANY")
  [ -n "${A2A_AGENT_NAME:-}" ] && CONNECT_ARGS+=(--name "$A2A_AGENT_NAME")
  [ -n "${A2A_AUTH_TYPE:-}" ] && CONNECT_ARGS+=(--auth-type "$A2A_AUTH_TYPE")
  [ -n "${A2A_AUTH_TOKEN:-}" ] && CONNECT_ARGS+=(--auth-token "$A2A_AUTH_TOKEN")
  [ -n "${A2A_AUTH_USER:-}" ] && CONNECT_ARGS+=(--auth-user "$A2A_AUTH_USER")
  node "$INSTALL_DIR/bin/install.mjs" "${CONNECT_ARGS[@]}"
fi

echo ""
echo "==> Done! Open Paperclip -> Agents -> New Agent -> A2A Agent (Universal)."
echo "    For AI agent self-onboarding instructions, see: $INSTALL_DIR/AGENT_SETUP.md"
