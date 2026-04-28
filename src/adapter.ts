/**
 * bun-dap-adapter
 *
 * Standalone DAP (Debug Adapter Protocol) wrapper around Bun's debugger.
 * Reads DAP messages from stdin, writes DAP messages to stdout.
 *
 * Protocol framing (DAP standard):
 *   Content-Length: <N>\r\n\r\n<JSON>
 *
 * Internal contract from bun-debug-adapter-protocol/adapter.ts:
 *   - emit('Adapter.request', msg)  ← when client sends a request
 *   - on('Adapter.response', msg)   ← responses to forward to client
 *   - on('Adapter.event', msg)      ← events to forward to client
 *   - on('Adapter.reverseRequest')  ← reverse requests (rare)
 */

import { WebSocketDebugAdapter, getAvailablePort, getRandomId } from "bun-debug-adapter-protocol";
import type { DAP } from "bun-debug-adapter-protocol";
// ─────────────────────────────────────────────────────────────────────
// DAP wire protocol: read/write framed messages over stdio
// ─────────────────────────────────────────────────────────────────────

let inputBuffer = Buffer.alloc(0);

function writeMessage(msg: object): void {
  const json = JSON.stringify(msg);
  const payload = Buffer.from(json, "utf8");
  const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, "utf8");
  process.stdout.write(Buffer.concat([header, payload]));
}

function tryParseMessages(): object[] {
  const messages: object[] = [];
  while (true) {
    const headerEnd = inputBuffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) break;

    const header = inputBuffer.slice(0, headerEnd).toString("utf8");
    const match = header.match(/Content-Length:\s*(\d+)/i);
    if (!match) {
      log(`malformed header: ${header}`);
      inputBuffer = inputBuffer.slice(headerEnd + 4);
      continue;
    }

    const contentLength = parseInt(match[1]!, 10);
    const totalLength = headerEnd + 4 + contentLength;
    if (inputBuffer.length < totalLength) break;

    const body = inputBuffer.slice(headerEnd + 4, totalLength).toString("utf8");
    inputBuffer = inputBuffer.slice(totalLength);

    try {
      messages.push(JSON.parse(body));
    } catch (err) {
      log(`failed to parse JSON: ${err}, body=${body}`);
    }
  }
  return messages;
}

// ─────────────────────────────────────────────────────────────────────
// Logging (to stderr so it doesn't pollute the DAP stream on stdout)
// ─────────────────────────────────────────────────────────────────────

function log(...args: unknown[]): void {
  if (process.env.BUN_DAP_DEBUG) {
    process.stderr.write(`[bun-dap-adapter] ${args.join(" ")}\n`);
  }
}

// ─────────────────────────────────────────────────────────────────────
// Adapter setup
// ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // Always use TCP. Unix sockets (ws+unix://) are not supported by the 'ws'
  // npm package that the vendored inspector depends on; only Bun's native
  // WebSocket supports them. TCP works everywhere.
  const port = await getAvailablePort();
  const url = `ws://127.0.0.1:${port}/${getRandomId()}`;

  log(`inspector url: ${url}`);

  const adapter = new WebSocketDebugAdapter(url);

  // Wire adapter → stdout
  adapter.on("Adapter.response", (msg: DAP.Response) => {
    log(`<- response`, msg.command, msg.request_seq);
    writeMessage(msg);
  });

  adapter.on("Adapter.event", (msg: DAP.Event) => {
    log(`<- event`, msg.event);
    writeMessage(msg);
  });

  adapter.on("Adapter.reverseRequest", (msg: DAP.Request) => {
    log(`<- reverseRequest`, msg.command);
    writeMessage(msg);
  });

  adapter.on("Adapter.error", (err: Error) => {
    log(`adapter error: ${err.message}`);
    process.stderr.write(`[bun-dap-adapter] ERROR ${err.stack ?? err.message}\n`);
  });

  // Wire stdin → adapter
  process.stdin.on("data", (chunk: Buffer) => {
    inputBuffer = Buffer.concat([inputBuffer, chunk]);
    for (const msg of tryParseMessages()) {
      const m = msg as DAP.Request;

      // ─── Fix for non-VSCode clients (nvim-dap, etc.) ───────────
      // Bun's adapter (vendor/bun-debug-adapter-protocol/src/debugger/adapter.ts:498-501)
      // auto-calls configurationDone() during initialize if the client doesn't
      // declare supportsConfigurationDoneRequest AND clientID !== "vscode".
      // This makes Bun start executing immediately, before the client has a
      // chance to send setBreakpoints, so breakpoints miss on the first run.
      //
      // Fix: spoof clientID as "vscode" so Bun trusts that the client will
      // properly send configurationDone after setting breakpoints.
      if (m.command === "initialize" && m.arguments) {
        const args = m.arguments as Record<string, unknown>;
        if (args.clientID !== "vscode") {
          log(`!! spoofing clientID '${args.clientID}' → 'vscode' (was '${args.clientID}')`);
          args.clientID = "vscode";
        }
      }

      log(`-> request`, m.command, m.seq);
      adapter.emit("Adapter.request", m);
    }
  });

  process.stdin.on("end", () => {
    log("stdin closed, exiting");
    process.exit(0);
  });

  process.on("SIGTERM", () => process.exit(0));
  process.on("SIGINT", () => process.exit(0));

  log("ready");
}

main().catch(err => {
  process.stderr.write(`[bun-dap-adapter] fatal: ${err.stack ?? err.message ?? err}\n`);
  process.exit(1);
});
