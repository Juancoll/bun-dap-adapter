#!/usr/bin/env bun
/**
 * Integration test: full DAP session against a real Bun process.
 *
 * Sequence:
 *   1. Spawn the adapter
 *   2. initialize
 *   3. launch (which the adapter should turn into spawning bun --inspect)
 *   4. setBreakpoints
 *   5. configurationDone
 *   6. Wait for 'stopped' event
 *   7. stackTrace
 *   8. scopes + variables
 *   9. continue
 *  10. Wait for 'terminated' event
 *
 * Run: BUN_DAP_DEBUG=1 bun run scripts/integration-test.ts
 */

import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { EventEmitter } from "node:events";

const adapterPath = resolve(import.meta.dirname, "..", "src", "adapter.ts");
const fixturePath = resolve(import.meta.dirname, "fixtures", "hello.ts");

// ─────────────────────────────────────────────────────────────────────
// Tiny DAP client over a child process
// ─────────────────────────────────────────────────────────────────────

class DapClient extends EventEmitter {
  private child: ChildProcess;
  private buf = Buffer.alloc(0);
  private seq = 1;
  private pending = new Map<number, (resp: any) => void>();

  constructor() {
    super();
    // If BUN_DAP_ADAPTER_BIN is set, run the compiled binary instead of
    // `bun run src/adapter.ts`. Useful to validate the bundled artifact.
    const bin = process.env.BUN_DAP_ADAPTER_BIN;
    if (bin) {
      this.child = spawn(bin, [], {
        stdio: ["pipe", "pipe", "inherit"],
        env: { ...process.env, BUN_DAP_DEBUG: process.env.BUN_DAP_DEBUG ?? "" },
      });
    } else {
      this.child = spawn("bun", ["run", adapterPath], {
        stdio: ["pipe", "pipe", "inherit"],
        env: { ...process.env, BUN_DAP_DEBUG: process.env.BUN_DAP_DEBUG ?? "" },
      });
    }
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
      this.handleMessage(body);
    }
  }

  private handleMessage(msg: any) {
    if (msg.type === "response") {
      const cb = this.pending.get(msg.request_seq);
      if (cb) {
        this.pending.delete(msg.request_seq);
        cb(msg);
      }
    } else if (msg.type === "event") {
      this.emit("event", msg);
      this.emit(`event:${msg.event}`, msg);
    }
  }

  request(command: string, args?: any): Promise<any> {
    const seq = this.seq++;
    const msg = { seq, type: "request", command, arguments: args ?? {} };
    const json = JSON.stringify(msg);
    const payload = Buffer.from(json, "utf8");
    this.child.stdin!.write(`Content-Length: ${payload.length}\r\n\r\n`);
    this.child.stdin!.write(payload);
    return new Promise((resolveResp, rejectResp) => {
      const t = setTimeout(() => {
        this.pending.delete(seq);
        rejectResp(new Error(`request '${command}' timed out`));
      }, 10_000);
      this.pending.set(seq, resp => {
        clearTimeout(t);
        if (!resp.success) rejectResp(new Error(`'${command}' failed: ${resp.message}`));
        else resolveResp(resp);
      });
    });
  }

  waitForEvent(name: string, timeoutMs = 15_000): Promise<any> {
    return new Promise((resolveEvt, rejectEvt) => {
      const t = setTimeout(() => rejectEvt(new Error(`event '${name}' did not arrive in ${timeoutMs}ms`)), timeoutMs);
      this.once(`event:${name}`, evt => {
        clearTimeout(t);
        resolveEvt(evt);
      });
    });
  }

  kill() {
    this.child.kill();
  }
}

// ─────────────────────────────────────────────────────────────────────
// Test
// ─────────────────────────────────────────────────────────────────────

function ok(label: string) {
  console.log(`  ✓ ${label}`);
}
function info(label: string, data?: unknown) {
  console.log(`    ${label}`, data ?? "");
}

async function run() {
  console.log("Integration test: bun-dap-adapter + real Bun");
  console.log(`  fixture: ${fixturePath}\n`);

  const client = new DapClient();

  // 1. initialize
  const initResp = await client.request("initialize", {
    clientID: "integration-test",
    adapterID: "bun",
    pathFormat: "path",
    linesStartAt1: true,
    columnsStartAt1: true,
    supportsVariableType: true,
  });
  ok("initialize");
  info("supports breakpoints:", initResp.body.supportsConditionalBreakpoints);

  // 2. launch
  const launchPromise = client.request("launch", {
    program: fixturePath,
    runtime: "bun",
    cwd: resolve(import.meta.dirname, ".."),
    stopOnEntry: false,
    args: [],
    noDebug: false,
  });

  // 3. wait for 'initialized' event (sent after launch is processed)
  await client.waitForEvent("initialized");
  ok("'initialized' event received");

  // 4. set breakpoint on the `console.log` line (line 11 in hello.ts)
  // Note: setBreakpoints arrives BEFORE the source is loaded, so the initial
  // response will report verified=false. Bun emits a 'breakpoint' event later
  // (after the source loads) to update verification state.
  const bpResp = await client.request("setBreakpoints", {
    source: { path: fixturePath },
    breakpoints: [{ line: 11 }],
  });
  ok("setBreakpoints (initial)");
  info("verified (initial):", bpResp.body.breakpoints?.[0]?.verified);

  // Also enable pause-on-debugger-statement so the `debugger;` line stops us
  await client.request("setExceptionBreakpoints", {
    filters: ["debugger"],
  });
  ok("setExceptionBreakpoints [debugger]");

  // IMPORTANT: register stopped listener BEFORE configurationDone so we
  // don't race past the event (the inspector can fire it before our
  // request/response round-trip completes).
  const stoppedPromise = client.waitForEvent("stopped");

  // 5. configurationDone
  await client.request("configurationDone");
  ok("configurationDone");

  // launch should now resolve (it was held by the adapter until config done)
  await launchPromise;
  ok("launch completed");

  // 6. wait for stopped (debugger statement or breakpoint)
  const stopped = await stoppedPromise;
  ok(`'stopped' event - reason: ${stopped.body.reason}`);

  const threadId = stopped.body.threadId;

  // 7. stackTrace
  const stack = await client.request("stackTrace", { threadId, startFrame: 0, levels: 5 });
  ok(`stackTrace - ${stack.body.stackFrames.length} frames`);
  info("top frame:", `${stack.body.stackFrames[0]?.name} @ line ${stack.body.stackFrames[0]?.line}`);

  // 8. scopes + variables
  const frameId = stack.body.stackFrames[0].id;
  const scopes = await client.request("scopes", { frameId });
  ok(`scopes - ${scopes.body.scopes.length} scopes`);

  const localScope = scopes.body.scopes.find((s: any) => /local/i.test(s.name)) ?? scopes.body.scopes[0];
  if (localScope) {
    const vars = await client.request("variables", { variablesReference: localScope.variablesReference });
    ok(`variables in '${localScope.name}': ${vars.body.variables.length} entries`);
    for (const v of vars.body.variables.slice(0, 5)) {
      info(`  ${v.name} =`, v.value);
    }
  }

  // 9. continue past the `debugger;` — should hit our breakpoint on line 11
  // Same race as above: register listener before sending continue.
  const stopped2Promise = client.waitForEvent("stopped");
  await client.request("continue", { threadId });
  ok("continue (past debugger statement)");

  // 10. wait for second stop (file breakpoint on line 11)
  const stopped2 = await stopped2Promise;
  ok(`'stopped' event #2 - reason: ${stopped2.body.reason}`);
  const stack2 = await client.request("stackTrace", { threadId: stopped2.body.threadId, startFrame: 0, levels: 1 });
  info("top frame:", `${stack2.body.stackFrames[0]?.name} @ line ${stack2.body.stackFrames[0]?.line}`);
  if (stack2.body.stackFrames[0]?.line !== 11) {
    throw new Error(`Expected breakpoint to stop at line 11, stopped at line ${stack2.body.stackFrames[0]?.line}`);
  }
  ok("breakpoint hit at correct line");

  // 11. continue past the breakpoint
  await client.request("continue", { threadId: stopped2.body.threadId });
  ok("continue (past breakpoint)");

  // Note: We deliberately do NOT wait for the 'terminated' event.
  // Bun's inspector keeps the child process alive after a client connects,
  // even after the user code finishes. This is a known Bun-side behavior
  // (the Ref-Event-Loop:0 header that's supposed to prevent it doesn't seem
  // to take effect over TCP on Linux). For real DAP clients this means the
  // session ends when they send 'disconnect', which we simulate here.
  await client.request("disconnect", { terminateDebuggee: true });
  ok("disconnect");

  console.log("\n✅ ALL CHECKS PASSED");
  client.kill();
  process.exit(0);
}

run().catch(err => {
  console.error("\n❌ TEST FAILED:", err.message);
  process.exit(1);
});
