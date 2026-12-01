#!/bin/sh
set -eu

front_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$front_dir"

if ! command -v node >/dev/null 2>&1; then
    echo "Для запуска фронтенда нужен Node.js." >&2
    exit 127
fi

exec node server.js
