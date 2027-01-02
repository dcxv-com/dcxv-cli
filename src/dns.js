// `dcxv dns ...`: the account's DNS zones (free while an A / AAAA points to a paid server of the account, else 3 EUR a month per zone; api-my
// lib/dns-client.js holds every rule). An answer with `err` is always an error (exit 1),
// also under --json: a refusal is never printed as data that looks like success.
import { DcxvError } from './client.js'
import { color, formatJson, formatTable, formatKeyVals } from './output.js'
import {
  Q_DNS_ZONES, Q_DNS_RECS, M_DNS_ZONE_ADD, M_DNS_ZONE_VERIFY, M_DNS_ZONE_REM, M_DNS_REC_MOD,
} from './queries.js'

export const DNS_USAGE = `Usage:
  dcxv dns [ls]                                   Your zones, their status and next step
  dcxv dns show <domain>                          The zone's records
  dcxv dns add <domain>                           Add a zone (prints the TXT record that proves it)
  dcxv dns verify <domain>                        Check the TXT record; activates the zone
  dcxv dns rm <domain> --yes                      Remove the zone and all its records
  dcxv dns rec-add <domain> <name> <type> <data> [--ttl <s>]
  dcxv dns rec-set <record-id> <name> <type> <data> [--ttl <s>]
  dcxv dns rec-rm <record-id> --yes
Types: A AAAA CNAME MX TXT SRV CAA; name @ = the domain itself; TTL 60-86400.`

const one = (r, field) => {
  let v = r?.[field]
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { throw new DcxvError('The server answered something unreadable: check with "dcxv dns" before trying again.') } }
  if (!v) throw new DcxvError('The server returned no result: check with "dcxv dns" before trying again.')
  if (v.err) throw new DcxvError(v.err)
  return v
}
const usage = () => { throw new DcxvError(DNS_USAGE) }
const recId = (s) => {
  if (!/^[1-9][0-9]{0,9}$/.test(String(s ?? ''))) throw new DcxvError(`Not a record id: "${s ?? ''}" (the ID column of "dcxv dns show <domain>").`)
  return +s
}
const ttlOf = (flags) => {
  if (flags.ttl === undefined) return {}
  const t = String(flags.ttl)
  if (!/^[0-9]{2,5}$/.test(t) || +t < 60 || +t > 86400) throw new DcxvError(`--ttl must be 60..86400 seconds (got "${t}").`)
  return { ttl: +t }
}
// record data may hold spaces (MX "10 mail.example.com.", SRV, CAA): the rest of the words
const rec = (p, flags) => {
  const [name, type, ...data] = p
  if (!name || !type || !data.length) usage()
  return { name, type: type.toUpperCase(), rdata: data.join(' '), ...ttlOf(flags) }
}

// the one thing the zone waits for, in the portal's words
export function nextStep(z, nses) {
  const ns = (z.nses?.length ? z.nses : nses || []).join(' ')
  if (z.status === 'pending' && z.review) return 'proven, waiting for a staff check'
  if (z.status === 'pending' && z.verify) return `add TXT ${z.verify.name} "${z.verify.value}" at your current DNS provider, then: dcxv dns verify ${z.domain}`
  if (z.status === 'active' && z.ns_ok === false) return `set the name servers at your registrar to: ${ns}`
  if (z.status === 'active') return z.ns_ok ? 'live' : 'served (delegation not checked)'
  if (z.status === 'lapsed') return 'not served: unpaid, 3 EUR a month (top up the balance, or point it to your server)'
  if (z.status === 'suspended') return 'suspended by DCXV: write to support'
  return ''
}

export async function handleDns(client, positionals, flags, io) {
  const sub = (positionals[1] || 'ls').toLowerCase()
  const p = positionals.slice(2)
  const json = (v) => io.out(formatJson(v))
  switch (sub) {
    case 'ls':
    case 'list': {
      const r = one(await client.request(Q_DNS_ZONES), 'dnsZones')
      if (flags.json) return void json(r)
      io.out(formatTable(r.zones || [], [
        { key: 'domain', label: 'DOMAIN' },
        { key: 'status', label: 'STATUS' },
        { key: 'recs', label: 'RECORDS' },
        { key: 'step', label: 'NEXT', fmt: (_, z) => nextStep(z, r.nses) },
      ]))
      if (r.nses?.length) io.out(color.dim(`Name servers: ${r.nses.join(' ')}`))
      return
    }
    case 'show': {
      const domain = p[0] || usage()
      const r = one(await client.request(Q_DNS_RECS, { domain }), 'dnsRecs')
      if (flags.json) return void json(r)
      io.out(formatKeyVals([['Zone', r.zone?.domain], ['Status', r.zone?.status], ['Next', r.zone && nextStep(r.zone)], ['Name servers', r.zone?.nses?.join(' ')]]))
      io.out(formatTable(r.recs || [], [
        { key: 'id', label: 'ID' },
        { key: 'name', label: 'NAME' },
        { key: 'ttl', label: 'TTL', fmt: (v) => (v ? String(v) : '-') },
        { key: 'type', label: 'TYPE' },
        { key: 'rdata', label: 'DATA' },
      ]))
      return
    }
    case 'add': {
      const domain = p[0] || usage()
      const r = one(await client.request(M_DNS_ZONE_ADD, { domain }), 'dnsZoneAdd')
      if (flags.json) return void json(r)
      const v = r.zone?.verify
      io.out(color.green(`Added ${r.zone?.domain || domain}: pending, not served yet.`))
      if (v) io.out(`At the DNS provider that serves ${domain} now (keep its name servers for now) add:\n  ${v.name}  ${v.type}  "${v.value}"\nthen run: dcxv dns verify ${domain}`)
      return
    }
    case 'verify': {
      const domain = p[0] || usage()
      const r = one(await client.request(M_DNS_ZONE_VERIFY, { domain }), 'dnsZoneVerify')
      if (flags.json) return void json(r)
      const z = r.zone || {}
      if (z.review) return void io.out(color.yellow(`${domain} is proven; it waits for a staff check before it is served.`))
      if (z.status !== 'active') throw new DcxvError(`${domain} is ${z.status || 'not active'}.`)
      io.out(color.green(`${domain} is active and served on ${(z.nses || []).join(' ')}.`))
      io.out(`Add its records (dcxv dns rec-add), then set the name servers at your registrar to: ${(z.nses || []).join(' ')}`)
      return
    }
    case 'rm': {
      const domain = p[0] || usage()
      if (!flags.yes) throw new DcxvError(`Refusing to remove ${domain} and all its records without --yes.`)
      const r = one(await client.request(M_DNS_ZONE_REM, { domain }), 'dnsZoneRem')
      if (flags.json) return void json(r)
      return void io.out(color.green(`Removed ${domain}.`))
    }
    case 'rec-add': {
      const [domain, ...rest] = p
      if (!domain) usage()
      const r = one(await client.request(M_DNS_REC_MOD, { inp: { domain, ...rec(rest, flags) } }), 'dnsRecMod')
      if (flags.json) return void json(r)
      return void io.out(color.green(`Record added to ${domain}.`))
    }
    case 'rec-set': {
      const [id, ...rest] = p
      const r = one(await client.request(M_DNS_REC_MOD, { inp: { id: recId(id), ...rec(rest, flags) } }), 'dnsRecMod')
      if (flags.json) return void json(r)
      return void io.out(color.green(`Record ${id} saved.`))
    }
    case 'rec-rm': {
      const id = recId(p[0])
      if (!flags.yes) throw new DcxvError(`Refusing to remove record ${id} without --yes.`)
      const r = one(await client.request(M_DNS_REC_MOD, { inp: { id }, rem: true }), 'dnsRecMod')
      if (flags.json) return void json(r)
      return void io.out(color.green(`Record ${id} removed.`))
    }
    default:
      throw new DcxvError(`Unknown dns command "${sub}".\n${DNS_USAGE}`)
  }
}
