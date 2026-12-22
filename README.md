# Paperclip Universal A2A Adapter (`a2a_agent`)

Universal [Paperclip](https://github.com/paperclipai/paperclip) external adapter for **any AI agent implementing the Agent2Agent (A2A) protocol**, built on top of the Continuum Paperclip adapter foundation.

Install this package **once** in Paperclip, then connect any number of A2A agents via CLI or Paperclip's UI — zero code changes, zero external runtime dependencies.

> **Подключаете ИИ-агента?** Просто передайте ему файл **[`AGENT_SETUP.md`](AGENT_SETUP.md)** — там готовый промпт, контракт A2A, эталонный сервер [`examples/minimal-a2a-agent.mjs`](examples/minimal-a2a-agent.mjs) и машиночитаемый CLI (`--json`) для самостоятельного разворачивания и подключения.

---

## Быстрая установка (1 команда)

### Вариант A: One-liner скрипт (Linux / macOS)

Установка адаптера в локальный Paperclip (`http://127.0.0.1:3100`):
```bash
curl -fsSL https://raw.githubusercontent.com/firemover/continuum-paperclip-adapter/main/install.sh | bash
```

Установка + автоматическое подключение вашего A2A-агента к компании Paperclip (например, `CON`):
```bash
PAPERCLIP_URL="http://127.0.0.1:3100" \
PAPERCLIP_EMAIL="you@example.com" \
PAPERCLIP_PASSWORD="your-password" \
PAPERCLIP_COMPANY="CON" \
A2A_ENDPOINT="http://127.0.0.1:18800/" \
A2A_AGENT_NAME="My A2A Agent" \
  bash install.sh
```

### Вариант B: Из клонированного репозитория (CLI)

```bash
git clone https://github.com/firemover/continuum-paperclip-adapter.git
cd continuum-paperclip-adapter

# 1. Установить (или hot-reload) адаптер a2a_agent в Paperclip
node bin/install.mjs install --paperclip http://127.0.0.1:3100

# 2. Проверить любой A2A endpoint (Agent Card, протокол, streaming, auth)
node bin/install.mjs probe http://127.0.0.1:18800/

# 3. Подключить A2A-агента к компании Paperclip
node bin/install.mjs connect \
  --paperclip http://127.0.0.1:3100 \
  --company CON \
  --endpoint http://127.0.0.1:18800/ \
  --name "My A2A Agent"

# 4. Диагностика установки
node bin/install.mjs doctor --paperclip http://127.0.0.1:3100
```
*(Для Paperclip в режиме `authenticated` передайте `--email` / `--password` или переменные окружения `PAPERCLIP_EMAIL` / `PAPERCLIP_PASSWORD`. Все команды поддерживают `--json`.)*

### Вариант C: Через UI Paperclip

1. Откройте **Settings → Adapters → Install from local directory** и укажите путь к папке репозитория.
2. Перейдите в **Agents → New Agent** и выберите **A2A Agent (Universal)** (`a2a_agent`).
3. Укажите **A2A Endpoint URL** (и при необходимости аутентификацию) → нажмите **Test Environment** → сохраните.

---

## Возможности (`a2a_agent`)

- **Настройка в UI без кода**: `getConfigSchema()` рендерит 20 полей конфигурации (подключение, auth, протокол, транспорт, сессии, безопасность) прямо в интерфейсе Paperclip.
- **Широкая совместимость с A2A**:
  - автообнаружение Agent Card (`/.well-known/agent-card.json` + fallback `/.well-known/agent.json`, либо явный `cardUrl`);
  - **A2A v0.3 JSON-RPC** (`message/send`, `message/stream`, `tasks/get`, `tasks/cancel`) и **A2A v1.0 JSON-RPC** (`SendMessage`, `SendStreamingMessage`, `GetTask`, `CancelTask`) с автоопределением и fallback;
  - **SSE-стриминг** (`message/stream`), если поддерживается пиром, с автоматическим откатом на `message/send` + `tasks/get` polling;
  - поддержка как `Task` (`artifacts`, `status.message`, `history`), так и прямых синхронных `Message`.
- **Полный жизненный цикл и все возможности Paperclip (`v0.3.0`)**:
  - **Instructions Bundle (`AGENTS.md`)** (`supportsInstructionsBundle: true`) — нативный редактор инструкций агента в UI Paperclip;
  - **Paperclip Skills Catalog** (`listSkills` / `syncSkills`, `mode: "ephemeral"`) — инъекция назначенных скиллов в каждый запуск A2A;
  - **Полный контекст компании** — карточка задачи, последние комментарии треда, документы задачи, work products, команда (`agents`), проекты (`projects`), цели (`goals`) и очередь задач при heartbeat;
  - **Paperclip Actions (`paperclipAccessMode: "actions"`, по умолчанию)** — любой A2A-агент может создавать подзадачи (`create_subtask`), писать документы (`upsert_document`), добавлять work products (`create_work_product`), менять статус/приоритет/исполнителя (`update_issue`), комментировать другие задачи (`comment_issue`) и запрашивать одобрения (`request_approval`) через ```` ```paperclip-actions ```` или A2A `DataPart` — с отображением каждого действия как `tool_call`/`tool_result` в транскрипте UI;
  - **Прямой доступ к Paperclip API + MCP (`paperclipAccessMode: "full_api"`)** — для доверенных автономных A2A-агентов (например, Ouroboros): передаёт run-scoped API-токен и `runtimeMcp` серверы для прямых вызовов любого эндпоинта Paperclip;
  - **Хук найма (`onHireApproved`)** и **отчётность токенов/стоимости (`onUsage`, `costUsd`, `model`)** для дашборда бюджетов Paperclip;
  - `issue_assigned`, `issue_commented` / `issue_mentioned` (с сохранением `contextId` через `sessionCodec`), `input-required`, отмена (`tasks/cancel`) и live-транскрипт (`ui-parser.cjs`).
- **Безопасность**:
  - JWT Paperclip (`ctx.authToken`) никогда не отправляется внешнему A2A-агенту;
  - поддержка `none`, `bearer`, `basic`, `api_key`;
  - удалённые URL требуют HTTPS (loopback HTTP разрешён; `allowInsecureRemoteHttp` только как явный dev-флаг);
  - нейтрализация `@mentions` (`@` → `＠`) по умолчанию, фильтрация `pong`/эхо/квитанций и идемпотентность комментариев по `runId`.

### Надёжная очередь comment-wake (опционально)

По умолчанию действует прежнее поведение. Для устойчивой обработки комментариев и назначений включите durable-журнал в `adapterConfig` агента `a2a_agent`:

```json
{
  "commentJournalPath": "/absolute/path/to/comment-journal.sqlite",
  "commentCutover": "2026-12-22T00:00:00Z",
  "timeoutSec": 600
}
```

Перед включением создайте журнал с будущим временем cutover: `{"op":"init","path":"/absolute/path/to/comment-journal.sqlite","cutover":"..."}` на stdin команды `python3 -B comment_journal.py`. Нужен Python 3 со стандартным `sqlite3`; файл должен находиться на локальной файловой системе и иметь права `0600`. Комментарии, созданные до `commentCutover`, помечаются как quarantined и не доставляются. Разбор зависших claims и порядок восстановления описаны в [`openspec/changes/comment-wake-safety/operator-recovery.md`](openspec/changes/comment-wake-safety/operator-recovery.md).

В режиме `sessionStrategy: issue` журнал хранит последний подтверждённый контекст вместе с завершением события; при последующих запусках он имеет приоритет над сессией Paperclip. После аварии оставшийся lock требует проверки и ручного снятия; автоматический повтор для неоднозначной отправки не выполняется. Дубликат во время обработки может завершиться ошибкой и потребовать проверки: обычная ошибка адаптера не гарантирует автоматического повтора Paperclip. Для намеренного сброса сессии необходимо согласованно очистить checkpoint и сессию Paperclip согласно инструкции восстановления. Режимы `agent` и `run` на этот checkpoint не опираются.

---

## Структура репозитория

### Универсальный A2A-адаптер и установщик
- `package.json` — манифест внешнего адаптера Paperclip и CLI (`paperclip-a2a`).
- `install.sh` — one-liner установщик для Linux/macOS.
- `bin/install.mjs` — CLI-установщик (`install`, `connect`, `probe`, `doctor`, `--json`).
- `AGENT_SETUP.md` — подробная инструкция и промпт для ИИ-агента по разворачиванию и подключению.
- `examples/minimal-a2a-agent.mjs` — минимальный эталонный A2A v0.3 JSON-RPC + SSE сервер без зависимостей.
- `index.mjs` — точка входа внешнего адаптера Paperclip.
- `a2a-adapter.mjs` — реализация `ServerAdapterModule` (`a2a_agent`).
- `a2a-client.mjs` — универсальный A2A JSON-RPC + SSE клиент.
- `ui-parser.cjs` — парсер логов транскрипта для UI Paperclip.
- `a2a-adapter.test.mjs` — автотесты универсального адаптера и CLI.

### Статический профиль Continuum (сохранён для обратной совместимости)
- `bridge.mjs`, `dispatch-state.mjs`, `peer-template/`, `peer-ark/`, `binding.json.example`, `CONTRACT.md`, `bridge.test.mjs` (68 тестов).

---

## Тесты

```bash
npm test
# или по отдельности:
node --test a2a-adapter.test.mjs
node --test bridge.test.mjs
```
