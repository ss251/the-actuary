#!/bin/bash
# Localnet smoke test of the agent's raw client (src/chain.ts): starts solana-test-validator with the
# built program preloaded, funds the authority, runs scripts/chain-smoke.ts, then one agent tick against a
# copy of the collector database, then stops the validator.
set -uo pipefail
cd "$(dirname "$0")"
LEDGER=$(mktemp -d)
AUTH=$(solana-keygen pubkey ../keys/authority.json)
solana-test-validator --reset --quiet --ledger "$LEDGER" --rpc-port 8899 \
  --bpf-program DXdJ14iAQM3daXhY5wLKGsTvsYxPi97kXKoPZsoWiNob target/deploy/actuary.so &
VPID=$!
trap 'kill $VPID 2>/dev/null; wait $VPID 2>/dev/null; rm -rf "$LEDGER"' EXIT
for i in $(seq 1 60); do solana cluster-version -u localhost >/dev/null 2>&1 && break; sleep 1; done
solana airdrop 100 "$AUTH" -u localhost >/dev/null
cd .. && ACTUARY_CLUSTER=localnet node --disable-warning=ExperimentalWarning scripts/chain-smoke.ts || exit 1
DBCOPY="$LEDGER/actuary-copy.db"
sqlite3 data/actuary.db ".backup '$DBCOPY'"
ACTUARY_CLUSTER=localnet ACTUARY_DB="$DBCOPY" node --disable-warning=ExperimentalWarning src/agent.ts tick
sqlite3 "$DBCOPY" "select batch_id, status, count, root from batches; select count(*), min(p24_bp), max(p24_bp), avg(p24_bp), min(p72_bp), max(p72_bp) from forecasts;"
