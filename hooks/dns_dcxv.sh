#!/usr/bin/env sh
# shellcheck disable=SC2034
dns_dcxv_info='DCXV.com
Site: dcxv.com
Docs: github.com/acmesh-official/acme.sh/wiki/dnsapi2#dns_dcxv
Options:
 DCXV_API_KEY API key from dcxv.com/my/api (the dns-acme scope is enough)
Author: DCXV <tech@dcxv.com>
'

# DNS-01 for zones hosted by DCXV, wildcard certificates too:
#   export DCXV_API_KEY='...'
#   acme.sh --issue --dns dns_dcxv -d example.com -d '*.example.com'
# The API (dnsAcmeSet / dnsAcmeClear) finds the zone among the account's own active zones,
# appends one TXT value per call and removes only the given value.

DCXV_API='https://dcxv.com/api/graphql'

# fulldomain: _acme-challenge.www.example.com, txtvalue: the challenge value
dns_dcxv_add() {
  _dcxv_call dnsAcmeSet "$1" "$2"
}

dns_dcxv_rm() {
  _dcxv_call dnsAcmeClear "$1" "$2"
}

_dcxv_call() {
  DCXV_API_KEY="${DCXV_API_KEY:-$(_readaccountconf_mutable DCXV_API_KEY)}"
  if [ -z "$DCXV_API_KEY" ]; then
    _err "DCXV_API_KEY is not set: create a key at https://dcxv.com/my/api and export DCXV_API_KEY"
    return 1
  fi
  # the API writes _acme-challenge.<name>: an alias without that label would be reported as set but never seen
  case "$(echo "$2" | _lower_case)" in _acme-challenge.*) ;; *)
    _err "DCXV sets only _acme-challenge.<name>: use --challenge-alias, or a --domain-alias starting with _acme-challenge."
    return 1
    ;;
  esac
  # both go into the JSON body as they are: only name / base64url characters
  case "$2" in '' | *[!A-Za-z0-9._*-]*)
    _err "unexpected characters in the domain: $2"
    return 1
    ;;
  esac
  case "$3" in '' | *[!A-Za-z0-9_-]*)
    _err "unexpected characters in the TXT value"
    return 1
    ;;
  esac
  _saveaccountconf_mutable DCXV_API_KEY "$DCXV_API_KEY"
  export _H1="Authorization: Bearer $DCXV_API_KEY"
  _body="{\"query\":\"mutation(\$d:String!,\$v:String!){r:$1(domain:\$d,value:\$v)}\",\"variables\":{\"d\":\"$2\",\"v\":\"$3\"}}"
  _resp="$(_post "$_body" "${DCXV_API_URL:-$DCXV_API}" "" "POST" "application/json")"
  _debug2 _resp "$_resp"
  if _contains "$_resp" '"ok":true'; then
    _info "DCXV: $1 $2 done"
    return 0
  fi
  _err "DCXV: $1 $2 failed: $_resp"
  return 1
}
