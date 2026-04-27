#!/usr/bin/env bun
/**
 * Attach test: run `bun --inspect-wait` separately, parse the URL it
 * prints, then have the adapter attach to it. This is the flow needed for
 * snab-v3 (and any process started outside the editor).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { EventEmitter } from "node:events";

const adapterPath = resolve(import.meta.dirname, "..", "src", "adapter.ts");
const fixturePath = resolve(import.meta.dirname, "fixtures", "hello.ts");

class DapClient extends EventEmitter {
  private child: ChildProcess;
  private buf = Buffer.alloc(0);
  private seq = 1;
  private pending = new Map<number, (resp: any) => void>();

  constructor() {
    super();
    this.child = spawn("bun", ["run", adapterPath], {
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, BUN_DAP_DEBUG: process.env.BUN_DAP_DEBUG ?? "" },
    });
    this.child.stdout!.on("data", chunk => this.onData(chunk));
    this.child.on("exit", code => this.emit("exit", code));
  }
  private onData(chunk: Buffer) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (true) {
      const headerEnd = this.buf.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;
      const header = this.buf.slice(0, headerEnd).toString();
      const len = parseInt(header.match(/Content-Length:\s*(\d+)/i)?.[1] ?? "0", 10);
      const total = headerEnd + 4 + len;
      if (this.buf.length < total) break;
      const body = JSON.parse(this.buf.slice(headerEnd + 4, total).toString());
      this.buf = this.buf.slice(total);
      if (body.type === "response") {
        const cb = this.pending.get(body.request_seq);
        if (cb) { this.pending.delete(body.request_seq); cb(body); }
      } else if (body.type === "event") {
        this.emit("event", body);
        this.emit(`event:${body.event}`, body);
      }
    }
  }
  request(command: string, args?: any): Promise<any> {
    const seq = this.seq++;
    const json = JSON.stringify({ seq, type: "request", command, arguments: args ?? {} });
    const payload = Buffer.from(json, "utf8");
    this.child.stdin!.write(`Content-Length: ${payload.length}\r\n\r\n`);
    this.child.stdin!.write(payload);
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(seq); rej(new Error(`'${command}' timed out`)); }, 10_000);
      this.pending.set(seq, resp => { clearTimeout(t); resp.success ? res(resp) : rej(new Error(`'${command}' failed: ${resp.message}`)); });
    });
  }
  waitForEvent(name: string, timeoutMs = 15_000): Promise<any> {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`event '${name}' did not arrive in ${timeoutMs}ms`)), timeoutMs);
      this.once(`event:${name}`, e => { clearTimeout(t); res(e); });
    });
  }
  kill() { this.child.kill(); }
}

function ok(s: string) { console.log(`  ✓ ${s}`); }
function info(s: string, d?: unknown) { console.log(`    ${s}`, d ?? ""); }

async function run() {
  console.log("Attach test: bun-dap-adapter attaches to bun --inspect-wait");
  console.log(`  fixture: ${fixturePath}\n`);

  // 1. Start bun --inspect-wait separately and grab its URL from stderr.
  // It prints lines like:
  //   Listening:
  //     ws://localhost:6499/abc123
  // (the URL goes to stderr, not stdout)
  const bun = spawn("bun", ["--inspect-wait", fixturePath], { stdio: ["ignore", "pipe", "pipe"] });
  const inspectorUrl: string = await new Promise<string>((resolveUrl, rejectUrl) => {
    const t = setTimeout(() => rejectUrl(new Error("bun --inspect-wait did not announce a URL")), 5000);
    let resolved = false;
    const onChunk = (chunk: Buffer) => {
      if (resolved) return;
      const s = chunk.toString();
      const m = s.match(/(ws:\/\/[^\s"]+)/);
      if (m) {
        resolved = true;
        clearTimeout(t);
        resolveUrl(m[1]);
      }
    };
    bun.stdout!.on("data", onChunk);
    bun.stderr!.on("data", onChunk);
  });
  ok(`bun --inspect-wait started`);
  info("URL:", inspectorUrl);

  // 2. Spin up the adapter and attach
  const client = new DapClient();
  await client.request("initialize", {
    clientID: "attach-test", adapterID: "bun", pathFormat: "path",
    linesStartAt1: true, columnsStartAt1: true,
  });
  ok("initialize");

  const attachPromise = client.request("attach", { url: inspectorUrl });
  await client.waitForEvent("initialized");
  ok("'initialized' event received");

  await client.request("setBreakpoints", {
    source: { path: fixturePath },
    breakpoints: [{ line: 11 }],
  });
  ok("setBreakpoints");

  await client.request("setExceptionBreakpoints", { filters: ["debugger"] });

  // IMPORTANT: register the listener BEFORE configurationDone, because the
  // 'stopped' event can arrive before our request completes (the inspector
  // is faster than our request/response round-trip).
  const stoppedPromise = client.waitForEvent("stopped");

  await client.request("configurationDone");
  ok("configurationDone");
  await attachPromise;
  ok("attach completed");

  const stopped = await stoppedPromise;
  ok(`'stopped' event - reason: ${stopped.body.reason}`);

  const stack = await client.request("stackTrace", { threadId: stopped.body.threadId, startFrame: 0, levels: 1 });
  info("top frame:", `${stack.body.stackFrames[0]?.name} @ line ${stack.body.stackFrames[0]?.line}`);

  // Same race for the second stop
  const stopped2Promise = client.waitForEvent("stopped");
  await client.request("continue", { threadId: stopped.body.threadId });
  ok("continue");

  const stopped2 = await stopped2Promise;
  ok(`'stopped' event #2 - reason: ${stopped2.body.reason}`);
  await client.request("continue", { threadId: stopped2.body.threadId });
  await client.request("disconnect", { terminateDebuggee: true });
  ok("disconnect");

  client.kill();
  bun.kill();

  console.log("\n✅ ATTACH TEST PASSED");
  process.exit(0);
}

run().catch(err => {
  console.error("\n❌ TEST FAILED:", err.message);
  process.exit(1);
});
