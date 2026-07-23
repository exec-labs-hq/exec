#!/bin/sh
set -eu

if ! psql --host postgres --username "$POSTGRES_USER" --dbname postgres --tuples-only \
  --command "SELECT 1 FROM pg_database WHERE datname = 'bifrost'" | grep -q 1; then
  createdb --host postgres --username "$POSTGRES_USER" --template template0 \
    --encoding UTF8 bifrost
fi
