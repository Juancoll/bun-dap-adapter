#!/usr/bin/env bun
/**
 * Smoke test: send an `initialize` request to the adapter and check the response.
 * Run: BUN_DAP_DEBUG=1 bun run scripts/smoke-test.ts
 */

import { spawn } from "node:child_process";
import { resolve } from "node:path";

const adapterPath = resolve(import.meta.dirname, "..", "src", "adapter.ts");

const child = spawn("bun", ["run", adapterPath], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, BUN_DAP_DEBUG: process.env.BUN_DAP_DEBUG ?? "" },
});

let buf = Buffer.alloc(0);
let receivedResponse = false;

child.stdout.on("data", (chunk: Buffer) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const headerEnd = buf.indexOf("\r\n\r\n");
    if (headerEnd === -1) break;
    const header = buf.slice(0, headerEnd).toString();
    const len = parseInt(header.match(/Content-Length:\s*(\d+)/i)?.[1] ?? "0", 10);
    const total = headerEnd + 4 + len;
    if (buf.length < total) break;
    const body = buf.slice(headerEnd + 4, total).toString();
    buf = buf.slice(total);
    console.log("\n=== adapter -> us ===");
    console.log(JSON.parse(body));
    receivedResponse = true;
  }
});

function send(msg: object) {
  const json = JSON.stringify(msg);
  const payload = Buffer.from(json, "utf8");
  console.log("\n=== us -> adapter ===");
  console.log(msg);
  child.stdin.write(`Content-Length: ${payload.length}\r\n\r\n`);
  child.stdin.write(payload);
}

// Give the adapter a moment to boot
await new Promise(r => setTimeout(r, 200));

send({
  seq: 1,
  type: "request",
  command: "initialize",
  arguments: {
    clientID: "smoke-test",
    clientName: "smoke",
    adapterID: "bun",
    pathFormat: "path",
    linesStartAt1: true,
    columnsStartAt1: true,
    supportsVariableType: true,
    supportsVariablePaging: false,
    supportsRunInTerminalRequest: false,
    locale: "en",
  },
});

// Wait up to 3s for a response
await new Promise(r => setTimeout(r, 3000));

if (!receivedResponse) {
  console.error("\n[FAIL] No response received from adapter");
  child.kill();
  process.exit(1);
}

console.log("\n[OK] Adapter responded");
child.kill();
process.exit(0);
