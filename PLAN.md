# Plan

## Goal

Provide a standalone executable `bun-dap-adapter` that:
- Speaks DAP over stdio
- Wraps Bun's WebKit Inspector Protocol
- Can be registered in `nvim-dap` as `adapters.bun`

Allows `.vscode/launch.json` configurations of `type: "bun"` (as produced by `oven.bun-vscode`) to work in Neovim.

## Key finding from upstream investigation

Inside the Bun monorepo, the adapter logic is split into 3 packages:

1. **`bun-inspector-protocol`** — TypeScript bindings + WebSocket client for Bun's inspector. No VSCode dependency.
2. **`bun-debug-adapter-protocol`** — Translates DAP ↔ Inspector Protocol. Only depends on `semver` and `source-map-js`. **No VSCode dependency.**
3. **`bun-vscode`** — VSCode extension. Wires the above two to VSCode UI. Lives in `dist/adapter.js` as a Node process VSCode spawns.

This means **the heavy lifting is already done**. Our job is mostly:
- Vendor packages 1 and 2 (neither is published on npm)
- Write a thin entrypoint (`adapter.ts`) that exposes the adapter over stdio
- Bundle as a single executable (optional)
- Document the nvim-dap config snippet

## Phases

### Phase 1 — Reconnaissance ✅
- [x] Confirm `bun-debug-adapter-protocol` does not depend on `vscode` package
- [x] Check if upstream packages are published on npm — they are NOT
- [x] Understand the launch.json schema produced by `oven.bun-vscode`

### Phase 2 — Vendor & build ✅
- [x] Vendor source from `oven-sh/bun` into `vendor/` (commit pinned in `vendor/.bun-commit`)
- [x] `scripts/update-vendor.sh` for re-vendoring from upstream
- [x] `src/adapter.ts` — stdio DAP wrapper around `WebSocketDebugAdapter`
- [x] Patch unix-socket usage to default to TCP on Linux/macOS (the npm `ws`
      package only handles `ws://`; bun-vscode ships a patched `ws`. Unix
      sockets remain available via `BUN_DAP_USE_UNIX_SOCKETS=1`).
- [ ] Build with `bun build --compile` to produce `bin/bun-dap-adapter`
      (deferred — `bun run src/adapter.ts` works fine for now)

### Phase 3 — nvim-dap integration ✅
- [x] Write `~/.config/nvim/lua/plugins/dap.lua` with adapter registration
      and `dap.ext.vscode.load_launchjs` for `type: "bun"`
- [ ] Document install (manual symlink-from-`~/git/bun-dap-adapter` for now)

### Phase 4 — Validation ✅ (mostly)
- [x] `scripts/smoke-test.ts` — initialize round-trip
- [x] `scripts/integration-test.ts` — full session against real Bun:
      launch → setBreakpoints → setExceptionBreakpoints → configurationDone
      → stop on `debugger;` → stack/scopes/variables → continue
      → stop on file breakpoint → continue → disconnect
- [ ] Test with the real `snab-v3` configs from `.vscode/launch.json`
- [ ] Test attach mode (when bun is launched separately with `--inspect-wait`)

### Phase 5 — Polish (optional)
- [ ] Investigate why the `terminated` event doesn't arrive on Linux when
      using TCP transport (Bun's `Ref-Event-Loop:0` header doesn't seem to
      take effect — the inspector keeps the process alive after user code
      finishes). Workaround for now: clients send `disconnect` themselves,
      which is the standard DAP pattern anyway.
- [ ] CI build releases for linux/mac/win
- [ ] Publish as nvim plugin or mason package
- [ ] Submit upstream as community contribution

## Known limitations

- **Unix sockets disabled by default**: bun-vscode ships a patched `ws` lib
  that supports `ws+unix://`. We use vanilla npm `ws`, which doesn't. TCP
  works everywhere and is the default. Set `BUN_DAP_USE_UNIX_SOCKETS=1`
  to opt back in (only useful if you patch `ws` too).
- **`terminated` event missing on Linux**: see Phase 5. Use `disconnect` to
  end sessions cleanly.

## Risks

| Risk | Mitigation |
|------|------------|
| Upstream packages have implicit Node-only APIs | Tested with Bun runtime — works |
| DAP↔Inspector translation has VSCode-specific quirks | None hit in practice |
| Bun version mismatches break the protocol | Pinned vendor commit; integration test catches regressions |
| Source maps in monorepo with workspaces don't resolve | TBD when testing snab-v3 |
