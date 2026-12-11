#!/bin/sh
# lego exec provider hook for zones hosted by DCXV (Let's Encrypt DNS-01, wildcard certificates too):
#   DCXV_API_KEY='...' EXEC_PATH=/path/to/lego-dcxv.sh \
#     lego run --dns exec -d example.com -d '*.example.com' --email you@example.com
# (lego v4: lego --email you@example.com --dns exec -d example.com -d '*.example.com' run)
# lego calls it as: lego-dcxv.sh present|cleanup _acme-challenge.example.com. <value>
# (the default mode; EXEC_MODE=RAW is not supported). Exit 0 = done, 1 = failed (the reason on stderr).
# Every rule (own active zone, the value) is checked by the API (api-my dnsAcmeSet / dnsAcmeClear).
set -u

# RAW mode passes 5 arguments (present -- domain token keyauth): refused, not misread
[ $# -eq 3 ] || set -- usage
case "$1" in
  present) m=dnsAcmeSet ;;
  cleanup) m=dnsAcmeClear ;;
  *) echo "lego-dcxv.sh: usage: present|cleanup <fqdn> <value> (EXEC_MODE=RAW is not supported)" >&2; exit 1 ;;
esac
fqdn=${2:-} value=${3:-}
if [ -z "${DCXV_API_KEY:-}" ]; then
  echo "lego-dcxv.sh: DCXV_API_KEY is not set: create a key at https://dcxv.com/my/api" >&2
  exit 1
fi
# the values go into the JSON body as they are, the key into a curl config line
case "$fqdn$value" in
  *[!A-Za-z0-9._*-]*) fqdn= ;;
esac
if [ -z "$fqdn" ] || [ -z "$value" ]; then
  echo "lego-dcxv.sh: unexpected fqdn or value" >&2
  exit 1
fi
case "$DCXV_API_KEY" in
  *[!A-Za-z0-9._*\$+/=-]*) echo "lego-dcxv.sh: DCXV_API_KEY has unexpected characters" >&2; exit 1 ;;
esac

body="{\"query\":\"mutation(\$d:String!,\$v:String!){r:$m(domain:\$d,value:\$v)}\",\"variables\":{\"d\":\"$fqdn\",\"v\":\"$value\"}}"
# the key through stdin (curl --config), never in the process list
resp=$(printf 'header = "Authorization: Bearer %s"\n' "$DCXV_API_KEY" | curl -sS --max-time 60 --config - \
  -H 'Content-Type: application/json' --data-binary "$body" "${DCXV_API_URL:-https://dcxv.com/api/graphql}") || {
  echo "lego-dcxv.sh: $m $fqdn: request failed" >&2
  exit 1
}
case "$resp" in
  *'"ok":true'*) exit 0 ;;
esac
echo "lego-dcxv.sh: $m $fqdn failed: $(printf '%s' "$resp" | grep -oE '"(err|message)":"[^"]*"' | head -n 1)" >&2
exit 1
