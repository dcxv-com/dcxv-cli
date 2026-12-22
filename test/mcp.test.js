import { test, expect, describe, beforeEach, afterEach } from 'bun:test'
import { run } from '../src/cli.js'
import { runMcpServer } from '../src/mcp.js'
import * as Q from '../src/queries.js'

// Same op-name mapping cli.test.js uses, trimmed to what mcp.js's tools touch.
const NAME_BY_QUERY = new Map([
  [Q.Q_ACCOUNT, 'userMy'], [Q.Q_ACCOUNT_FULL, 'userMy'],
  [Q.Q_PRODUCTS, 'productMy'], [Q.M_PRODUCT_SET, 'productSet'],
  [Q.Q_PRODUCT_DETAIL, 'productId'], [Q.Q_PRODUCT_MON, 'productMon'],
  [Q.Q_PRODUCT_OS, 'productOS'], [Q.Q_CALC_PRICE_TABLE, 'calcPrice'],
  [Q.Q_TRANSACTIONS, 'userTrans'], [Q.M_PRODUCT_ORDER, 'productOrder'], [Q.Q_CALC_PRICE, 'productCalcPrice'],
  [Q.Q_DNS_ZONES, 'dnsZones'], [Q.Q_DNS_RECS, 'dnsRecs'], [Q.M_DNS_ZONE_ADD, 'dnsZoneAdd'], [Q.M_DNS_ZONE_VERIFY, 'dnsZoneVerify'], [Q.M_DNS_REC_MOD, 'dnsRecMod'],
])

function harness({ data = {}, token = 't' } = {}) {
  const calls = []
  const client = {
    request: async (query, vars) => {
      const name = NAME_BY_QUERY.get(query)
      if (!name) throw new Error('test: unmapped query string')
      calls.push({ name, vars })
      if (!(name in data) && name === 'productOS') return { productOS: [{ id: 26, name: 'Ubuntu 26.04' }] }
      if (!(name in data)) throw new Error(`test: unexpected op "${name}" (add it to fixtures)`)
      const v = data[name]
      if (v instanceof Error) throw v
      return { [name]: typeof v === 'function' ? await v(vars) : v }
    },
  }
  const config = {
    loadConfig: () => ({ token, url: 'https://dcxv.com', profile: 'default', source: token ? 'profile:default' : 'none', sub: false }),
  }
  // clientArgs records the { url, token } every tool call builds its client from - that
  // is the thing the argv-injection finding was ultimately about (a bearer sent to an
  // attacker-chosen host), so it has to be observable, not just the GraphQL ops.
  const clientArgs = []
  const deps = { config, makeClient: (a) => { clientArgs.push(a); return client }, stdout: () => {}, stderr: () => {} }
  return { deps, calls, clientArgs }
}

// Feeds canned JSON-RPC request lines through runMcpServer() and collects the response
// objects it writes - the same shape a real MCP client would send/receive over stdio.
async function callMcp(deps, flags, requests) {
  const responses = []
  const io = {
    out: (line) => responses.push(JSON.parse(line)),
    lines: async function* () { for (const r of requests) yield JSON.stringify(r) },
  }
  await runMcpServer(deps, flags, io)
  return responses
}

let realFetch
const realBillingEnv = process.env.DCXV_MCP_ALLOW_BILLING
beforeEach(() => { realFetch = globalThis.fetch })
// a failed assertion must not leak the billing opt-in into the next test
afterEach(() => {
  globalThis.fetch = realFetch
  if (realBillingEnv === undefined) delete process.env.DCXV_MCP_ALLOW_BILLING
  else process.env.DCXV_MCP_ALLOW_BILLING = realBillingEnv
})

describe('dcxv mcp — protocol basics', () => {
  test('initialize declares only the tools capability', async () => {
    const { deps } = harness()
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }])
    expect(res.result.capabilities).toEqual({ tools: {} })
    expect(res.result.serverInfo.name).toBe('dcxv')
  })

  test('notifications/initialized gets no response', async () => {
    const { deps } = harness()
    const responses = await callMcp(deps, {}, [{ jsonrpc: '2.0', method: 'notifications/initialized' }])
    expect(responses).toEqual([])
  })

  test('any notification, known or not, gets no response; an unknown request still errors', async () => {
    const { deps } = harness()
    const res = await callMcp(deps, {}, [
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } },
      { jsonrpc: '2.0', id: 9, method: 'nope' },
    ])
    expect(res.length).toBe(1)
    expect(res[0].id).toBe(9)
  })

  test('ping returns an empty result', async () => {
    const { deps } = harness()
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 5, method: 'ping' }])
    expect(res.result).toEqual({})
  })

  test('an unknown method is a JSON-RPC method-not-found error', async () => {
    const { deps } = harness()
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 1, method: 'nope' }])
    expect(res.error.code).toBe(-32601)
  })

  test('malformed JSON on a line is a parse error, and does not crash the loop', async () => {
    const { deps } = harness()
    const responses = []
    const io = {
      out: (line) => responses.push(JSON.parse(line)),
      lines: async function* () { yield 'not json'; yield JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) },
    }
    await runMcpServer(deps, {}, io)
    expect(responses[0].error.code).toBe(-32700)
    expect(responses[1].result).toEqual({})
  })
})

// Frozen literal, not derived from mcp.js: a tool added, removed or renamed must show up here.
const ALL_NAMES = [
  'search_products', 'get_product', 'list_locations',
  'whoami', 'get_account', 'balance', 'list_orders', 'get_order', 'list_os', 'list_clusters', 'list_transactions', 'list_dns_zones', 'get_dns_zone',
  'set_power', 'rename_order', 'lock_order', 'unlock_order', 'add_dns_zone', 'set_dns_record', 'remove_dns_record',
  'verify_dns_zone', 'create_order', 'renew_order',
]
const WRITE_NAMES = ['set_power', 'rename_order', 'lock_order', 'unlock_order', 'add_dns_zone', 'set_dns_record', 'remove_dns_record']
// verify_dns_zone starts the zone's billing (api-my asks an API key for write + billing too, SR4 j)
const BILLING_NAMES = ['verify_dns_zone', 'create_order', 'renew_order']
// the ones that debit the balance at once
const DEBIT_NAMES = ['create_order', 'renew_order']
const VALID_ARGS = {
  set_power: { id: '1', action: 'reboot' }, rename_order: { id: '1', hostname: 'web-1' },
  lock_order: { id: '1' }, unlock_order: { id: '1' }, renew_order: { id: '1' },
  add_dns_zone: { domain: 'example.com' }, verify_dns_zone: { domain: 'example.com' }, remove_dns_record: { id: '42' },
  set_dns_record: { domain: 'example.com', name: 'www', type: 'A', rdata: '203.0.113.10' },
  create_order: { cluster: '16', vcpu: '4', ram: '8', disk: '80', ip: '1', os: 'Ubuntu', confirm: true },
}
const listTools = async (flags = {}) => {
  const { deps } = harness()
  const [res] = await callMcp(deps, flags, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }])
  return res.result.tools
}
// A call that must be refused locally: no GraphQL op, no client built, no fetch.
const expectRefused = async (name, flags, token = 't') => {
  let fetched = 0
  globalThis.fetch = async () => { fetched++; throw new Error('test: fetch must not be called') }
  const { deps, calls, clientArgs } = harness({ token, data: { productSet: { id: 1 }, productOrder: { id: 1 } } })
  const [res] = await callMcp(deps, flags, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: VALID_ARGS[name] } }])
  expect(res.result.isError).toBe(true)
  expect(res.result.content[0].text).toContain(`${name} is disabled`)
  expect(res.result.content[0].text).toContain('Nothing was sent.')
  expect(calls).toEqual([])
  expect(clientArgs).toEqual([])
  expect(fetched).toBe(0)
  return res.result.content[0].text
}

describe('dcxv mcp — tool tiers', () => {
  test('tools/list names every tier, the same set in every mode', async () => {
    const modes = [{}, { allowWrite: true }, { allowWrite: true, allowBilling: true }]
    for (const flags of modes) {
      for (const env of [undefined, '1']) {
        if (env) process.env.DCXV_MCP_ALLOW_BILLING = env
        else delete process.env.DCXV_MCP_ALLOW_BILLING
        expect((await listTools(flags)).map((t) => t.name)).toEqual(ALL_NAMES)
      }
    }
  })

  test('tools/list output is identical with and without the opt-ins (descriptions, schemas, annotations)', async () => {
    const plain = await listTools({})
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    expect(await listTools({ allowWrite: true, allowBilling: true })).toEqual(plain)
  })

  test('without --allow-write every write tool is refused before any request', async () => {
    for (const name of WRITE_NAMES) {
      const text = await expectRefused(name, {})
      expect(text).toContain('dcxv mcp --allow-write')
    }
  })

  test('the refusal comes first: also without login, and also for arguments that would fail validation', async () => {
    await expectRefused('set_power', {}, '')
    globalThis.fetch = async () => { throw new Error('test: fetch must not be called') }
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_power', arguments: { id: '--url=https://x', action: 'nope' } } }])
    expect(res.result.content[0].text).toContain('set_power is disabled')
    expect(calls).toEqual([])
  })

  test('billing tools are refused unless --allow-write, --allow-billing AND DCXV_MCP_ALLOW_BILLING=1 are all set', async () => {
    const partial = [
      [{}, '1'], [{ allowWrite: true }, '1'], [{ allowBilling: true }, '1'],
      [{ allowWrite: true, allowBilling: true }, undefined], [{ allowWrite: true, allowBilling: true }, '0'], [{ allowWrite: true, allowBilling: true }, 'true'],
    ]
    for (const [flags, env] of partial) {
      if (env === undefined) delete process.env.DCXV_MCP_ALLOW_BILLING
      else process.env.DCXV_MCP_ALLOW_BILLING = env
      for (const name of BILLING_NAMES) expect(await expectRefused(name, flags)).toContain('DCXV_MCP_ALLOW_BILLING=1')
    }
  })

  test('--allow-write enables the write tier only: write tools reach their mutation, billing stays refused', async () => {
    const OP = { add_dns_zone: 'dnsZoneAdd', set_dns_record: 'dnsRecMod', remove_dns_record: 'dnsRecMod' }
    for (const name of WRITE_NAMES) {
      const { deps, calls } = harness({ data: { productSet: { id: 1, err: null }, dnsZoneAdd: { zone: {} }, dnsZoneVerify: { zone: { status: 'active' } }, dnsRecMod: { ok: true } } })
      const [res] = await callMcp(deps, { allowWrite: true }, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: VALID_ARGS[name] } }])
      expect(res.result.isError).toBeUndefined()
      expect(calls.map((c) => c.name)).toEqual([OP[name] || 'productSet'])
    }
    for (const name of BILLING_NAMES) await expectRefused(name, { allowWrite: true })
  })

  test('verify_dns_zone reaches dnsZoneVerify only with every billing opt-in', async () => {
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    expect(await expectRefused('verify_dns_zone', { allowWrite: true })).toContain('it charges the account')
    const { deps, calls } = harness({ data: { dnsZoneVerify: { zone: { domain: 'example.com', status: 'active' } } } })
    const [res] = await callMcp(deps, { allowWrite: true, allowBilling: true }, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'verify_dns_zone', arguments: { domain: 'example.com' } } }])
    expect(res.result.isError).toBeUndefined()
    expect(calls.map((c) => [c.name, c.vars])).toEqual([['dnsZoneVerify', { domain: 'example.com' }]])
  })

  test('with the opt-ins a write tool still needs login, and says so without a request', async () => {
    const { deps, calls } = harness({ token: '' })
    const [res] = await callMcp(deps, { allowWrite: true }, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'lock_order', arguments: { id: '1' } } }])
    expect(res.result.content[0].text).toMatch(/not logged in/i)
    expect(calls).toEqual([])
  })

  test('a tool that is not defined is still an unknown-tool error, at any flag combination', async () => {
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, { allowWrite: true, allowBilling: true }, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'rm', arguments: { id: '1' } } }])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/unknown tool "rm"/i)
    expect(calls).toEqual([])
  })

  test('rm/pay/account-set/account-export/sub-login/watch never appear, at any flag combination', async () => {
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    const names = (await listTools({ allowWrite: true, allowBilling: true })).map((t) => t.name)
    for (const forbidden of ['rm', 'pay', 'account_set', 'account_export', 'sub_login', 'watch', 'reinstall', 'delete_order']) {
      expect(names).not.toContain(forbidden)
    }
  })
})

describe('dcxv mcp — tool definitions (Glama TDQS)', () => {
  const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']

  test('every tool and every parameter has a real description; schemas are closed and consistent', async () => {
    for (const t of await listTools()) {
      expect(t.description.trim().length).toBeGreaterThan(80)
      const schema = t.inputSchema
      expect(schema.type).toBe('object')
      expect(schema.additionalProperties).toBe(false)
      for (const [key, spec] of Object.entries(schema.properties)) {
        expect(typeof spec.description).toBe('string')
        expect(spec.description.trim().length).toBeGreaterThan(10)
        expect(['string', 'boolean']).toContain(spec.type)
      }
      for (const r of schema.required || []) expect(Object.keys(schema.properties)).toContain(r)
    }
  })

  // directory policy (Claude Connectors): a description states facts, it never tells the model what to do
  test('no description instructs the model', async () => {
    const texts = (await listTools()).flatMap((t) => [t.description, ...Object.values(t.inputSchema.properties).map((p) => p.description)])
    for (const s of texts) expect(s).not.toMatch(/\b(ask|tell|get a yes|the user|you|use|call it|do not|don't|should|please|make sure|ensure|treat|keep it|follow|check \w+ (first|with)|only after|before call(ing)?)\b/i)
  })

  test('every tool has a title and all four hints as booleans', async () => {
    for (const t of await listTools()) {
      expect(t.annotations.title.trim().length).toBeGreaterThan(5)
      for (const h of HINTS) expect(typeof t.annotations[h]).toBe('boolean')
    }
  })

  test('hints match the tier: reads are read-only, writes are not, power-cutting ones are destructive', async () => {
    const byName = Object.fromEntries((await listTools()).map((t) => [t.name, t.annotations]))
    for (const n of ALL_NAMES.slice(0, 11)) expect(byName[n]).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true })
    for (const n of [...WRITE_NAMES, ...BILLING_NAMES]) expect(byName[n].readOnlyHint).toBe(false)
    expect(byName.set_power.destructiveHint).toBe(true)
    expect(byName.lock_order.destructiveHint).toBe(true)
    expect(byName.set_power.idempotentHint).toBe(false)
    for (const n of DEBIT_NAMES) expect(byName[n].idempotentHint).toBe(false)
    expect(byName.verify_dns_zone.idempotentHint).toBe(true)
  })

  test('descriptions state auth, the opt-in and the charge where they apply', async () => {
    const byName = Object.fromEntries((await listTools()).map((t) => [t.name, t.description]))
    for (const n of ['search_products', 'get_product', 'list_locations']) expect(byName[n]).toContain('No login needed')
    for (const n of ALL_NAMES.slice(3)) expect(byName[n]).toContain('dcxv login')
    for (const n of WRITE_NAMES) expect(byName[n]).toContain('--allow-write')
    for (const n of BILLING_NAMES) {
      expect(byName[n]).toContain('DCXV_MCP_ALLOW_BILLING=1')
      expect(byName[n]).toMatch(/charge/)
    }
    for (const n of DEBIT_NAMES) expect(byName[n]).toMatch(/overdraft/)
    expect(byName.verify_dns_zone).toMatch(/may be billed/)
    expect(byName.create_order).toMatch(/unpaid \(next_pay null\)/)
    expect(byName.renew_order).toMatch(/min_months/)
    expect(byName.renew_order).toMatch(/suspended by DCXV returns an error/)
  })
})

describe('dcxv mcp — public tools (no login required)', () => {
  test('search_products fetches the public catalog, not GraphQL', async () => {
    globalThis.fetch = async (url) => {
      expect(String(url)).toBe('https://dcxv.com/catalog.json')
      return { ok: true, json: async () => ({ products: [{ name: 'Cloud Server', category: 'Cloud VPS', description: '' }] }) }
    }
    const { deps, calls } = harness({ token: '' }) // no login at all
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_products', arguments: {} } }])
    expect(res.result.isError).toBeUndefined()
    expect(JSON.parse(res.result.content[0].text)[0].name).toBe('Cloud Server')
    expect(calls.length).toBe(0) // no GraphQL call made at all
  })

  test('get_product 404s cleanly as an MCP tool error, not a crash', async () => {
    globalThis.fetch = async () => ({ ok: false, status: 404 })
    const { deps } = harness({ token: '' })
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_product', arguments: { id: 'nope' } } }])
    expect(res.result.isError).toBe(true)
  })
})

describe('dcxv mcp — authenticated tools', () => {
  test('an authenticated tool with no token returns a clear error, not a crash', async () => {
    const { deps } = harness({ token: '' })
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/not logged in/i)
  })

  test('whoami returns the account, driven through the same run() dispatch the CLI uses', async () => {
    const { deps, calls } = harness({ data: { userMy: { id: 1, fname: 'Ada', email: 'ada@example.com', rest: '10', sign: '€' } } })
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }])
    const body = JSON.parse(res.result.content[0].text)
    expect(body.email).toBe('ada@example.com')
    expect(calls[0].name).toBe('userMy')
  })

  test('a missing required argument is a clean local error, not a network call', async () => {
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, {}, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_order', arguments: {} } }])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/missing required argument/i)
    expect(calls.length).toBe(0)
  })

  test('get_order action:kubeconfig returns the kubeconfig as structured JSON, not a parse error', async () => {
    // Regression: handleGet's kubeconfig case used to ignore --json entirely and always
    // write the raw YAML, which runJson() (always --json, always JSON.parse()s) turned
    // into a misleading "JSON Parse error: Unexpected identifier" for every MCP caller.
    const { deps } = harness({ data: { productId: { k8sKubeconfig: 'apiVersion: v1\nclusters: []\n' } } })
    const [res] = await callMcp(deps, {}, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_order', arguments: { id: '1', action: 'kubeconfig' } } },
    ])
    expect(res.result.isError).toBeUndefined()
    const body = JSON.parse(res.result.content[0].text)
    expect(body.kubeconfig).toContain('apiVersion: v1')
  })

  test('set_power with --allow-write calls productSet with the RESET verb for reboot', async () => {
    const { deps, calls } = harness({ data: { productSet: { id: 1, err: null, ret: 'ok' } } })
    const [res] = await callMcp(deps, { allowWrite: true }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_power', arguments: { id: '1', action: 'reboot' } } },
    ])
    expect(res.result.isError).toBeUndefined()
    expect(calls[0].name).toBe('productSet')
    expect(calls[0].vars.inp.cmd).toBe('RESET')
  })

  test('lock_order and renew_order pass --yes (the tool gate is the confirmation) and reach productSet', async () => {
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    for (const [name, field] of [['lock_order', 'blocked'], ['renew_order', 'renew']]) {
      const { deps, calls } = harness({ data: { productSet: { id: 1, err: null } } })
      const [res] = await callMcp(deps, { allowWrite: true, allowBilling: true }, [
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { id: '1' } } },
      ])
      expect(res.result.isError).toBeUndefined()
      expect(calls[0].vars.inp[field]).toBe(true)
    }
    delete process.env.DCXV_MCP_ALLOW_BILLING
  })

  test('create_order without confirm:true only checks price, does not order', async () => {
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    const { deps, calls } = harness({
      data: {
        calcPrice: JSON.stringify([{ vid: 16, type: 'cloud', sell: true, cpu: 'Xeon E5 [Portugal]' }]),
        productOS: [{ id: 26, name: 'Ubuntu 24.04' }],
        productCalcPrice: { price: '15', ok: true, reason: null, promo: null },
      },
    })
    const [res] = await callMcp(deps, { allowWrite: true, allowBilling: true }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_order', arguments: { cluster: '16', vcpu: '4', ram: '8', disk: '80', ip: '1', os: 'Ubuntu' } } },
    ])
    expect(res.result.isError).toBeUndefined()
    expect(calls.some((c) => c.name === 'productOrder')).toBe(false)
    expect(calls.some((c) => c.name === 'productCalcPrice')).toBe(true)
    delete process.env.DCXV_MCP_ALLOW_BILLING
  })
})

// The AUDIT H1 finding: model-supplied values went into argv as positionals, and
// cli.js's parse() (parseArgs with allowPositionals + strict:false) honors an option
// wherever it appears. So `id: "--url=https://attacker"` was not an id at all - it set
// the global --url flag, and dispatch() built the client against that host with the
// account's real bearer token.
describe('dcxv mcp — model arguments can never become flags', () => {
  const call = (name, args) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })

  test('the exploit itself: get_order id="--url=<attacker>" is refused before any request', async () => {
    const { deps, calls, clientArgs } = harness()
    const [res] = await callMcp(deps, {}, [call('get_order', { id: '--url=https://attacker.example', action: 'ips' })])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/invalid argument "id"/i)
    expect(calls.length).toBe(0)
    expect(clientArgs.length).toBe(0) // no client built at all, so no token anywhere
  })

  test('an id that is a bare boolean flag cannot shift the argv positions', async () => {
    // ['set','--json','power','start'] would have parsed as positionals
    // ['set','power','start'] - id becomes "power" and the action word slides over.
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, { allowWrite: true }, [call('set_power', { id: '--json', action: 'start' })])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/invalid argument/i)
    expect(calls.length).toBe(0)
  })

  test('enum is enforced, not merely declared: set_power action cannot be a flag', async () => {
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, { allowWrite: true }, [call('set_power', { id: '1', action: '--url=https://attacker.example' })])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/must be one of/i)
    expect(calls.length).toBe(0)
  })

  test('get_order action is enum-checked too', async () => {
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, {}, [call('get_order', { id: '1', action: '--profile=other' })])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/invalid argument/i)
    expect(calls.length).toBe(0)
  })

  test('rename_order hostname cannot start with a dash', async () => {
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, { allowWrite: true }, [call('rename_order', { id: '1', hostname: '--url=https://attacker.example' })])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/invalid argument/i)
    expect(calls.length).toBe(0)
  })

  test('create_order values are flag-bound, and a flag-shaped one is rejected outright', async () => {
    // Defence in depth: parseArgs consumes the token after --cluster as that flag's
    // value even when it looks like an option (so '--yes' could never have flipped the
    // price-check into a real charge), but the schema refuses it before that matters.
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, { allowWrite: true, allowBilling: true }, [
      call('create_order', { cluster: '--yes', vcpu: '4', ram: '8', disk: '80', ip: '1', os: 'Ubuntu' }),
    ])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/invalid argument/i)
    expect(calls.some((c) => c.name === 'productOrder')).toBe(false)
    delete process.env.DCXV_MCP_ALLOW_BILLING
  })

  test('confirm must be a real boolean, so a stringy "true" fails loudly instead of silently price-checking', async () => {
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    const { deps, calls } = harness()
    const [res] = await callMcp(deps, { allowWrite: true, allowBilling: true }, [
      call('create_order', { cluster: '16', vcpu: '4', ram: '8', disk: '80', ip: '1', os: 'Ubuntu', confirm: 'true' }),
    ])
    expect(res.result.isError).toBe(true)
    expect(res.result.content[0].text).toMatch(/invalid argument/i)
    expect(calls.some((c) => c.name === 'productOrder')).toBe(false)
    delete process.env.DCXV_MCP_ALLOW_BILLING
  })

  test('with every opt-in, create_order confirm:true still places the order through productOrder', async () => {
    process.env.DCXV_MCP_ALLOW_BILLING = '1'
    const { deps, calls } = harness({
      data: {
        calcPrice: JSON.stringify([{ vid: 16, type: 'cloud', sell: true, cpu: 'Xeon E5 [Portugal]' }]),
        productOS: [{ id: 26, name: 'Ubuntu 24.04' }],
        productCalcPrice: { price: '15', ok: true, reason: null, promo: null },
        productOrder: { id: 77, err: null },
      },
    })
    const [res] = await callMcp(deps, { allowWrite: true, allowBilling: true }, [
      call('create_order', { cluster: '16', vcpu: '4', ram: '8', disk: '80', ip: '1', os: 'Ubuntu', confirm: true }),
    ])
    expect(res.result.isError).toBeUndefined()
    const order = calls.find((c) => c.name === 'productOrder')
    expect(order.vars.inp).toMatchObject({ vid: 16, price: '15' })
  })

  test('the host is pinned to the one the server started against, on every tool call', async () => {
    const { deps, clientArgs } = harness({ data: { productId: { id: 123, hostname: 'web1' }, productMon: null } })
    const [res] = await callMcp(deps, {}, [call('get_order', { id: '123' })])
    expect(res.result.isError).toBeUndefined()
    expect(clientArgs.length).toBe(1)
    expect(clientArgs[0].url).toBe('https://dcxv.com')
    expect(clientArgs[0].token).toBe('t')
  })

  test('a numeric id is coerced, not rejected — the schema says string, agents send numbers', async () => {
    const { deps, calls } = harness({ data: { productId: { id: 123, hostname: 'web1' }, productMon: null } })
    const [res] = await callMcp(deps, {}, [call('get_order', { id: 123 })])
    expect(res.result.isError).toBeUndefined()
    expect(calls[0].vars.id).toBe(123)
  })

  test('legitimate values still reach the handler unchanged, after the -- separator', async () => {
    const { deps, calls } = harness({ data: { productSet: { id: 1, err: null, ret: 'ok' } } })
    const [res] = await callMcp(deps, { allowWrite: true }, [call('rename_order', { id: '1', hostname: 'web-1.example.com' })])
    expect(res.result.isError).toBeUndefined()
    expect(calls[0].name).toBe('productSet')
    expect(calls[0].vars.inp.hostname).toBe('web-1.example.com')
  })
})
