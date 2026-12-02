#!/bin/bash
# Localnet test run: starts solana-test-validator with the built program preloaded, funds the
# authority, runs the mocha suite through anchor, then stops the validator. It uses its own ports so that
# another local validator on the default 8899 doesn't collide with it.
set -uo pipefail
cd "$(dirname "$0")"
RPC=http://127.0.0.1:8799
LEDGER=$(mktemp -d)
AUTH=$(solana-keygen pubkey ../keys/authority.json)
solana-test-validator --reset --quiet --ledger "$LEDGER" --rpc-port 8799 --faucet-port 9790 --gossip-port 8790 --dynamic-port-range 8410-8500 \
  --bpf-program DXdJ14iAQM3daXhY5wLKGsTvsYxPi97kXKoPZsoWiNob target/deploy/actuary.so &
VPID=$!
trap 'kill $VPID 2>/dev/null; wait $VPID 2>/dev/null; rm -rf "$LEDGER"' EXIT
for i in $(seq 1 90); do solana cluster-version -u $RPC >/dev/null 2>&1 && break; sleep 1; done
solana airdrop 100 "$AUTH" -u $RPC >/dev/null
anchor test --skip-local-validator --skip-deploy --skip-build --provider.cluster $RPC
