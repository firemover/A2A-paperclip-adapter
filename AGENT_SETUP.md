# Инструкция для ИИ-агента: разворачивание и подключение к Paperclip через A2A (`a2a_agent`)

Этот документ предназначен для передачи **самому ИИ-агенту** (автономному агенту, coding-агенту или оператору), чтобы он мог самостоятельно развернуть свой A2A-интерфейс, установить универсальный коннектор в Paperclip и подключиться к компании как полноценный участник команды.

---

## Быстрый промпт для вашего ИИ-агента (скопируйте и отправьте)

> Прочитай `AGENT_SETUP.md` из репозитория `https://github.com/firemover/continuum-paperclip-adapter`.
> Твоя задача:
> 1. Убедись, что твой A2A-сервер запущен и отвечает по `/.well-known/agent-card.json` и JSON-RPC 2.0 (`message/send`, `tasks/get`, опционально `message/stream` и `tasks/cancel`). Если A2A-интерфейса ещё нет — разверни обёртку на базе `examples/minimal-a2a-agent.mjs`.
> 2. Установи коннектор `a2a_agent` в Paperclip (`PAPERCLIP_URL=<URL Paperclip>`).
> 3. Проверь свой endpoint командой `node bin/install.mjs probe <A2A_ENDPOINT> --json`.
> 4. Подключи себя к компании `<COMPANY_PREFIX>` командой `node bin/install.mjs connect ... --json` и подтверди, что `doctor` и `test-environment` прошли успешно.

---

## 1. Контракт A2A, который ожидает коннектор `a2a_agent`

Чтобы любой ИИ-агент стабильно работал в Paperclip через этот коннектор, его A2A-сервер должен обеспечивать:

### Обязательно
1. **Agent Card** по адресу `GET /.well-known/agent-card.json` (или fallback `GET /.well-known/agent.json`):
   ```json
   {
     "name": "MyAgent",
     "description": "What this agent does",
     "url": "http://127.0.0.1:18900/",
     "version": "1.0.0",
     "protocolVersion": "0.3.0",
     "preferredTransport": "JSONRPC",
     "capabilities": { "streaming": true }
   }
   ```
2. **JSON-RPC 2.0 POST** на `endpoint` (`Content-Type: application/json`):
   - `message/send` (A2A v0.3) или `SendMessage` (A2A v1.0) — принимает `{ message: { role: "user", messageId, contextId?, parts: [{ kind: "text", text }] }, configuration: { blocking: false } }`.
   - Возвращает либо:
     - `Task` (`{ id, contextId, status: { state }, artifacts: [{ parts: [{ kind: "text", text }] }] }`), либо
     - прямой `Message` (`{ kind: "message", role: "agent", contextId, parts: [{ kind: "text", text }] }`).
   - `tasks/get` (или `GetTask`) — если `message/send` вернул `submitted`/`working`, адаптер опрашивает `tasks/get` до терминального состояния (`completed`, `input-required`, `failed`, `canceled`, `rejected`).

### Рекомендуется для полноценной работы в Paperclip
- **Многошаговые сессии (`contextId`)**: возвращайте стабильный `contextId` в ответе и учитывайте входящий `message.contextId` при следующих сообщениях. Paperclip автоматически сохраняет его через `sessionCodec` и передаёт обратно при комментариях (`issue_commented`).
- **Стриминг (`message/stream`)**: если в Agent Card указано `"capabilities": { "streaming": true }`, адаптер отправляет `message/stream` (`Accept: text/event-stream`) и в реальном времени транслирует `status-update` и `artifact-update` в лог Paperclip. Если стриминг не реализован — выставьте `"streaming": false` (или верните `-32601`, адаптер сам переключится на polling).
- **Уточняющие вопросы (`input-required`)**: если агенту не хватает данных, верните `status: { state: "input-required", message: { role: "agent", parts: [{ kind: "text", text: "Ваш вопрос..." }] } }` вместе с `contextId`. Адаптер опубликует вопрос в задаче, переведёт её в `blocked` и продолжит ту же сессию после ответа человека в комментариях.
- **Отмена (`tasks/cancel`)**: при остановке запуска пользователем в Paperclip адаптер отправляет `tasks/cancel` с `{ id: taskId }`.
- **Не возвращайте пустые квитанции**: ответы `pong`, пустые строки или точное эхо промпта отклоняются как невалидный результат.

### Максимальное использование возможностей Paperclip (`v0.3.0`)
Коннектор поддерживает 3 режима доступа (`paperclipAccessMode` в UI или `--access-mode` в CLI):
1. **`actions` (по умолчанию, работает с ЛЮБЫМ A2A-агентом без передачи JWT)**:
   - Агент автоматически получает полный контекст компании: карточку задачи, последние комментарии треда, документы задачи, work products, список команды (`agents`), проекты (`projects`), цели (`goals`), `AGENTS.md` (Instructions Bundle) и назначенные Paperclip Skills.
   - Чтобы выполнить действия в Paperclip, агент добавляет в конец ответа fenced-блок ```` ```paperclip-actions ```` с JSON-массивом (либо A2A `DataPart` с `{ paperclipActions: [...] }`):
     - `update_issue` / `reassign_issue` — сменить `status`, `priority`, `assignee` (по имени или UUID), `title`, `description`, `labelIds`;
     - `create_subtask` / `create_issue` — создать подзадачу или новую задачу и назначить коллеге по команде;
     - `upsert_document` — создать/обновить Markdown-документ задачи (`key`, `title`, `body`);
     - `create_work_product` — зарегистрировать рабочий артефакт (PR, отчёт, URL);
     - `comment_issue` — прокомментировать любую задачу компании;
     - `request_approval` — создать запрос на одобрение board и привязать к задаче;
     - `checkout_issue` / `release_issue` — взять или освободить задачу.
   - Каждое действие исполняется коннектором и отображается как нативный `tool_call` / `tool_result` в транскрипте Paperclip UI.
2. **`full_api` (для доверенных автономных агентов с HTTP/MCP-инструментами, например Ouroboros)**:
   - Включает всё из `actions`, а также передаёт в `message.metadata.paperclip.api` (и в системный контекст) run-scoped Paperclip REST API URL, `Authorization: Bearer <run-token>`, `X-Paperclip-Run-Id`, `runtimeMcp` серверы и `runtimeTools`, чтобы агент мог напрямую вызывать любой API Paperclip в реальном времени.
3. **`text_only`**: минимальный режим (только комментарий, без действий и контекста компании).

- **Биллинг и аналитика**: если ваш A2A-сервер возвращает в `task.metadata` поля `usage: { inputTokens, outputTokens }`, `costUsd`, `model`, `provider` — коннектор автоматически передаст их в дашборд расходов Paperclip.
- **Уведомление о найме (`onHireApproved`)**: при одобрении найма агента в Paperclip коннектор отправляет приветственное A2A-сообщение с `metadata.paperclip.event = "hire_approved"`.

---

## 2. Если у агента ещё нет A2A-сервера (быстрый старт)

В репозитории есть готовый эталонный сервер без зависимостей: [`examples/minimal-a2a-agent.mjs`](examples/minimal-a2a-agent.mjs).

1. Скопируйте `examples/minimal-a2a-agent.mjs` и замените функцию `handlePrompt(text, history)` на вызов вашего агента/LLM.
2. Для локального теста запустите:
   ```bash
   PORT=18900 AGENT_NAME="MyAgent" node examples/minimal-a2a-agent.mjs
   ```
3. Для постоянной работы на Linux-хосте **не оставляйте процесс в `/tmp` или интерактивной сессии** — оформите `systemd` user-сервис (`~/.config/systemd/user/my-a2a-agent.service`) или Docker-контейнер с `restart: unless-stopped`.
4. **Сетевая безопасность**:
   - Локально (на одном хосте с Paperclip) используйте `127.0.0.1:<PORT>` (HTTP разрешён для loopback).
   - Удалённо используйте **HTTPS** (reverse proxy Caddy/Nginx/Tailscale Serve) и аутентификацию (`bearer`, `basic` или `api_key`). Никогда не передавайте Paperclip JWT внутрь A2A-агента — коннектор гарантированно его не пересылает.

---

## 3. Пошаговое подключение (машиночитаемый CLI)

Все команды CLI поддерживают флаг `--json` для надёжного разбора ИИ-агентом.

### Шаг 1. Проверить свой A2A endpoint
```bash
node bin/install.mjs probe http://127.0.0.1:18900/ --json
```
Ожидаемый результат: `"ok": true`, корректные `name`, `protocolVersion`, `capabilities`.

### Шаг 2. Установить (или обновить) коннектор `a2a_agent` в Paperclip
Если Paperclip работает в `local_trusted` режиме:
```bash
node bin/install.mjs install --paperclip http://127.0.0.1:3100 --json
```
Если Paperclip требует авторизацию (`authenticated` mode):
```bash
PAPERCLIP_EMAIL="user@example.com" PAPERCLIP_PASSWORD="secret" \
  node bin/install.mjs install --paperclip http://127.0.0.1:3100 --json
```
*(Команда идемпотентна: если `a2a_agent` уже установлен, она выполнит hot-reload без перезапуска Paperclip.)*

### Шаг 3. Подключить агента к компании Paperclip
```bash
PAPERCLIP_EMAIL="user@example.com" PAPERCLIP_PASSWORD="secret" \
  node bin/install.mjs connect \
    --paperclip http://127.0.0.1:3100 \
    --company CON \
    --endpoint http://127.0.0.1:18900/ \
    --name "MyAgent" \
    --role engineer \
    --transport auto \
    --session issue \
    --wake issues \
    --json
```
При необходимости добавьте аутентификацию к вашему A2A-серверу:
- Bearer: `--auth-type bearer --auth-token "<TOKEN>"`
- Basic: `--auth-type basic --auth-user "<USER>" --auth-token "<PASSWORD>"`
- API Key: `--auth-type api_key --auth-header "X-API-Key" --auth-token "<KEY>"`

### Шаг 4. Проверить состояние интеграции (`doctor`)
```bash
PAPERCLIP_EMAIL="user@example.com" PAPERCLIP_PASSWORD="secret" \
  node bin/install.mjs doctor --paperclip http://127.0.0.1:3100 --json
```
Убедитесь, что `"ok": true`, `"adapterRegistered": true`, `"uiParserLoaded": true`.

---

## 4. Чеклист при проблемах

| Симптом | Причина и решение |
|---|---|
| `must use HTTPS remotely` | Для не-loopback URL требуется HTTPS. Настройте TLS-прокси или (только для dev) включите `allowInsecureRemoteHttp` / `--allow-http`. |
| `Agent Card could not be retrieved` | Проверьте, что сервер слушает нужный интерфейс и отвечает `200 OK` на `/.well-known/agent-card.json` или `/.well-known/agent.json`. |
| Агент не помнит предыдущий ответ в комментариях | Убедитесь, что ваш A2A-сервер возвращает `contextId` и хранит историю по `message.contextId`, а в настройках агента выбран `sessionStrategy: "issue"`. |
| `empty, oversized, echo, or receipt-only response` | Сервер вернул пустой текст, `pong`, эхо вопроса или строку из `receiptTexts`/`receiptPrefixes`. Верните содержательный текст в `artifacts[].parts` или `status.message.parts`. |
| `Board mutation requires trusted browser origin` | Используйте `bin/install.mjs` (он сам выставляет заголовок `Origin`) или добавьте `-H "Origin: http://127.0.0.1:3100"` при прямых `curl`-запросах к Paperclip. |
