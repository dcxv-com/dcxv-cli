#!/usr/bin/env sh
# shellcheck disable=SC2034
dns_dcxv_info='DCXV DNS hosting
Site: dcxv.com/dns-hosting
Docs: dcxv.com/dns-hosting
Options:
 DCXV_API_KEY API key (https://dcxv.com/my/api; the scope "Let'"'"'s Encrypt DNS-01 only" is enough)
'

# acme.sh DNS API plugin for zones hosted by DCXV (Let's Encrypt DNS-01, wildcard certificates too).
# Install: copy to ~/.acme.sh/dnsapi/dns_dcxv.sh, then
#   export DCXV_API_KEY='...'
#   acme.sh --issue --dns dns_dcxv -d example.com -d '*.example.com'
# The key is saved in the account config for renewals. Every rule (own active zone, the value) is checked by
# the API (api-my dnsAcmeSet / dnsAcmeClear).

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
  # the values go into the JSON body as they are: nothing but name / base64url characters
  case "$2$3" in
    '' | *[!A-Za-z0-9._*-]*)
      _err "unexpected characters in $2"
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
  _err "DCXV: $1 $2 failed: $(printf '%s' "$_resp" | _egrep_o '"(err|message)":"[^"]*"' | head -n 1)"
  return 1
}
