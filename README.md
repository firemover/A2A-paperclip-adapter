# Paperclip Universal A2A Connector (`paperclip-a2a-adapter` v1.1.0)

[![npm version](https://img.shields.io/npm/v/paperclip-a2a-adapter.svg)](https://www.npmjs.com/package/paperclip-a2a-adapter)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20.0.0-339933.svg)](package.json)
[![Protocol: A2A v0.3 & v1.0.1](https://img.shields.io/badge/Protocol-A2A%20v0.3%20%7C%20v1.0.1-6f42c1.svg)](AGENT_SETUP.md)

Production-grade external adapter (`a2a_agent`) and SRE CLI (`paperclip-a2a`) connecting **[Paperclip](https://github.com/paperclipai/paperclip)** to **any AI agent implementing the Agent2Agent (A2A) protocol** — with zero third-party npm runtime dependencies, multi-turn `contextId` sessions, verified sender attribution, structured Paperclip actions, and an optional crash-safe SQLite durable comment queue.

> **Подключаете ИИ-агента?** Передайте ему **[`AGENT_SETUP.md`](AGENT_SETUP.md)** — готовый промпт, контракт A2A, эталонный сервер [`examples/minimal-a2a-agent.mjs`](examples/minimal-a2a-agent.mjs) и машиночитаемый CLI (`--json`) для самостоятельного разворачивания.  
> **Разворачиваете в продакшен?** См. **[`OPERATIONS.md`](OPERATIONS.md)** (SRE runbook, `systemd`, durable queue, reconciliation) и **[`SECURITY.md`](SECURITY.md)** (модель угроз и изоляция токенов).

---

## Архитектура / Architecture

```mermaid
flowchart LR
  subgraph Paperclip["Paperclip Control Plane"]
    UI["Board UI & Issues"]
    HB["Heartbeat & Run Engine"]
    API["Run-Scoped REST API & MCP"]
  end

  subgraph Connector["paperclip-a2a-adapter (v1.0.0)"]
    AD["a2a_agent Adapter\n(27 UI Config Fields)"]
    BR["Paperclip Bridge\n(Context, Source Attribution, Actions)"]
    DJ["Durable SQLite Journal\n(Optional Single-Lock Queue)"]
    RW["Recovery Coordinator\n(paperclip-a2a recovery-worker)"]
    CL["A2A Client\n(v0.3/v1.0 JSON-RPC + SSE + Retries)"]
  end

  subgraph Peer["Any External A2A Agent"]
    CARD["/.well-known/agent-card.json"]
    RPC["JSON-RPC 2.0 + SSE Stream"]
  end

  UI --> HB --> AD
  AD <--> DJ
  RW -.->|"scans pending work"| DJ
  RW -.->|"POST /agents/:id/wakeup"| HB
  AD --> BR <-->|"run-scoped JWT stays local"| API
  AD --> CL --> CARD
  CL <-->|"Bearer / Basic / API-Key over HTTPS"| RPC
```

---

## Быстрая установка / Quick Start

### 1. Из npm в 1 клик через UI Paperclip (без SSH и `git clone`)

1. Откройте в Paperclip **Settings → Adapters → Install from npm**.
2. Введите имя пакета **`paperclip-a2a-adapter`** и нажмите **Install**.
3. Перейдите в **Agents → New Agent** → выберите **A2A Agent (Universal)** (`a2a_agent`), укажите **A2A Endpoint URL** → **Test Environment** → **Save**.

Или установите и подключите агента с любой машины через **`npx`** (без клонирования репозитория):

```bash
# Установить адаптер из npm в локальный или удалённый Paperclip
PAPERCLIP_EMAIL="admin@example.com" PAPERCLIP_PASSWORD="your-password" \
  npx paperclip-a2a-adapter install --npm --paperclip http://127.0.0.1:3100 --json

# Проверить и подключить вашего A2A-агента к компании
PAPERCLIP_EMAIL="admin@example.com" PAPERCLIP_PASSWORD="your-password" \
  npx paperclip-a2a-adapter connect \
    --npm \
    --paperclip http://127.0.0.1:3100 \
    --company CON \
    --endpoint http://127.0.0.1:18800/ \
    --name "My A2A Agent" \
    --json
```

### 2. One-liner скрипт из GitHub (Linux / macOS)

```bash
curl -fsSL https://raw.githubusercontent.com/firemover/continuum-paperclip-adapter/main/install.sh | bash
```

Установка адаптера + автоматическое подключение вашего A2A-агента к компании Paperclip:

```bash
PAPERCLIP_URL="http://127.0.0.1:3100" \
PAPERCLIP_EMAIL="admin@example.com" \
PAPERCLIP_PASSWORD="your-password" \
PAPERCLIP_COMPANY="CON" \
A2A_ENDPOINT="http://127.0.0.1:18800/" \
A2A_AGENT_NAME="My A2A Agent" \
  bash install.sh
```

### 3. Из локального клона репозитория (`paperclip-a2a` / `node bin/install.mjs`)

```bash
git clone https://github.com/firemover/continuum-paperclip-adapter.git
cd continuum-paperclip-adapter

# 1. Установить или hot-reload адаптер без перезапуска Paperclip
node bin/install.mjs install --paperclip http://127.0.0.1:3100 --json

# 2. Проверить A2A Agent Card, версию протокола, SSE и схемы авторизации
node bin/install.mjs probe http://127.0.0.1:18800/ --json

# 3. Подключить (или безопасно обновить) A2A-агента в компании Paperclip
node bin/install.mjs connect \
  --paperclip http://127.0.0.1:3100 \
  --company CON \
  --endpoint http://127.0.0.1:18800/ \
  --name "My A2A Agent" \
  --access-mode actions \
  --json

# 4. Полная диагностика адаптера и всех A2A-агентов компании
node bin/install.mjs doctor --paperclip http://127.0.0.1:3100 --company CON --json
```

### 4. Из локальной папки через веб-интерфейс Paperclip

1. Откройте **Settings → Adapters → Install from local directory** и укажите путь к каталогу репозитория.
2. Откройте **Agents → New Agent** и выберите **A2A Agent (Universal)** (`a2a_agent`).
3. Заполните **A2A Endpoint URL** (и при необходимости аутентификацию) → нажмите **Test Environment** → сохраните.

---

## Ключевые возможности (`v1.1.0`)

| Категория | Что реализовано |
|---|---|
| **Протоколы A2A (`v0.3` & `v1.0.1`)** | Автообнаружение `/.well-known/agent-card.json` и `/.well-known/agent.json`, `supportedInterfaces` (`protocolBinding: "JSONRPC"`, `tenant`, выбор same-origin пути с изоляцией credentials), **A2A v1.0.1** (`A2A-Version: 1.0`, `ROLE_USER`/`ROLE_AGENT`, `returnImmediately: true`, `SendMessage`, `SendStreamingMessage`, `GetTask`, `CancelTask`, oneof `{ task \| message \| statusUpdate \| artifactUpdate }`) и **A2A v0.3** (`message/send`, `message/stream`, `tasks/get`, `tasks/cancel`) без скрытого кросс-версионного повтора. |
| **Транспорт и устойчивость** | Real-time **SSE streaming** с автофоллбэком на polling; автоматический retry с экспоненциальным backoff для идемпотентных чтений (`discoverAgentCard`, `tasks/get`) при `429`/`502`/`503`/`504` и сетевых сбоях без риска дублирования `message/send`. |
| **Верифицированное авторство (`Source Attribution`)** | На каждом ходу (включая follow-up комментарии в существующем `contextId`) передаёт `issue_creator` и `comment_author` (`id`, `name`, `role`, `type`) из `/api/companies/:id/user-directory` в контексте и в `message.metadata.paperclip.attribution` без утечки email. |
| **Все функции Paperclip** | `AGENTS.md` Instructions Bundle, каталог Paperclip Skills (`listSkills`/`syncSkills`), полный контекст компании (задача, тред, документы, work products, команда, проекты, цели), `paperclip-actions` (`update_issue`, `create_subtask`, `upsert_document`, `create_work_product`, `comment_issue`, `request_approval`), `onHireApproved` и биллинг (`onUsage` / `costUsd`). |
| **3 уровня доверия** | `text_only` (только текст), `actions` (по умолчанию — действия через коннектор, JWT остаётся локально), `full_api` (прямой run-scoped REST API + `runtimeMcp` для доверенных агентов). |
| **Durable SQLite Queue** | Опциональная локальная очередь (`comment_journal.py` + `recovery-worker.mjs`) сериализует конкурирующие комментарии и назначения под одним issue-lock с lease, защитой от TOCTOU-правок комментариев и строгой защитой от повторного выполнения отправленных задач. |
| **Совместимость с Paperclip `v2026.1207.0+`** | Корректная обработка `operator_interrupted` (bounded `tasks/cancel`), метаданные `executionRecovery` для автоматического перезапуска pre-dispatch отмен и автофоллбэк `in_review → done` при `HTTP 422 invalid_issue_disposition`. |

---

## Справочник CLI (`paperclip-a2a`)

Все команды поддерживают `--json` для автоматизации и ИИ-агентов:

```bash
paperclip-a2a --version [--json]
paperclip-a2a install [--paperclip <url>] [--path <dir>] [--json]
paperclip-a2a probe <endpoint> [--auth-type bearer|basic|api_key --auth-token <secret>] [--json]
paperclip-a2a connect --company <prefix|id> --endpoint <url> [--name <name>] [--access-mode actions|full_api|text_only] [--json]
paperclip-a2a list-agents --company <prefix|id> [--json]
paperclip-a2a doctor [--company <prefix|id>] [--json]

# Управление durable SQLite-журналом и systemd recovery-координатором:
paperclip-a2a init-journal --path <abs-sqlite-path> --cutover <ISO-8601-with-tz> [--json]
paperclip-a2a journal-status --path <abs-sqlite-path> --cutover <ISO-8601> [--company-id <u1> --agent-id <u2> --issue-id <u3>] [--json]
paperclip-a2a journal-resolve --path <db> --cutover <iso> --company-id <u1> --agent-id <u2> --issue-id <u3> --kind comment --event-id <c-uuid> --from claimed --to pending|completed [--json]
paperclip-a2a journal-unlock --path <db> --cutover <iso> --company-id <u1> --agent-id <u2> --issue-id <u3> --token <lock-token> [--json]
paperclip-a2a journal-clear-session --path <db> --cutover <iso> --company-id <u1> --agent-id <u2> --issue-id <u3> [--json]
paperclip-a2a systemd-unit --company-id <u1> --agent-id <u2> --path <db> --cutover <iso> --token-file <token-path> [--system] [--json]
paperclip-a2a recovery-worker --company-id <u1> --agent-id <u2> --path <db> --cutover <iso> --token-file <token-path>
```

---

## Документация проекта

- **[`AGENT_SETUP.md`](AGENT_SETUP.md)** — руководство и готовый промпт для самостоятельного подключения ИИ-агента.
- **[`OPERATIONS.md`](OPERATIONS.md)** — продакшен-эксплуатация, расчёт таймаутов/lease, настройка `systemd` и регламент reconciliation.
- **[`SECURITY.md`](SECURITY.md)** — архитектура безопасности, уровни изоляции и политика раскрытия уязвимостей.
- **[`CHANGELOG.md`](CHANGELOG.md)** — история релизов (`v0.1.0` – `v1.0.0`).
- **[`CONTRACT.md`](CONTRACT.md)** — контракт обратной совместимости со статическим профилем Continuum (`bridge.mjs`).

---

## Разработка и тесты

```bash
# Все Node.js тесты (адаптер, durable-очередь, recovery-worker, Continuum bridge)
npm test

# Python SQLite durable journal тесты
npm run test:journal

# Полный проверочный контур + аудит npm-пакета
npm run test:all
npm run pack:check
```

## Лицензия

[MIT License](LICENSE)
