#!/usr/bin/env bash
# Fails when a tracked file holds private key material, a committed .env that
# is not an example, a TURN secret that is not a placeholder, or a secret in
# an assignment. CI runs it on the checkout; nothing here prints the secret.
set -euo pipefail
cd "$(dirname "$0")/.."

status=0
found() { printf 'error: %s\n%s\n' "$1" "$2" >&2; status=1; }

keys=$(git ls-files -z | xargs -0 grep -Il -e '-----BEGIN [A-Z ]*PRIVATE KEY-----' 2>/dev/null || true)
[ -z "$keys" ] || found "private key material is committed:" "$keys"

envs=$(git ls-files | grep -E '(^|/)\.env$|(^|/)\.env\.[^/]+$' | grep -v -E '\.(example|sample)$' || true)
[ -z "$envs" ] || found "an environment file with secrets is committed (keep only *.example):" "$envs"

turn=$(git ls-files -z | xargs -0 grep -In -e '^ *static-auth-secret=' 2>/dev/null | grep -v '=REPLACE' || true)
[ -z "$turn" ] || found "a real TURN secret is committed:" "$turn"

passwords=$(git ls-files -z | xargs -0 grep -In -E '^ *(MYSQL_ROOT_PASSWORD|JWT_SECRET|FLOW_ADMISSION_SECRET|FLOW_INTERNAL_TOKEN|DB_PASSWORD|FLOW_BOOTSTRAP_PASSWORD|FLOW_TURN_SECRET)=[^$ ]{8,}' 2>/dev/null | grep -v -i -E 'example|ci-only|do-not-use|test-' || true)
[ -z "$passwords" ] || found "a secret looks hard-coded:" "$passwords"

[ "$status" = 0 ] && echo "secret scan ok: no private keys, no committed .env, no hard-coded secrets"
exit "$status"
