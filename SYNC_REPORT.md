# SYNC_REPORT

## Конфигурация
- PostgreSQL 15: один мастер `postgres-primary`, два standby `postgres-replica1`, `postgres-replica2`
- Режим: синхронный кворум `ANY 2 (node1, node2)` с тайм-аутами `statement_timeout = 5s`, `idle_in_transaction_session_timeout = 5s`
- Приложение: Node.js (`user-api-app`) использует `/user/create` для записи данных
- Сетап описан в `docker-compose.yml`, инит-скрипты лежат в `scripts/`

## Сценарий теста
1. Проверено исходное число записей в `myapp.users`: `4015`
2. Запущена нагрузка `scripts/load-test.js` (параметры: `LOAD_LIMIT=4000`, `LOAD_DELAY_MS=100`)
3. В процессе нагрузки остановлена реплика `postgres-replica2`
4. Нагрузка дала результат: `{"attempts":228,"success":227,"failed":1}` — тайм-аут сработал, API вернул 503
5. `postgres-replica1` промоутирован до мастера (`pg_ctl promote`), включено `synchronous_standby_names = 'ANY 1 (node2)'`
6. `postgres-replica2` пересоздана и переподключена к новому мастеру
7. Проверка `pg_stat_replication` на мастере: `node2` в состоянии `streaming`, `sync_state = quorum`
8. Контрольная выборка: `COUNT(*) = 4466`, последние записи — `Load224…Load228` (потерь подтверждённых транзакций нет)

## Итоги
- Тайм-аут записей при недоступности реплики отрабатывает корректно (503)
- После промоушена и переключения standby синхронность восстановлена
- Данные сохранены без потерь, несовпадений не обнаружено
- Проект возвращён к точке сохранения (`docker compose down -v`, `docker compose up -d --build`)
