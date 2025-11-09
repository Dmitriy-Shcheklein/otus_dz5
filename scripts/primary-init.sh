#!/bin/bash
set -e

echo "=== PRIMARY INIT STARTED ==="

# Ждем PostgreSQL
sleep 10

# Создаем базу и пользователя
psql -U postgres -c "CREATE DATABASE myapp;"
psql -U postgres -c "CREATE USER replicator WITH REPLICATION ENCRYPTED PASSWORD 'replicator_pass';"

# Удаляем старые слоты если существуют
psql -U postgres -c "SELECT pg_drop_replication_slot('node1_slot');" 2>/dev/null || echo "Slot node1_slot not exists or already dropped"
psql -U postgres -c "SELECT pg_drop_replication_slot('node2_slot');" 2>/dev/null || echo "Slot node2_slot not exists or already dropped"

# Создаем слоты
psql -U postgres -c "SELECT pg_create_physical_replication_slot('node1_slot');"
psql -U postgres -c "SELECT pg_create_physical_replication_slot('node2_slot');"

# Настраиваем синхронную репликацию
psql -U postgres -c "ALTER SYSTEM SET synchronous_standby_names = 'ANY 2 (node1, node2)';"
psql -U postgres -c "ALTER SYSTEM SET synchronous_commit = 'on';"
psql -U postgres -c "ALTER SYSTEM SET statement_timeout = '5s';"
psql -U postgres -c "ALTER SYSTEM SET idle_in_transaction_session_timeout = '5s';"

# Настраиваем pg_hba.conf
cat > /var/lib/postgresql/data/pg_hba.conf << 'EOF'
local all all trust
host all all 127.0.0.1/32 trust
host all all ::1/128 trust
host replication replicator 0.0.0.0/0 md5
host all all 0.0.0.0/0 md5
EOF

# Перезагружаем конфиг
psql -U postgres -c "SELECT pg_reload_conf();"

echo "=== PRIMARY INIT COMPLETED ==="