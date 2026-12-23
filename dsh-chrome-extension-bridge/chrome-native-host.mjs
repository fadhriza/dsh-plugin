#!/usr/bin/env node
/**
 * Chrome Native Messaging Host (`com.deepseek.harness.chrome`)
 *
 * Implements Chrome's 4-byte little-endian uint32 length-prefixed JSON protocol
 * so the "DeepSeek in Chrome" extension can check bridge health and wake/launch
 * DeepSeek Harness.app directly from Chrome.
 */

import { spawn } from 'node:child_process'

const BRIDGE_URL = process.env.DSH_CHROME_BRIDGE_URL || 'http://127.0.0.1:18792'

function writeNativeMessage(obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8')
  const header = Buffer.alloc(4)
  header.writeUInt32LE(json.length, 0)
  process.stdout.write(Buffer.concat([header, json]))
}

async function checkBridge() {
  try {
    const res = await fetch(`${BRIDGE_URL}/health`, { signal: AbortSignal.timeout(1500) })
    if (res.ok) return { running: true, health: await res.json() }
  } catch {}
  return { running: false }
}

async function handleMessage(msg) {
  const action = msg?.action || 'status'

  if (action === 'launch_host') {
    const status = await checkBridge()
    if (status.running) {
      return { ok: true, alreadyRunning: true, bridgeUrl: 'ws://127.0.0.1:18792' }
    }
    try {
      const child = spawn('/usr/bin/open', ['-a', 'DeepSeek Harness'], {
        detached: true,
        stdio: 'ignore',
      })
      child.unref()
      return { ok: true, launched: true, bridgeUrl: 'ws://127.0.0.1:18792' }
    } catch (err) {
      return { ok: false, error: String(err?.message || err) }
    }
  }

  const status = await checkBridge()
  return { ok: true, ...status, bridgeUrl: 'ws://127.0.0.1:18792' }
}

let buffer = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  while (buffer.length >= 4) {
    const msgLen = buffer.readUInt32LE(0)
    if (msgLen > 4 * 1024 * 1024) process.exit(1)
    if (buffer.length < 4 + msgLen) break
    const payload = buffer.subarray(4, 4 + msgLen).toString('utf8')
    buffer = buffer.subarray(4 + msgLen)
    let parsed = {}
    try { parsed = JSON.parse(payload) } catch {}
    handleMessage(parsed).then((resp) => {
      writeNativeMessage(resp)
    }).catch((err) => {
      writeNativeMessage({ ok: false, error: String(err?.message || err) })
    })
  }
})
