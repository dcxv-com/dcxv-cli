import { test, expect, describe } from 'bun:test'
import { run } from '../src/cli.js'
import { runMcpServer } from '../src/mcp.js'
import { nextStep } from '../src/dns.js'
import * as Q from '../src/queries.js'

// `dcxv dns` and the DNS MCP tools over a fake client: what reaches the API, what is printed, what is refused.
const OPS = new Map([
  [Q.Q_DNS_ZONES, 'dnsZones'], [Q.Q_DNS_RECS, 'dnsRecs'], [Q.M_DNS_ZONE_ADD, 'dnsZoneAdd'],
  [Q.M_DNS_ZONE_VERIFY, 'dnsZoneVerify'], [Q.M_DNS_ZONE_REM, 'dnsZoneRem'], [Q.M_DNS_REC_MOD, 'dnsRecMod'],
])
function harness(data = {}) {
  const out = [], err = [], calls = []
  const client = {
    request: async (query, vars) => {
      const name = OPS.get(query)
      if (!name) throw new Error('test: unmapped query string')
      calls.push({ name, vars })
      if (!(name in data)) throw new Error(`test: unexpected op "${name}"`)
      return { [name]: data[name] }
    },
  }
  const config = { loadConfig: () => ({ token: 't', url: 'https://dcxv.com', profile: 'default', source: 'profile:default', sub: false }) }
  return { deps: { config, makeClient: () => client, stdout: (s) => out.push(s), stderr: (s) => err.push(s) }, out, err, calls }
}
const exec = (h, ...argv) => run(argv, h.deps)
const text = (a) => a.join('\n')

const ZONES = {
  zones: [
    { domain: 'pend.example', status: 'pending', nses: ['alfred.dcxv.com', 'nobel.dcxv.com'], recs: 0, verify: { name: '_dcxv-verify.pend.example', type: 'TXT', value: 'dcxv-verify=abc' } },
    { domain: 'live.example', status: 'active', nses: ['alfred.dcxv.com', 'nobel.dcxv.com'], recs: 3, ns_ok: true },
    { domain: 'ns.example', status: 'active', nses: ['alfred.dcxv.com', 'nobel.dcxv.com'], recs: 1, ns_ok: false },
  ],
  nses: ['alfred.dcxv.com', 'nobel.dcxv.com'],
}

describe('dcxv dns: reads', () => {
  test('ls (the default) prints each zone with its next step and the name servers', async () => {
    const h = harness({ dnsZones: ZONES })
    expect(await exec(h, 'dns')).toBe(0)
    const o = text(h.out)
    expect(o).toContain('add TXT _dcxv-verify.pend.example "dcxv-verify=abc" at your current DNS provider, then: dcxv dns verify pend.example')
    expect(o).toContain('set the name servers at your registrar to: alfred.dcxv.com nobel.dcxv.com')
    expect(o).toMatch(/live\.example\s+active\s+3\s+live/)
    expect(o).toContain('Name servers: alfred.dcxv.com nobel.dcxv.com')
  })
  test('ls --json prints the API answer; a JSON string answer is parsed', async () => {
    const h = harness({ dnsZones: JSON.stringify(ZONES) })
    expect(await exec(h, 'dns', 'ls', '--json')).toBe(0)
    expect(JSON.parse(text(h.out))).toEqual(ZONES)
  })
  test('an {err} answer is exit 1 with the message, also under --json (never printed as data)', async () => {
    const h = harness({ dnsZones: { err: 'DNS hosting is free with an active paid server: order a server first' } })
    expect(await exec(h, 'dns', '--json')).toBe(1)
    expect(h.out).toEqual([])
    expect(text(h.err)).toContain('order a server first')
  })
  test('a null answer is exit 1, never a success', async () => {
    const h = harness({ dnsRecMod: null })
    expect(await exec(h, 'dns', 'rec-rm', '5', '--yes')).toBe(1)
    expect(text(h.err)).toContain('The server returned no result')
    expect(h.out).toEqual([])
  })
  test('show <domain>: the records table, an empty TTL as "-"', async () => {
    const h = harness({ dnsRecs: { zone: ZONES.zones[1], recs: [{ id: 7, name: '@', ttl: null, type: 'A', rdata: '203.0.113.10' }, { id: 8, name: 'www', ttl: 300, type: 'CNAME', rdata: 'live.example.' }] } })
    expect(await exec(h, 'dns', 'show', 'live.example')).toBe(0)
    expect(h.calls).toEqual([{ name: 'dnsRecs', vars: { domain: 'live.example' } }])
    const o = text(h.out)
    expect(o).toMatch(/7\s+@\s+-\s+A\s+203\.0\.113\.10/)
    expect(o).toMatch(/8\s+www\s+300\s+CNAME\s+live\.example\./)
  })
  test('nextStep: review, lapsed, suspended, an active zone not yet checked', () => {
    expect(nextStep({ status: 'pending', review: true, domain: 'a' })).toBe('proven, waiting for a staff check')
    expect(nextStep({ status: 'lapsed', domain: 'a' })).toContain('no paid server for 14 days')
    expect(nextStep({ status: 'suspended', domain: 'a' })).toContain('write to support')
    expect(nextStep({ status: 'active', ns_ok: null, domain: 'a' })).toBe('served (delegation not checked)')
  })
})

describe('dcxv dns: writes', () => {
  test('add prints the TXT record to publish and the verify command', async () => {
    const h = harness({ dnsZoneAdd: { zone: ZONES.zones[0] } })
    expect(await exec(h, 'dns', 'add', 'pend.example')).toBe(0)
    expect(h.calls[0].vars).toEqual({ domain: 'pend.example' })
    const o = text(h.out)
    expect(o).toContain('_dcxv-verify.pend.example  TXT  "dcxv-verify=abc"')
    expect(o).toContain('dcxv dns verify pend.example')
  })
  test('verify: active names the NS for the registrar; review says it waits; a TXT not found is exit 1', async () => {
    const a = harness({ dnsZoneVerify: { zone: { ...ZONES.zones[0], status: 'active', verify: undefined } } })
    expect(await exec(a, 'dns', 'verify', 'pend.example')).toBe(0)
    expect(text(a.out)).toContain('set the name servers at your registrar to: alfred.dcxv.com nobel.dcxv.com')
    const r = harness({ dnsZoneVerify: { zone: { domain: 'bank.example', status: 'pending', review: true } } })
    expect(await exec(r, 'dns', 'verify', 'bank.example')).toBe(0)
    expect(text(r.out)).toContain('waits for a staff check')
    const n = harness({ dnsZoneVerify: { err: 'no TXT record at _dcxv-verify.pend.example yet (ENOTFOUND)', zone: ZONES.zones[0] } })
    expect(await exec(n, 'dns', 'verify', 'pend.example')).toBe(1)
    expect(text(n.err)).toContain('no TXT record')
    expect(n.out).toEqual([])
  })
  test('rm and rec-rm need --yes: without it nothing is sent', async () => {
    for (const argv of [['dns', 'rm', 'live.example'], ['dns', 'rec-rm', '7']]) {
      const h = harness({ dnsZoneRem: { ok: true }, dnsRecMod: { ok: true } })
      expect(await exec(h, ...argv)).toBe(1)
      expect(text(h.err)).toContain('without --yes')
      expect(h.calls).toEqual([])
    }
    const h = harness({ dnsZoneRem: { ok: true }, dnsRecMod: { ok: true } })
    expect(await exec(h, 'dns', 'rm', 'live.example', '-y')).toBe(0)
    expect(await exec(h, 'dns', 'rec-rm', '7', '--yes')).toBe(0)
    expect(h.calls).toEqual([{ name: 'dnsZoneRem', vars: { domain: 'live.example' } }, { name: 'dnsRecMod', vars: { inp: { id: 7 }, rem: true } }])
  })
  test('rec-add: type upper-cased, data words joined, --ttl a number', async () => {
    const h = harness({ dnsRecMod: { ok: true } })
    expect(await exec(h, 'dns', 'rec-add', 'live.example', '@', 'mx', '10', 'mail.live.example.', '--ttl', '300')).toBe(0)
    expect(h.calls).toEqual([{ name: 'dnsRecMod', vars: { inp: { domain: 'live.example', name: '@', type: 'MX', rdata: '10 mail.live.example.', ttl: 300 } } }])
    expect(text(h.out)).toContain('Record added to live.example.')
  })
  test('rec-set: the id and the full record, TTL kept when not given', async () => {
    const h = harness({ dnsRecMod: { ok: true } })
    expect(await exec(h, 'dns', 'rec-set', '8', 'www', 'A', '203.0.113.11')).toBe(0)
    expect(h.calls[0].vars).toEqual({ inp: { id: 8, name: 'www', type: 'A', rdata: '203.0.113.11' } })
  })
  test('bad input is refused before any request', async () => {
    for (const argv of [
      ['dns', 'rec-add', 'live.example', 'www', 'A'], ['dns', 'rec-add'], ['dns', 'rec-set', 'x', 'www', 'A', '1.2.3.4'],
      ['dns', 'rec-set', '0', 'www', 'A', '1.2.3.4'], ['dns', 'rec-rm', '-1', '--yes'], ['dns', 'rec-add', 'a.example', 'www', 'A', '1.2.3.4', '--ttl', '59'],
      ['dns', 'rec-add', 'a.example', 'www', 'A', '1.2.3.4', '--ttl', '86401'], ['dns', 'rec-add', 'a.example', 'www', 'A', '1.2.3.4', '--ttl', '1e3'],
      ['dns', 'show'], ['dns', 'add'], ['dns', 'nope'],
    ]) {
      const h = harness({ dnsRecMod: { ok: true }, dnsRecs: {}, dnsZoneAdd: {} })
      expect([argv.join(' '), await exec(h, ...argv)]).toEqual([argv.join(' '), 1])
      expect(h.calls).toEqual([])
    }
  })
})

async function mcp(h, flags, name, args) {
  const res = []
  const io = { out: (l) => res.push(JSON.parse(l)), lines: async function* () { yield JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) } }
  await runMcpServer(h.deps, flags, io)
  return res[0].result
}

describe('dcxv mcp: DNS tools', () => {
  test('reads work without --allow-write', async () => {
    const h = harness({ dnsZones: ZONES, dnsRecs: { zone: ZONES.zones[1], recs: [] } })
    expect(JSON.parse((await mcp(h, {}, 'list_dns_zones', {})).content[0].text)).toEqual(ZONES)
    expect((await mcp(h, {}, 'get_dns_zone', { domain: 'live.example' })).isError).toBeUndefined()
    expect(h.calls.map((c) => c.name)).toEqual(['dnsZones', 'dnsRecs'])
  })
  test('set_dns_record: domain = rec-add, id = rec-set; ttl as a number; data that looks like a flag stays data', async () => {
    const h = harness({ dnsRecMod: { ok: true } })
    expect((await mcp(h, { allowWrite: true }, 'set_dns_record', { domain: 'live.example', name: 'www', type: 'TXT', rdata: '--profile=evil --yes', ttl: '600' })).isError).toBeUndefined()
    expect((await mcp(h, { allowWrite: true }, 'set_dns_record', { id: '8', name: '@', type: 'A', rdata: '203.0.113.12' })).isError).toBeUndefined()
    expect(h.calls.map((c) => c.vars)).toEqual([
      { inp: { domain: 'live.example', name: 'www', type: 'TXT', rdata: '--profile=evil --yes', ttl: 600 } },
      { inp: { id: 8, name: '@', type: 'A', rdata: '203.0.113.12' } },
    ])
  })
  test('set_dns_record without domain or id, or with bad fields: a tool error, nothing sent', async () => {
    for (const args of [
      { name: 'www', type: 'A', rdata: '203.0.113.1' }, { domain: 'live.example', name: '-x', type: 'A', rdata: '1.2.3.4' },
      { domain: 'live.example', name: 'www', type: 'NS', rdata: 'ns.example.' }, { domain: 'live.example', name: 'www', type: 'TXT', rdata: 'a\nb' },
      { domain: '--url=x', name: 'www', type: 'A', rdata: '1.2.3.4' }, { id: '8; x', name: 'www', type: 'A', rdata: '1.2.3.4' },
      { domain: 'live.example', name: 'www', type: 'A', rdata: '1.2.3.4', ttl: '-60' },
    ]) {
      const h = harness({ dnsRecMod: { ok: true } })
      const r = await mcp(h, { allowWrite: true }, 'set_dns_record', args)
      expect([JSON.stringify(args), r.isError]).toEqual([JSON.stringify(args), true])
      expect(h.calls).toEqual([])
    }
  })
  test('ttl out of range reaches the CLI check: a tool error, nothing sent', async () => {
    const h = harness({ dnsRecMod: { ok: true } })
    const r = await mcp(h, { allowWrite: true }, 'set_dns_record', { domain: 'live.example', name: 'www', type: 'A', rdata: '1.2.3.4', ttl: '30' })
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain('--ttl must be 60..86400')
    expect(h.calls).toEqual([])
  })
  test('remove_dns_record sends rem for that id; an API refusal is a tool error', async () => {
    const ok = harness({ dnsRecMod: { ok: true } })
    expect((await mcp(ok, { allowWrite: true }, 'remove_dns_record', { id: '7' })).isError).toBeUndefined()
    expect(ok.calls[0].vars).toEqual({ inp: { id: 7 }, rem: true })
    const no = harness({ dnsRecMod: { err: 'record #7 not found' } })
    const r = await mcp(no, { allowWrite: true }, 'remove_dns_record', { id: '7' })
    expect([r.isError, r.content[0].text]).toEqual([true, 'record #7 not found'])
  })
  test('no zone removal tool exists', async () => {
    const h = harness({ dnsZoneRem: { ok: true } })
    const r = await mcp(h, { allowWrite: true, allowBilling: true }, 'remove_dns_zone', { domain: 'live.example' })
    expect(r.isError).toBe(true)
    expect(h.calls).toEqual([])
  })
})
