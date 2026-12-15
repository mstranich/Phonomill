#!/usr/bin/env sh
set -eu
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
exec uv run --project "$DIR" --locked python "$DIR/serve.py" "$@"
