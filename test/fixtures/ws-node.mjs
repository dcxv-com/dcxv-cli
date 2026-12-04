// Run by ws-node.test.js under node: the published cli runs on node with the npm `ws`, while `bun test`
// swaps `ws` for Bun's built-in. Prints one JSON line of results.
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import WebSocket, { WebSocketServer } from 'ws'
import { frameData, frameResize, FRAME_PING } from '../../src/console.js'

const require = createRequire(import.meta.url)
const out = { runtime: process.release.name, resolved: require.resolve('ws'), version: require('ws/package.json').version }

const wss = new WebSocketServer({ port: 0, verifyClient: (i) => i.req.url !== '/deny' })
await once(wss, 'listening')
const port = wss.address().port
const seen = []
wss.on('connection', (sock, req) => {
  seen.push({ protocol: sock.protocol, cookie: req.headers.cookie })
  sock.on('message', (m, isBinary) => {
    if (!isBinary && String(m) === 'kill') return sock.terminate()
    sock.send(m, { binary: isBinary })
  })
})

const open = async (path = '/') => {
  const s = new WebSocket(`ws://127.0.0.1:${port}${path}`, 'binary', { headers: { cookie: 'PVEAuthCookie=x' } })
  await once(s, 'open')
  return s
}
const echo = async (s, data) => {
  const got = once(s, 'message')
  s.send(data)
  const [m, isBinary] = await got
  return { m, isBinary }
}
const fails = (s) => new Promise((r) => { s.once('error', (e) => r(e.code || e.message)); s.once('open', () => r('opened')) })

const s = await open()
out.handshake = seen[0]
// the frames attachTerm sends, as text
out.text = String((await echo(s, frameData(Buffer.from('ls -la\r')))).m)
out.resize = String((await echo(s, frameResize(100, 30))).m)
out.ping = String((await echo(s, FRAME_PING)).m)
// frameData counts bytes: a multibyte character must survive
out.multibyte = String((await echo(s, frameData(Buffer.from('їжак €')))).m)
const empty = await echo(s, Buffer.alloc(0))
out.empty = { len: empty.m.length, isBinary: empty.isBinary }
const big = randomBytes(1 << 20)
const back = await echo(s, big)
out.big = { same: Buffer.compare(big, back.m) === 0, isBinary: back.isBinary }
// protocol pings sent one at a time are each answered, and the socket still carries data
let pongs = 0
for (let i = 0; i < 100; i++) { const p = once(s, 'pong'); s.ping(); await p; pongs++ }
out.pongs = pongs
out.afterPings = String((await echo(s, 'still here')).m)
// a flood of pings: ws >= 8.23.0 drops the peer past 60 unanswered pongs instead of queueing without bound
const f = await open()
const cut = once(f, 'close')
for (let i = 0; i < 2000; i++) f.ping()
out.flood = (await cut)[0]
// the server drops the connection: close, not a hang
const closed = once(s, 'close')
s.send('kill')
out.dropped = (await closed)[0]

out.denied = await fails(new WebSocket(`ws://127.0.0.1:${port}/deny`, 'binary'))
await new Promise((r) => wss.close(r))
out.refused = await fails(new WebSocket(`ws://127.0.0.1:${port}/`, 'binary'))
console.log(JSON.stringify(out))
