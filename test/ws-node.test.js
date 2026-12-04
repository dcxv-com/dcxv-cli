import { test, expect, describe } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// console.test.js runs under Bun, which replaces `ws` with its built-in: the npm package the published cli
// uses on node (engines: node >= 20) was never exercised. This runs the console's frames through it on node.
const run = spawnSync('node', [fileURLToPath(new URL('./fixtures/ws-node.mjs', import.meta.url))], { encoding: 'utf8', timeout: 30000 })
const r = run.status === 0 ? JSON.parse(run.stdout.trim().split('\n').pop()) : {}
const num = (v) => String(v).split('.').map(Number)
const atLeast = (v, min) => { const a = num(v), b = num(min); for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true }

describe('npm ws on node', () => {
  test('the fixture ran on node with the package from node_modules', () => {
    // node missing = run.error; a hang (an old ws queues the flood without end) = killed by the timeout
    expect(run.error).toBeUndefined()
    expect(run.signal).toBeNull()
    expect(run.status === 0 ? '' : run.stderr).toBe('')
    expect(run.status).toBe(0)
    expect(r.runtime).toBe('node')
    expect(r.resolved).toContain('/node_modules/ws/')
  })
  test('installed ws is past the pong DoS fix (GHSA-37g9-w4hg-h9qr, < 8.23.0) and inside the declared range', () => {
    expect(atLeast(r.version, '8.23.0')).toBe(true)
    expect(num(r.version)[0]).toBe(8)
    const range = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).dependencies.ws
    expect(atLeast(range.replace('^', ''), '8.23.0')).toBe(true)
  })
  test('version compare itself', () => {
    expect(atLeast('8.23.0', '8.23.0')).toBe(true)
    expect(atLeast('8.22.9', '8.23.0')).toBe(false)
    expect(atLeast('8.100.0', '8.23.0')).toBe(true)
    expect(atLeast('9.0.0', '8.23.0')).toBe(true)
    expect(atLeast('7.99.99', '8.23.0')).toBe(false)
  })
  test('handshake carries the subprotocol and the cookie', () => {
    expect(r.handshake).toEqual({ protocol: 'binary', cookie: 'PVEAuthCookie=x' })
  })
  test('termproxy frames round-trip', () => {
    expect(r.text).toBe('0:7:ls -la\r')
    expect(r.resize).toBe('1:100:30:')
    expect(r.ping).toBe('2')
  })
  test('multibyte frame keeps its byte length and text', () => {
    expect(r.multibyte).toBe(`0:${Buffer.byteLength('їжак €')}:їжак €`)
  })
  test('empty and 1 MiB binary frames come back intact', () => {
    expect(r.empty).toEqual({ len: 0, isBinary: true })
    expect(r.big).toEqual({ same: true, isBinary: true })
  })
  test('100 paced pings are each answered and the socket stays usable', () => {
    expect(r.pongs).toBe(100)
    expect(r.afterPings).toBe('still here')
  })
  test('a flood of 2000 pings gets the peer dropped (the fix), not queued', () => {
    expect(r.flood).toBe(1006)
  })
  test('a dropped connection closes with 1006', () => {
    expect(r.dropped).toBe(1006)
  })
  test('a refused upgrade and a closed port fail, never open', () => {
    expect(r.denied).toBe('Unexpected server response: 401')
    expect(r.refused).toBe('ECONNREFUSED')
  })
})
