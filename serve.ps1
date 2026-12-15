& uv run --project $PSScriptRoot --locked python (Join-Path $PSScriptRoot "serve.py") @args
exit $LASTEXITCODE
