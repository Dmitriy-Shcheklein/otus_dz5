#!/bin/bash
set -e

echo "=== REPLICA 2 INIT STARTED ==="

# Ждем пока primary будет готов
echo "Waiting for primary to be ready..."
for i in {1..30}; do
    if PGPASSWORD=replicator_pass psql -h postgres-primary -U replicator -d postgres -c "SELECT 1;" &>/dev/null; then
        echo "Primary is ready!"
        break
    fi
    echo "Waiting... $i/30"
    sleep 2
done

# Останавливаем PostgreSQL если запущен
echo "Stopping PostgreSQL..."
pg_ctl -D "$PGDATA" -m fast -w stop || true

# Очищаем data directory
echo "Cleaning data directory..."
rm -rf "$PGDATA"/*

# Создаем базовую бэкап-копию БЕЗ создания слота
echo "Creating base backup..."
PGPASSWORD=replicator_pass pg_basebackup -h postgres-primary -p 5432 -U replicator -D "$PGDATA" -P -R -X stream

# Создаем файл standby.signal
touch "$PGDATA/standby.signal"

# Настраиваем репликацию в postgresql.auto.conf
cat > "$PGDATA/postgresql.auto.conf" << EOF
primary_conninfo = 'host=postgres-primary port=5432 user=replicator password=replicator_pass application_name=node2'
primary_slot_name = 'node2_slot'
EOF

echo "Starting replica PostgreSQL..."
pg_ctl -D "$PGDATA" -o "-c listen_addresses='*'" -w start

echo "=== REPLICA node2 INIT COMPLETED ==="