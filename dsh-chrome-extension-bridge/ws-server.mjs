/**
 * Minimal zero-dependency RFC 6455 WebSocket + HTTP server for local loopback (127.0.0.1).
 * Supports fragmented frames, masked client payloads up to 32 MB (for Retina tab screenshots),
 * and automatic ping/pong keepalive.
 */

import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024

function encodeFrame(opcode, payloadBuf) {
  const len = payloadBuf.length
  let header
  if (len < 126) {
    header = Buffer.allocUnsafe(2)
    header[0] = 0x80 | opcode
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.allocUnsafe(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payloadBuf])
}

export class LocalWebSocketClient extends EventEmitter {
  constructor(socket, id) {
    super()
    this.socket = socket
    this.id = id
    this.role = 'unknown'
    this.meta = {}
    this.closed = false
    this._buf = Buffer.alloc(0)
    this._fragments = []
    this._fragmentOpcode = 0

    socket.on('data', (chunk) => this._onData(chunk))
    socket.on('close', () => this._cleanup())
    socket.on('error', () => this._cleanup())
  }

  sendJSON(obj) {
    if (this.closed || this.socket.destroyed) return false
    try {
      const payload = Buffer.from(JSON.stringify(obj), 'utf8')
      this.socket.write(encodeFrame(0x1, payload))
      return true
    } catch {
      return false
    }
  }

  ping() {
    if (this.closed || this.socket.destroyed) return
    try {
      this.socket.write(encodeFrame(0x9, Buffer.alloc(0)))
    } catch {}
  }

  close() {
    if (this.closed) return
    try {
      this.socket.write(encodeFrame(0x8, Buffer.alloc(0)))
    } catch {}
    this.socket.end()
    this._cleanup()
  }

  _cleanup() {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }

  _onData(chunk) {
    this._buf = this._buf.length === 0 ? chunk : Buffer.concat([this._buf, chunk])
    while (this._buf.length >= 2) {
      const b0 = this._buf[0]
      const b1 = this._buf[1]
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2

      if (payloadLen === 126) {
        if (this._buf.length < 4) return
        payloadLen = this._buf.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (this._buf.length < 10) return
        const bigLen = this._buf.readBigUInt64BE(2)
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close()
          return
        }
        payloadLen = Number(bigLen)
        offset = 10
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close()
        return
      }

      const maskLen = masked ? 4 : 0
      const frameEnd = offset + maskLen + payloadLen
      if (this._buf.length < frameEnd) return

      let payload = this._buf.subarray(offset + maskLen, frameEnd)
      if (masked) {
        const mask = this._buf.subarray(offset, offset + 4)
        const unmasked = Buffer.allocUnsafe(payloadLen)
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3]
        }
        payload = unmasked
      } else {
        payload = Buffer.from(payload)
      }

      this._buf = this._buf.subarray(frameEnd)

      if (opcode === 0x8) {
        this.close()
        return
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        if (!this.closed && !this.socket.destroyed) {
          try { this.socket.write(encodeFrame(0xa, payload)) } catch {}
        }
        continue
      }
      if (opcode === 0xa) {
        continue
      }

      if (opcode === 0x0) {
        this._fragments.push(payload)
        if (fin) {
          const full = Buffer.concat(this._fragments)
          this._fragments = []
          this._emitMessage(this._fragmentOpcode, full)
        }
      } else {
        if (fin) {
          this._emitMessage(opcode, payload)
        } else {
          this._fragmentOpcode = opcode
          this._fragments = [payload]
        }
      }
    }
  }

  _emitMessage(opcode, payload) {
    if (opcode !== 0x1) return
    try {
      const msg = JSON.parse(payload.toString('utf8'))
      this.emit('message', msg)
    } catch (err) {
      this.emit('parse-error', err)
    }
  }
}

export function createLocalBridgeServer({ host = '127.0.0.1', port = 18792, onHttpRequest, onConnection }) {
  let nextId = 1
  const clients = new Set()

  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    Promise.resolve(onHttpRequest(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }))
      }
    })
  })

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    if (!key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')
      socket.destroy()
      return
    }
    const accept = createHash('sha1').update(key + WS_GUID).digest('base64')
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'))

    const client = new LocalWebSocketClient(socket, `ws-${nextId++}`)
    clients.add(client)
    client.on('close', () => clients.delete(client))
    onConnection(client, req)
  })

  const pingTimer = setInterval(() => {
    for (const c of clients) c.ping()
  }, 20_000)
  pingTimer.unref?.()

  return {
    server,
    clients,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          resolve({ host, port })
        })
      })
    },
    async close() {
      clearInterval(pingTimer)
      for (const c of [...clients]) c.close()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}
