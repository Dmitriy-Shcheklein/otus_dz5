# Запуск приложения (синхронная репликация PostgreSQL)

## Предварительные требования
- Docker
- Docker Compose

## Быстрый старт
```bash
docker compose up -d --build
```
Сервисы:
- `postgres-primary` (мастер, порт 5432)
- `postgres-replica1` и `postgres-replica2` (standby, порты 5433/5434)
- `user-api-app` (Node.js API, порт 3000)

## Проверка статуса репликации
```bash
docker exec postgres-primary psql -U postgres -c "SELECT application_name, state, sync_state FROM pg_stat_replication;"
```
Ожидаемый результат:
```
 application_name |   state   | sync_state
------------------+-----------+------------
 node1            | streaming | quorum
 node2            | streaming | quorum
```

## Проверка API
```bash
curl -X GET  http://localhost:3000/health
curl -X POST http://localhost:3000/user/create \
     -H 'Content-Type: application/json' \
     -d '{"first_name":"Test","last_name":"User"}'
```

## Дополнительно: нагрузка (по желанию)
```bash
docker exec -d user-api-app env LOAD_LIMIT=1000 LOAD_DELAY_MS=100 node /tmp/load-test.js
docker exec user-api-app cat /tmp/load_result.json
```

## Завершение работы
```bash
docker compose down -v
```


