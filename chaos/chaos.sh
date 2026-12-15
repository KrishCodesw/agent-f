#!/usr/bin/env bash
# Fault-injection script (spec 17.1, level "Fault").
# Stops the hub, stops PostgreSQL, and cuts the connector network for 60 s with iptables.
# Then restores everything. Requires root and a running docker compose project.
set -uo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/env.sh

echo "== chaos: stopping hub =="
docker compose stop hub

echo "== chaos: stopping postgres =="
docker compose stop postgres

echo "== chaos: cutting connector network to hub:8080 for 60 s =="
iptables -C OUTPUT -p tcp --dport 8080 -j DROP 2>/dev/null && iptables -D OUTPUT -p tcp --dport 8080 -j DROP || true
iptables -A OUTPUT -p tcp --dport 8080 -j DROP
sleep 60
iptables -D OUTPUT -p tcp --dport 8080 -j DROP
echo "== chaos: network restored =="

echo "== chaos: starting postgres =="
docker compose start postgres

echo "== chaos: starting hub =="
docker compose start hub

echo "== chaos: done =="
