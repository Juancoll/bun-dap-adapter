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
- Vendor packages 1 and 2 (or depend on them via npm if published)
- Write a thin entrypoint (`adapter.ts`) that exposes the adapter over stdio
- Bundle as a single executable (Bun supports `bun build --compile`)
- Document the nvim-dap config snippet

## Phases

### Phase 1 — Reconnaissance ✅
- [x] Confirm `bun-debug-adapter-protocol` does not depend on `vscode` package
- [ ] Check if upstream packages are published on npm
- [ ] Read `bun-vscode/src/features/debug.ts` to understand how VSCode spawns/wires the adapter
- [ ] Look at upstream `dist/adapter.js` build script

### Phase 2 — Vendor & build
- [ ] Decide: vendor source vs npm dependency vs git submodule
- [ ] Create `src/adapter.ts` that:
  - Reads DAP messages from stdin
  - Writes DAP messages to stdout
  - Delegates to `bun-debug-adapter-protocol`
- [ ] Build with `bun build --compile` to produce `bin/bun-dap-adapter`

### Phase 3 — nvim-dap integration
- [ ] Write `lua/dap-bun.lua` with adapter registration and helper for launch.json
- [ ] Document install (mason or manual) and config

### Phase 4 — Validation
- [ ] Test with simple `console.log` script + breakpoint
- [ ] Test with the real `snab-v3` `start.ts --env:dev` config
- [ ] Test attach mode (when bun is launched separately with `--inspect-wait`)

### Phase 5 — Polish (optional, only if it works)
- [ ] CI build releases for linux/mac/win
- [ ] Publish as nvim plugin or mason package
- [ ] Submit upstream as community contribution

## Risks

| Risk | Mitigation |
|------|------------|
| Upstream packages have implicit Node-only APIs | Test early with Bun runtime |
| DAP↔Inspector translation has VSCode-specific quirks | Read `debug.ts` carefully before vendoring |
| Bun version mismatches break the protocol | Pin Bun version in CI, document supported range |
| Source maps in monorepo with workspaces don't resolve | Reuse `source-map-js` config from upstream |
