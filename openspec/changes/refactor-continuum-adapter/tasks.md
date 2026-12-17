# Tasks

## 1. Baseline и OpenSpec

- [x] 1.1 Зафиксировать baseline `b4d0605`, dirty tracked-файлы и `peer-ark/`, проверить что рабочая копия отделена от исходной через `git status --short --branch` и сравнение путей.
- [x] 1.2 Создать и проверить proposal, capability spec и design в OpenSpec; `openspec status --change refactor-continuum-adapter` должен показать все обязательные planning-артефакты.

## 2. Профиль peer и проверка Agent Card

- [x] 2.1 Реализовать независимый `cardEndpoint` с теми же credential-free и HTTPS/loopback-ограничениями, включить его в нормализованный профиль и fingerprint; проверить unit-сценариями default и отдельного адреса.
- [x] 2.2 Расширить проверку Agent Card для `0.3` и `0.3.0`, сохранив совпадение имени, URL и JSONRPC transport; проверить сценариями отказа при каждом несовпадении.
- [x] 2.3 Обновить `CONTRACT.md` и `README.md` с точными границами `cardEndpoint`, версии и fingerprint; проверить, что примеры не содержат секретов и соответствуют коду.

## 3. Dispatch safety и регрессии

- [x] 3.1 Сохранить single-dispatch reservation, binding/approval readback, cancellation/deadline и отсутствие автоматического retry; проверить отрицательные mock-сценарии без публикации.
- [x] 3.2 Сохранить проверку Task history/artifacts, line-ending normalization, receipt/echo rejection и plain-text публикацию; выполнить `node --test bridge.test.mjs` и получить 57 или больше passing tests, 0 failures.
- [x] 3.3 Проверить отсутствие секретных и операторских файлов в Git diff через `git status`, `git diff --check` и явный список staged paths.

## 4. Review, commit и публикация

- [x] 4.1 Выполнить `openspec validate refactor-continuum-adapter --strict` и исправить все ошибки/strict-предупреждения; повторная команда должна завершиться успешно.
- [x] 4.2 Провести независимое read-only review итогового diff и проверить, что удержанная Ark-проверка whitespace/CR не запускалась; зафиксировать findings и disposition в рабочем отчёте.
- [x] 4.3 Создать один coherent commit в безопасной копии, показать SHA и подтвердить тесты/статус; исходная рабочая директория должна остаться без новых изменений.
- [x] 4.4 Опубликовать commit в существующий private `origin/main`, затем проверить `git ls-remote origin refs/heads/main` на тот же SHA; сохранить URL, SHA и ограничения в финальном отчёте.
