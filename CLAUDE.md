# TunnelDrive

An AI terminal built with Tauri 2, React and TypeScript.

- The development plan, phase status and conventions are in [docs/PLAN.md](docs/PLAN.md). Read it before starting work.
- Update the status table there when a phase lands.
- Design reference: `design/A · Blocks (Warp-style)-html/Main.dc.html`.
- Checks to run: `npm test`, `npm run lint`, `npm run typecheck`, `npx prettier --check .`, `cargo check` in `src-tauri/`, and `npm test` plus `npm run typecheck` in `vscode/`.
- Commits must not include Claude as co-author or carry any Claude attribution.
