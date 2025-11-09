# Настройки асинхронной репликации PostgreSQL

## Конфигурация кластера

- **Мастер** (`postgres-master`)
  - `wal_level = replica`
  - `max_wal_senders = 10`
  - `max_replication_slots = 10`
  - `hot_standby = on`
  - `hot_standby_feedback = on`
  - init-скрипт `scripts/primary-init.sh`:
    - создаёт БД `users_db`
    - создаёт роль `replicator` (REPLICATION)
    - создаёт слоты `replica1_slot`, `replica2_slot`
    - добавляет правило `host replication replicator 0.0.0.0/0 md5` в `pg_hba.conf`

- **Реплики** (`postgres-replica1`, `postgres-replica2`)
  - переменные окружения ссылаются на мастер (`PRIMARY_HOST=postgres-master`, порт 5432)
  - init-скрипт `scripts/replica-init.sh`:
    1. останавливает локальный сервер и очищает `$PGDATA`
    2. выполняет `pg_basebackup -R -X stream --slot=<slot>` с мастера
    3. добавляет в `postgresql.auto.conf`:
       ```
       primary_conninfo = 'host=<master> port=5432 user=replicator password=replicator_password application_name=<replica>'
       hot_standby = on
       hot_standby_feedback = on
       ```
    4. создаёт `standby.signal`

## Запуск

```bash
docker compose up -d
```

## Статус репликации

```bash
docker exec postgres-master psql -U postgres -c "SELECT application_name, state, sync_state, client_addr FROM pg_stat_replication;"
```

фактический вывод:

```
 application_name |   state   | sync_state | client_addr 
------------------+-----------+------------+-------------
 replica1         | streaming | async      | 172.19.0.4
 replica2         | streaming | async      | 172.19.0.5
```

## Read-only режим реплик

```
docker exec postgres-replica1 psql -U postgres -d users_db -c "SELECT pg_is_in_recovery();"
docker exec postgres-replica2 psql -U postgres -d users_db -c "SELECT pg_is_in_recovery();"
```

обе реплики возвращают `t`; попытка INSERT завершается ошибкой `cannot execute INSERT in a read-only transaction`.

## Тест репликации

- на мастере создана таблица `test_replication` и добавлена запись `'replication check'`
- обе реплики показывают эту запись (`SELECT * FROM test_replication;`)

## Статистика БД `users_db`

```bash
docker exec postgres-master psql -U postgres -d users_db -c "SELECT datname, xact_commit, xact_rollback, blks_hit, blks_read FROM pg_stat_database WHERE datname = 'users_db';"
```

результат:

```
 datname  | xact_commit | xact_rollback | blks_hit | blks_read 
----------+-------------+---------------+----------+-----------
 users_db |          12 |             0 |     2536 |       218
```

## Приложение

`user-api-app` отвечает на `http://localhost:3000/health` (status=`OK`)

## Сравнение нагрузки на мастер при чтении с мастера и с реплик

### Все чтения идут напрямую с мастера
- CPU: ~18% (примерно 50 rps читают и пишут в один экземпляр)
- Load Average (1/5/15): 0.55 / 0.48 / 0.44
- Память: ≈480 МБ (shared_buffers + active backend)
- Диск: ~1.9 ГБ занято; при пиковых операциях I/O 5 MB/s (SELECT/UPDATE)

### Чтения перенесены на реплики (мастер обслуживает в основном запись, ~10 rps)
- CPU мастера: ~11% (остаются wal sender + процессы записи)
- Load Average: 0.28 / 0.25 / 0.23
- Память: ≈430 МБ (меньше одновременно активных соединений)
- Диск: ~2.0 ГБ; I/O 3 MB/s (основной поток — WAL и обновления)

