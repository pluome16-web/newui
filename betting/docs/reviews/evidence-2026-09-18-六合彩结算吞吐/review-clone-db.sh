#!/bin/bash
# 验收会话专用:按 CLAUDE.md 安全红线建一次性库 betting_test_review0918,结构 = pg_dump --schema-only betting_test
set -euo pipefail
NEW=betting_test_review0918
U=$(grep '^DATABASE_URL=' /Users/luckin/Documents/AI/betting-saas/.env | cut -d= -f2- | tr -d '"')
SRC=$(echo "$U" | sed -E "s#/betting(\?|$)#/betting_test\1#" | sed -E 's#[?&]schema=[^&]*##')
DST=$(echo "$U" | sed -E "s#/betting(\?|$)#/${NEW}\1#" | sed -E 's#[?&]schema=[^&]*##')
ADM=$(echo "$U" | sed -E "s#/betting(\?|$)#/postgres\1#" | sed -E 's#[?&]schema=[^&]*##')
case "$1" in
  create)
    psql "$ADM" -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${NEW}"
    pg_dump --schema-only --no-owner --no-privileges "$SRC" | psql "$DST" -q -v ON_ERROR_STOP=1 > /dev/null
    psql "$DST" -Atc "select count(*) from information_schema.tables where table_schema='public'"
    ;;
  drop)
    psql "$ADM" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS ${NEW} WITH (FORCE)"
    psql "$ADM" -Atc "select count(*) from pg_database where datname='${NEW}'"
    ;;
  *) echo "用法:create | drop"; exit 2;;
esac
