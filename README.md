# bun-dap-adapter

Standalone DAP (Debug Adapter Protocol) wrapper around Bun's debugger, intended for use with editors that speak DAP — primarily Neovim via `nvim-dap`.

## Why this exists

- Bun ships its own debugger using the **WebKit Inspector Protocol**.
- The official `oven.bun-vscode` extension provides a great experience inside VSCode.
- Outside VSCode, no maintained adapter exists. This repo extracts and packages the underlying debug adapter so any DAP-capable editor can use it.

## Status

🚧 Early WIP. See `PLAN.md` for the roadmap.

## License

MIT — same as upstream Bun.
