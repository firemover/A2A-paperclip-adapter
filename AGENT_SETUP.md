# Инструкция для ИИ-агента: разворачивание и подключение к Paperclip через A2A (`a2a_agent` v1.0.0)

Этот документ предназначен для передачи **самому ИИ-агенту** (автономному агенту, coding-агенту или SRE-оператору), чтобы он мог самостоятельно развернуть свой A2A-интерфейс, установить универсальный коннектор в Paperclip и подключиться к компании как полноценный участник команды.

---

## Быстрый промпт для вашего ИИ-агента (скопируйте и отправьте)

> Прочитай `AGENT_SETUP.md` пакета `paperclip-a2a-adapter` (`https://github.com/firemover/continuum-paperclip-adapter`).
> Твоя задача:
> 1. Убедись, что твой A2A-сервер запущен и отвечает по `/.well-known/agent-card.json` и JSON-RPC 2.0 (`SendMessage`/`GetTask` для A2A v1.0.1 или `message/send`/`tasks/get` для v0.3). Если A2A-интерфейса ещё нет — разверни обёртку на базе `examples/minimal-a2a-agent.mjs`.
> 2. Установи коннектор `a2a_agent` в Paperclip командой `npx paperclip-a2a-adapter install --npm --paperclip <URL Paperclip> --json` (или в UI: **Settings → Adapters → Install from npm → `paperclip-a2a-adapter`**).
> 3. Проверь свой endpoint командой `npx paperclip-a2a-adapter probe <A2A_ENDPOINT> --json`.
> 4. Подключи себя к компании `<COMPANY_PREFIX>` командой `npx paperclip-a2a-adapter connect --npm ... --json` и подтверди, что `npx paperclip-a2a-adapter doctor --company <COMPANY_PREFIX> --json` вернул `"ok": true`.

---

## 1. Контракт A2A, который ожидает коннектор `a2a_agent`

### Обязательно
1. **Agent Card** по адресу `GET /.well-known/agent-card.json` (или fallback `GET /.well-known/agent.json`):
   - **A2A v1.0.1 (рекомендуется)**:
     ```json
     {
       "name": "MyAgent",
       "description": "What this agent does",
       "version": "1.1.0",
       "supportedInterfaces": [
         { "url": "http://127.0.0.1:18900/", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" }
       ],
       "capabilities": { "streaming": true }
     }
     ```
   - **A2A v0.3.0 (обратная совместимость)**: `url`, `protocolVersion: "0.3.0"`, `preferredTransport: "JSONRPC"`.
2. **JSON-RPC 2.0 POST** на `endpoint` (или same-origin путь из `supportedInterfaces[].url`):
   - **В режиме A2A v1.0.1**: заголовок `A2A-Version: 1.0`, методы `SendMessage`, `SendStreamingMessage`, `GetTask`, `CancelTask`, запрос `{ tenant?, message: { role: "ROLE_USER", messageId, contextId?, parts: [{ text }] }, configuration: { returnImmediately: true } }`, ответ `SendMessage` в oneof-обёртке `{ task: Task }` или `{ message: { role: "ROLE_AGENT", parts: [{ text }] } }`, ответ `GetTask`/`CancelTask` — чистый объект `Task` (`TASK_STATE_WORKING`, `TASK_STATE_COMPLETED`, `TASK_STATE_INPUT_REQUIRED`, `TASK_STATE_CANCELED` и т.д.).
   - **В режиме A2A v0.3**: методы `message/send`, `message/stream`, `tasks/get`, `tasks/cancel`, запрос `{ message: { role: "user", messageId, contextId?, parts: [{ kind: "text", text }] }, configuration: { blocking: false } }`.
   - Коннектор **не делает скрытый повтор v1.0 → v0.3** при `-32601` (чтобы избежать двойного выполнения), а учётные данные (`authHeaders`) никогда не отправляются на другой origin, даже если он указан в `supportedInterfaces[].url`.

### Авторство задач и комментариев (`Source Attribution`)
На **каждом** ходу (включая последующие комментарии в существующем `contextId`) коннектор передаёт достоверные данные об отправителе из Paperclip в двух местах:
1. В начале текстового промпта — блок `## Source Attribution (Paperclip)`:
   ```json
   {
     "issue": "CON-18",
     "issue_id": "00000000-0000-4000-8000-000000000018",
     "issue_title": "Deploy service",
     "issue_creator": { "type": "user", "id": "user-uuid", "name": "Alex Operator", "role": "owner" },
     "comment_id": "comment-uuid",
     "comment_author": { "type": "user", "id": "user-uuid", "name": "Alex Operator", "role": "owner" }
   }
   ```
2. В структурированных метаданных A2A-сообщения: `message.metadata.paperclip.attribution`.

> Используйте устойчивый `comment_author.id` (и `issue_creator.id`), а не текстовые подписи в комментарии, чтобы проверять полномочия автора запроса.

### Рекомендуется для полноценной работы в Paperclip
- **Многошаговые сессии (`contextId`)**: возвращайте стабильный `contextId` и храните историю диалога по `message.contextId`.
- **Стриминг (`message/stream`)**: при `"streaming": true` отправляйте регулярные `status-update` события во время долгих задач, чтобы пользователь видел живой прогресс в UI Paperclip.
- **Уточняющие вопросы (`input-required`)**: верните `status: { state: "input-required", message: { role: "agent", parts: [{ kind: "text", text: "Ваш вопрос..." }] } }` с `contextId`.
- **Отмена (`tasks/cancel`)**: при остановке запуска пользователем или истечении `timeoutSec` адаптер отправляет `tasks/cancel` с `{ id: taskId }` и ожидает подтверждения (до 5 с).

### Использование всех возможностей Paperclip (`v1.0.0`)
1. **`actions` (по умолчанию — JWT Paperclip остаётся локально)**:
   - Добавьте в конец ответа fenced-блок ```` ```paperclip-actions ```` с JSON-массивом (либо A2A `DataPart` `{ paperclipActions: [...] }`):
     - `update_issue` / `reassign_issue` — сменить `status`, `priority`, `assignee` (по имени или UUID), `title`, `description`, `labelIds`;
     - `create_subtask` / `create_issue` — создать подзадачу или новую задачу и назначить коллеге;
     - `upsert_document` — создать/обновить Markdown-документ задачи (`key`, `title`, `body`);
     - `create_work_product` — прикрепить рабочий артефакт (PR, отчёт, URL);
     - `comment_issue` — прокомментировать задачу;
     - `request_approval` — запросить одобрение board и привязать к задаче;
     - `checkout_issue` / `release_issue` — забрать или освободить задачу.
2. **`full_api` (для доверенных автономных агентов)**:
   - Передаёт в `message.metadata.paperclip.api` run-scoped Paperclip REST API URL, `Authorization: Bearer <run-token>`, `X-Paperclip-Run-Id`, `runtimeMcp` и `runtimeTools`.
3. **`text_only`**: строгий минимальный режим (только текстовые ответы).
4. **Биллинг и аналитика**: возвращайте `usage: { inputTokens, outputTokens }`, `costUsd`, `model`, `provider` в `task.metadata` для учёта расходов в Paperclip.

---

## 2. Быстрый старт эталонного сервера (`minimal-a2a-agent.mjs`)

В репозитории есть готовый сервер без внешних зависимостей (с лимитом тела запроса `1 MiB` и защитой от утечек памяти): [`examples/minimal-a2a-agent.mjs`](examples/minimal-a2a-agent.mjs).

```bash
PORT=18900 AGENT_NAME="MyAgent" node examples/minimal-a2a-agent.mjs
```

Для продакшена оформите `systemd` сервис (или Docker-контейнер) и используйте HTTPS + `bearer` / `basic` / `api_key` для не-loopback соединений.

---

## 3. Пошаговое подключение через CLI (`--json`)

```bash
# 1. Проверить свой A2A endpoint
node bin/install.mjs probe http://127.0.0.1:18900/ --json

# 2. Установить или перезагрузить адаптер в Paperclip
PAPERCLIP_EMAIL="user@example.com" PAPERCLIP_PASSWORD="secret" \
  node bin/install.mjs install --paperclip http://127.0.0.1:3100 --json

# 3. Подключить или обновить агента (существующие поля конфига сохраняются автоматически)
PAPERCLIP_EMAIL="user@example.com" PAPERCLIP_PASSWORD="secret" \
  node bin/install.mjs connect \
    --paperclip http://127.0.0.1:3100 \
    --company CON \
    --endpoint http://127.0.0.1:18900/ \
    --name "MyAgent" \
    --role engineer \
    --access-mode actions \
    --json

# 4. Проверить здоровье Paperclip, адаптера и всех A2A-агентов компании
PAPERCLIP_EMAIL="user@example.com" PAPERCLIP_PASSWORD="secret" \
  node bin/install.mjs doctor --paperclip http://127.0.0.1:3100 --company CON --json
```

Для продакшен-очереди durable comment wakes и SRE-команд (`init-journal`, `journal-status`, `journal-resolve`, `journal-unlock`, `systemd-unit`) см. **[`OPERATIONS.md`](OPERATIONS.md)**.
