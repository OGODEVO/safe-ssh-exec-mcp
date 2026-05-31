#!/usr/bin/env node
import { spawn } from "node:child_process"
import { existsSync, writeFileSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const DEFAULT_HOST = process.env.SSH_HOST || ""
const DEFAULT_USERNAME = process.env.SSH_USERNAME || "root"
const DEFAULT_PORT = Number(process.env.SSH_PORT || 22)
const SSH_PASSWORD = process.env.SSH_PASSWORD || ""
const SSH_KEY_FILE = process.env.SSH_KEY_FILE || ""
const SSHPASS_BIN = process.env.SSHPASS_BIN || "/opt/homebrew/bin/sshpass"
const SSH_BIN = process.env.SSH_BIN || "ssh"

let buf = Buffer.alloc(0)
process.stdin.on("data", (chunk) => { buf = Buffer.concat([buf, chunk]); processMessages() })
process.stdin.resume()

function processMessages() {
  while (true) {
    const end = buf.indexOf("\r\n\r\n")
    if (end === -1) return
    const header = buf.subarray(0, end).toString()
    const match = header.match(/Content-Length:\s*(\d+)/i)
    if (!match) { buf = buf.subarray(end + 4); continue }
    const len = Number(match[1])
    const start = end + 4
    if (buf.length < start + len) return
    const body = buf.subarray(start, start + len).toString()
    handle(JSON.parse(body)).catch((err) => process.stderr.write(`${err?.stack || err}\n`))
    buf = buf.subarray(start + len)
  }
}

async function handle(msg) {
  if (!msg.id) return
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "ssh-exec", version: "0.1.0" } } })
    return
  }
  if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{
      name: "ssh_exec",
      description: "Execute a command on a remote host over SSH. Credentials are env-only: SSH_PASSWORD or SSH_KEY_FILE. No password argument is accepted, so agents cannot leak secrets in tool calls.",
      inputSchema: {
        type: "object",
        properties: {
          host: { type: "string", description: "Remote host or IP. Defaults to SSH_HOST env var." },
          username: { type: "string", description: "SSH username. Defaults to SSH_USERNAME or root." },
          port: { type: "number", description: "SSH port. Defaults to SSH_PORT or 22." },
          command: { type: "string", description: "Command to execute remotely." },
          timeout: { type: "number", description: "Timeout in milliseconds. Default 120000." },
          useKeyFile: { type: "string", description: "Optional explicit private key path. Otherwise SSH_KEY_FILE env var is used if set." }
        },
        required: ["command"],
        additionalProperties: false
      }
    }] } })
    return
  }
  if (msg.method === "tools/call") {
    const params = msg.params || {}
    if (params.name !== "ssh_exec") { sendErr(msg.id, -32602, "Unknown tool"); return }
    const args = params.arguments || {}
    const result = await runSsh(args)
    send({ jsonrpc: "2.0", id: msg.id, result })
    return
  }
  sendErr(msg.id, -32601, "Method not found")
}

function runSsh(args) {
  return new Promise((resolve) => {
    const host = args.host || DEFAULT_HOST
    const username = args.username || DEFAULT_USERNAME
    const port = Number(args.port || DEFAULT_PORT)
    const command = args.command
    const timeout = Number(args.timeout || 120000)
    const keyFile = args.useKeyFile || SSH_KEY_FILE || ""

    if (!host) { resolve(errorResult("Missing host. Provide host argument or SSH_HOST env var.")); return }
    if (!command) { resolve(errorResult("Missing command.")); return }

    const baseArgs = [
      "-o", "StrictHostKeyChecking=no",
      "-o", "ConnectTimeout=10",
      "-p", String(port),
      `${username}@${host}`,
      command
    ]

    const env = { ...process.env }
    let child
    let passwordFile = ""

    if (keyFile && existsSync(keyFile)) {
      child = spawn(SSH_BIN, ["-i", keyFile, ...baseArgs], { env, stdio: ["ignore", "pipe", "pipe"] })
    } else if (SSH_PASSWORD) {
      passwordFile = join(tmpdir(), `.ssh_exec_mcp_${process.pid}_${Date.now()}`)
      try { writeFileSync(passwordFile, SSH_PASSWORD, { mode: 0o600 }) } catch (err) { resolve(errorResult(`Could not create password file: ${err.message}`)); return }
      child = spawn(SSHPASS_BIN, ["-f", passwordFile, SSH_BIN, ...baseArgs], { env, stdio: ["ignore", "pipe", "pipe"] })
    } else {
      child = spawn(SSH_BIN, baseArgs, { env, stdio: ["ignore", "pipe", "pipe"] })
    }

    let settled = false
    let stdout = ""
    let stderr = ""
    const cleanup = () => { if (passwordFile) { try { unlinkSync(passwordFile) } catch {} } }
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      resolve(result)
    }
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM") } catch {}
      finish(errorResult(`SSH timeout after ${timeout}ms`))
    }, timeout)

    child.stdout.on("data", (data) => { stdout += data.toString() })
    child.stderr.on("data", (data) => { stderr += data.toString() })
    child.on("error", (err) => finish(errorResult(`SSH spawn error: ${err.message}`)))
    child.on("close", (code, signal) => {
      if (signal) { finish(errorResult(`SSH killed by signal ${signal}`)); return }
      if (code !== 0) {
        const message = code === 255 ? "SSH connection error: authentication failed or host unreachable" : `SSH error (exit ${code}): ${stderr.trim()}`
        finish(errorResult(message))
        return
      }
      const text = [stdout ? `STDOUT:\n${stdout.trim()}` : "", stderr ? `STDERR:\n${stderr.trim()}` : "", `EXIT CODE: ${code}`].filter(Boolean).join("\n\n")
      finish({ content: [{ type: "text", text: text || "(no output)" }], isError: false })
    })
  })
}

function errorResult(text) { return { content: [{ type: "text", text }], isError: true } }
function sendErr(id, code, message) { send({ jsonrpc: "2.0", id, error: { code, message } }) }
function send(obj) {
  const body = JSON.stringify(obj)
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`)
}
