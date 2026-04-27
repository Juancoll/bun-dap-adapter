# bun-dap-adapter

Standalone DAP (Debug Adapter Protocol) wrapper around Bun's debugger, intended for use with editors that speak DAP — primarily Neovim via `nvim-dap`.

## Why this exists

- Bun ships its own debugger using the **WebKit Inspector Protocol**.
- The official `oven.bun-vscode` extension provides a great experience inside VSCode.
- Outside VSCode, no maintained adapter exists. This repo extracts the upstream `bun-debug-adapter-protocol` and `bun-inspector-protocol` packages (which are not published to npm) and exposes them as a stdio DAP server that any DAP-capable editor can spawn.

## Status

Working. Validated end-to-end against real Bun:
- `launch` request → spawns `bun --inspect`
- File breakpoints (verified once source loads)
- `debugger;` statement (with `setExceptionBreakpoints filters: ["debugger"]`)
- `stackTrace`, `scopes`, `variables`
- `continue`, `disconnect`

Tested on Linux x64 with Bun 1.3.1.

## Install

### Option A — run from source

```sh
git clone https://github.com/<user>/bun-dap-adapter ~/git/bun-dap-adapter
cd ~/git/bun-dap-adapter
bun install
```

### Option B — compile to a single binary (~100 MB, includes Bun runtime)

```sh
cd ~/git/bun-dap-adapter
bun install
bun run build
# produces ./bin/bun-dap-adapter
```

## nvim-dap config

Drop this in `~/.config/nvim/lua/plugins/dap.lua` (LazyVim):

```lua
return {
  {
    "mfussenegger/nvim-dap",
    opts = function()
      local dap = require("dap")
      local root = vim.fn.expand("~/git/bun-dap-adapter")
      local bin = root .. "/bin/bun-dap-adapter"

      dap.adapters.bun = vim.fn.filereadable(bin) == 1
        and { type = "executable", command = bin }
        or  { type = "executable", command = "bun", args = { "run", root .. "/src/adapter.ts" } }

      -- Pull in `type: "bun"` configs from .vscode/launch.json
      local ok, vscode = pcall(require, "dap.ext.vscode")
      if ok then
        vscode.load_launchjs(nil, {
          bun = { "typescript", "javascript", "typescriptreact", "javascriptreact", "vue" },
        })
      end
    end,
  },
}
```

You'll also want LazyVim's `dap.core` extra (or install `nvim-dap-ui` and `nvim-dap-virtual-text` yourself).

## launch.json

This adapter understands the same `type: "bun"` configurations that `oven.bun-vscode` produces. A minimal example:

```jsonc
{
  "version": "0.2.0",
  "configurations": [
    {
      "type": "bun",
      "request": "launch",
      "name": "Run current file",
      "program": "${file}",
      "cwd": "${workspaceFolder}",
      "stopOnEntry": false
    }
  ]
}
```

Supported fields: `program`, `runtime`, `runtimeArgs`, `args`, `cwd`, `env`, `stopOnEntry`, `watchMode`, `noDebug`. See [bun-vscode's debug.ts](https://github.com/oven-sh/bun/blob/main/packages/bun-vscode/src/features/debug.ts) for the full schema.

## Testing

```sh
bun run test:smoke   # initialize round-trip
bun run test         # full DAP session against the hello.ts fixture
bun run test:bin     # same, but uses the compiled binary
```

## Updating the vendored upstream

```sh
bun run update-vendor
```

This shallow-clones `oven-sh/bun` and copies the two relevant packages into `vendor/`. The pinned commit is in `vendor/.bun-commit`.

## Known limitations

- **`terminated` event doesn't fire on Linux/macOS over TCP.** Bun's inspector keeps the child process alive even after user code finishes; the `Ref-Event-Loop:0` header that's supposed to prevent this doesn't seem to take effect over TCP. Workaround: clients send `disconnect` (which is the standard DAP pattern — nvim-dap does it).
- **Unix sockets are opt-in.** The vendored upstream prefers `ws+unix://` on Linux/macOS, but the npm `ws` package only supports `ws://`. We force TCP by default. To re-enable unix sockets, set `BUN_DAP_USE_UNIX_SOCKETS=1` (only useful if you also patch `ws`).

## License

MIT — same as upstream Bun.
