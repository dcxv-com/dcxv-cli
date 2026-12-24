import { test, expect, describe, beforeAll, afterAll } from 'bun:test'
import { readFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// hooks/: the Let's Encrypt DNS-01 hooks (acme.sh plugin dns_dcxv.sh, lego exec lego-dcxv.sh) against a local
// mock of api-my's /api/graphql: the arguments they get from acme.sh / lego, the auth header, the JSON body, and
// the exit codes. The acme.sh helpers (_post, _contains ...) are stubbed below; ACME_SH=/path/to/acme.sh runs the
// plugin with the real ones too (sourced: acme.sh with no arguments only prints its help).

const HOOKS = new URL('../hooks/', import.meta.url).pathname
const LEGO = HOOKS + 'lego-dcxv.sh'
const ACME = HOOKS + 'dns_dcxv.sh'
const KEY = 'yrSe36MY$nRmuo-TQ.U*Cov3t/0PE+YGj='
const V = 'MsijOYZxqyjGnFGwhjrhfg-Xgbl5r68WPda0J9EgqqI'

let server, url, reqs = [], answer = () => ({ data: { r: { ok: true, fqdn: '_acme-challenge.example.com', zone: 'example.com', added: true } } })
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.text()
      reqs.push({ method: req.method, path: new URL(req.url).pathname, auth: req.headers.get('authorization'), type: req.headers.get('content-type'), body })
      const a = answer(JSON.parse(body))
      return a instanceof Response ? a : Response.json(a)
    },
  })
  url = `http://127.0.0.1:${server.port}/api/graphql`
})
afterAll(() => server.stop(true))

const run = async (cmd, env = {}) => {
  reqs = []
  const p = Bun.spawn(cmd, { env: { PATH: process.env.PATH, DCXV_API_URL: url, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = [await new Response(p.stdout).text(), await new Response(p.stderr).text(), await p.exited]
  return { out, err, code }
}

// acme.sh's helpers as the plugin uses them (acme.sh _post: body url needbase64 method content-type, headers _H1..)
const STUB = `
_err() { echo "ERR $*" >&2; }
_info() { echo "INFO $*" >&2; }
_debug2() { :; }
_contains() { case "$1" in *"$2"*) return 0 ;; esac; return 1; }
_egrep_o() { grep -oE "$1"; }
_lower_case() { tr '[:upper:]' '[:lower:]'; }
_readaccountconf_mutable() { [ -f "$CONF" ] && sed -n "s/^SAVED_$1='\\(.*\\)'$/\\1/p" "$CONF"; }
_saveaccountconf_mutable() { echo "SAVED_$1='$2'" > "$CONF"; }
_post() { curl -sS -X "$4" -H "Content-Type: $5" -H "$_H1" --data "$1" "$2"; }
`
const dir = mkdtempSync(join(tmpdir(), 'dcxv-hooks-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const acme = (fn, a, b, env = {}, helpers = STUB) => run(['sh', '-c', `${helpers}\n. "${ACME}"\n${fn} "$1" "$2"`, 'sh', a, b], { CONF: join(dir, 'account.conf'), ...env })

const sent = r => JSON.parse(r.body)
const MUT = m => `mutation($d:String!,$v:String!){r:${m}(domain:$d,value:$v)}`

describe('lego exec hook (lego-dcxv.sh)', () => {
  test('present / cleanup: dnsAcmeSet / dnsAcmeClear with the fqdn as lego gives it, Bearer key, JSON', async () => {
    for (const [action, m] of [['present', 'dnsAcmeSet'], ['cleanup', 'dnsAcmeClear']]) {
      const r = await run(['sh', LEGO, action, '_acme-challenge.example.com.', V], { DCXV_API_KEY: KEY })
      expect([r.code, r.err]).toEqual([0, ''])
      expect(reqs.length).toBe(1)
      expect(reqs[0]).toMatchObject({ method: 'POST', path: '/api/graphql', auth: `Bearer ${KEY}`, type: 'application/json' })
      expect(sent(reqs[0])).toEqual({ query: MUT(m), variables: { d: '_acme-challenge.example.com.', v: V } })
    }
  })
  test('an API refusal, a GraphQL error, an HTTP error or no server: exit 1 with the reason', async () => {
    answer = () => ({ data: { r: { err: 'example.com is not verified yet: a challenge is served only in an active zone' } } })
    let r = await run(['sh', LEGO, 'present', '_acme-challenge.example.com.', V], { DCXV_API_KEY: KEY })
    expect(r.code).toBe(1)
    expect(r.err).toContain('"err":"example.com is not verified yet')
    answer = () => ({ errors: [{ message: 'API key scope: dns-acme required' }], data: { r: null } })
    r = await run(['sh', LEGO, 'cleanup', '_acme-challenge.example.com.', V], { DCXV_API_KEY: KEY })
    expect([r.code, r.err.includes('"message":"API key scope: dns-acme required"')]).toEqual([1, true])
    answer = () => new Response('bad gateway', { status: 502 })
    expect((await run(['sh', LEGO, 'present', '_acme-challenge.example.com.', V], { DCXV_API_KEY: KEY })).code).toBe(1)
    answer = () => ({ data: { r: null } })
    expect((await run(['sh', LEGO, 'present', '_acme-challenge.example.com.', V], { DCXV_API_KEY: KEY })).code).toBe(1)
    r = await run(['sh', LEGO, 'present', '_acme-challenge.example.com.', V], { DCXV_API_KEY: KEY, DCXV_API_URL: 'http://127.0.0.1:1/api/graphql' })
    expect([r.code, r.err.includes('request failed')]).toEqual([1, true])
  })
  test('refused before any request: no key, RAW mode, a bad action, odd characters (no JSON injection)', async () => {
    answer = () => ({ data: { r: { ok: true } } })
    const cases = [
      [['present', '_acme-challenge.example.com.', V], {}],
      [['present', '--', 'example.com.', 'token', 'keyauth'], { DCXV_API_KEY: KEY }],
      [['timeout'], { DCXV_API_KEY: KEY }],
      [[], { DCXV_API_KEY: KEY }],
      [['present', '_acme-challenge.example.com.', ''], { DCXV_API_KEY: KEY }],
      [['present', '', V], { DCXV_API_KEY: KEY }],
      [['present', 'x.com","v":"evil', V], { DCXV_API_KEY: KEY }],
      [['present', '_acme-challenge.example.com.', `${V}\nx`], { DCXV_API_KEY: KEY }],
      [['present', '_acme-challenge.example.com.', V], { DCXV_API_KEY: 'a"b' }],
      [['present', '_acme-challenge.example.com.', V], { DCXV_API_KEY: 'a\nheader = "X: y"' }],
    ]
    for (const [args, env] of cases) {
      const r = await run(['sh', LEGO, ...args], env)
      expect([args, r.code]).toEqual([args, 1])
      expect(reqs).toEqual([])
    }
  })
})

describe('acme.sh plugin (dns_dcxv.sh)', () => {
  test('add / rm: dnsAcmeSet / dnsAcmeClear with acme.sh fulldomain, the key saved for renewals and read back', async () => {
    answer = () => ({ data: { r: { ok: true } } })
    let r = await acme('dns_dcxv_add', '_acme-challenge.example.com', V, { DCXV_API_KEY: KEY })
    expect(r.code).toBe(0)
    expect(reqs.map(x => [x.auth, x.type])).toEqual([[`Bearer ${KEY}`, 'application/json']])
    expect(sent(reqs[0])).toEqual({ query: MUT('dnsAcmeSet'), variables: { d: '_acme-challenge.example.com', v: V } })
    expect(readFileSync(join(dir, 'account.conf'), 'utf8')).toBe(`SAVED_DCXV_API_KEY='${KEY}'\n`)
    // rm runs in another shell (acme.sh): the key comes from the account config
    r = await acme('dns_dcxv_rm', '_acme-challenge.example.com', V)
    expect(r.code).toBe(0)
    expect(reqs[0].auth).toBe(`Bearer ${KEY}`)
    expect(sent(reqs[0]).query).toBe(MUT('dnsAcmeClear'))
  })
  test('a refusal: return 1 with the reason; no key: 1 before any request; odd characters refused', async () => {
    answer = () => ({ data: { r: { err: 'example.com is not in your zones' } } })
    let r = await acme('dns_dcxv_add', '_acme-challenge.example.com', V, { DCXV_API_KEY: KEY })
    expect([r.code, r.err.includes('"err":"example.com is not in your zones"')]).toEqual([1, true])
    rmSync(join(dir, 'account.conf'), { force: true })
    answer = () => ({ data: { r: { ok: true } } })
    r = await acme('dns_dcxv_add', '_acme-challenge.example.com', V)
    expect([r.code, r.err.includes('DCXV_API_KEY is not set'), reqs.length]).toEqual([1, true, 0])
    // --domain-alias without the label: the API would write _acme-challenge.<alias>, so refused up front
    r = await acme('dns_dcxv_add', 'acme.alias.example.net', V, { DCXV_API_KEY: KEY })
    expect([r.code, r.err.includes('--challenge-alias'), reqs.length]).toEqual([1, true, 0])
    expect((await acme('dns_dcxv_add', '_ACME-Challenge.Example.com', V, { DCXV_API_KEY: KEY })).code).toBe(0)
    for (const bad of [() => new Response('<html>bad gateway</html>', { status: 502 }), () => new Response(''), () => ({ data: { r: null } })]) {
      answer = bad
      expect((await acme('dns_dcxv_add', '_acme-challenge.example.com', V, { DCXV_API_KEY: KEY })).code).toBe(1)
    }
    answer = () => ({ data: { r: { ok: true } } })
    r = await acme('dns_dcxv_add', '_acme-challenge.example.com', V, { DCXV_API_KEY: KEY, DCXV_API_URL: 'http://127.0.0.1:1/api/graphql' })
    expect(r.code).toBe(1)
    for (const [a, b] of [['x.com","v":"evil', V], ['_acme-challenge.example.com', `${V} x`], ['_acme-challenge.example.com', `${V}.*`], ['acme.alias.example.net', V], ['example.com', V], ['', '']]) {
      r = await acme('dns_dcxv_add', a, b, { DCXV_API_KEY: KEY })
      expect([a, r.code, reqs.length]).toEqual([a, 1, 0])
    }
  })
  test('wildcard: two values for one name, each its own call; rm takes away only the value it is given', async () => {
    answer = () => ({ data: { r: { ok: true } } })
    const V2 = 'Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5'
    const calls = []
    for (const [fn, v] of [['dns_dcxv_add', V], ['dns_dcxv_add', V2], ['dns_dcxv_rm', V], ['dns_dcxv_rm', V2]]) {
      expect((await acme(fn, '_acme-challenge.example.com', v, { DCXV_API_KEY: KEY })).code).toBe(0)
      calls.push(...reqs.map(sent))
    }
    expect(calls.map(c => [c.query, c.variables.v])).toEqual([[MUT('dnsAcmeSet'), V], [MUT('dnsAcmeSet'), V2], [MUT('dnsAcmeClear'), V], [MUT('dnsAcmeClear'), V2]])
  })
  const real = process.env.ACME_SH
  test.skipIf(!real || !existsSync(real))('with the real acme.sh helpers (ACME_SH)', async () => {
    answer = () => ({ data: { r: { ok: true } } })
    const home = mkdtempSync(join(tmpdir(), 'acme-home-'))
    const helpers = `LE_WORKING_DIR="${home}"; ACCOUNT_CONF_PATH="${home}/account.conf"; . "${real}"`
    try {
      let r = await acme('dns_dcxv_add', '_acme-challenge.example.com', V, { DCXV_API_KEY: KEY, HOME: home }, helpers)
      expect(r.code).toBe(0)
      expect(sent(reqs[0])).toEqual({ query: MUT('dnsAcmeSet'), variables: { d: '_acme-challenge.example.com', v: V } })
      expect(reqs[0].auth).toBe(`Bearer ${KEY}`)
      expect(readFileSync(`${home}/account.conf`, 'utf8')).toContain('SAVED_DCXV_API_KEY=')
      r = await acme('dns_dcxv_rm', '_acme-challenge.example.com', V, { HOME: home }, helpers)
      expect(r.code).toBe(0)
      expect([reqs[0].auth, sent(reqs[0]).query]).toEqual([`Bearer ${KEY}`, MUT('dnsAcmeClear')])
      answer = () => ({ data: { r: { err: 'nope' } } })
      expect((await acme('dns_dcxv_add', '_acme-challenge.example.com', V, { HOME: home }, helpers)).code).toBe(1)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})

// the copies users download (https://dcxv.com/cli/...) are dcxv-www static/cli: byte twins (monorepo only)
const WWW = new URL('../../dcxv-www/static/cli/', import.meta.url).pathname
test.skipIf(!existsSync(WWW))('dcxv-www static/cli has the same hooks', () => {
  for (const f of ['dns_dcxv.sh', 'lego-dcxv.sh']) expect([f, readFileSync(WWW + f, 'utf8') === readFileSync(HOOKS + f, 'utf8')]).toEqual([f, true])
})

// the mutation both hooks send is valid against api-my's SDL (monorepo only, as schema-sync.test.js)
const API = new URL('../../api-my/', import.meta.url).pathname
test.skipIf(!existsSync(API + 'SDL'))('the hooks\' mutations match api-my SDL', () => {
  const { buildSchema, parse, validate, specifiedRules } = createRequire(API + 'package.json')('graphql')
  const defType = readFileSync(API + 'schema.js', 'utf8').match(/const defType = `([\s\S]*?)`/)?.[1]
  const schema = buildSchema([defType, ...readdirSync(API + 'SDL').filter(f => f.endsWith('.gql')).map(f => readFileSync(API + 'SDL/' + f, 'utf8'))].join('\n'))
  for (const m of ['dnsAcmeSet', 'dnsAcmeClear']) {
    expect(validate(schema, parse(MUT(m)), specifiedRules).map(e => e.message)).toEqual([])
    for (const f of [LEGO, ACME]) expect(readFileSync(f, 'utf8')).toContain('mutation(\\$d:String!,\\$v:String!){r:$')
  }
  expect(validate(schema, parse(MUT('dnsAcmeNope')), specifiedRules).length).toBeGreaterThan(0)
})
