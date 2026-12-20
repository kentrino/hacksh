# @hacksh/ui

Private Ink views for a single command run. The view reads colors from the nearest `ThemeProvider` and defaults to the Ghostty Default Style Dark palette in `@hacksh/theme`. Set `HACKSH_BACKGROUND` to a six-digit hex color to preview another terminal background.

Run `pnpm --filter @hacksh/ui preview` from the repository root. The first screen shows an expanded structured log. Explore its fields at your own pace, then press **Enter** to continue. Choose a
palette, filter cities by name or country, then enter a scene name. Use the arrow
keys to move and Enter to accept. A blank scene name defaults to Aurora. Press **y** to render or **n** to start
over. Enter accepts the highlighted answer (initially No).

The preview updates a single spinner line with simulated progress, then runs a local Node child that prints synthetic progress. It does
not write files or contact external services. Verbose starts open in the preview
so the four render passes are visible. In a normal command it starts closed.

- Press **f** on the first screen to preview a failed render with sample answers. Press **r** to restart or **Enter** to leave the diagnostics on stderr and exit with code 1.
- Click **Loaded scene settings**, then **scene → canvas** or **layers → [0]**
  to inspect nested fields. Click again to collapse a branch.
- Click a command for details. **v** toggles verbose logs and **o**
  toggles results. Use **Tab** and the arrow keys to scroll a panel.
- After the prompts, **r** restarts. The completed preview stays open until you
  press **Enter**, **q** or **Esc**. It clears its own lines and prints the
  results even if Outputs is folded. **Esc** before completion cancels the preview.
- Run `pnpm test packages/ui` for deterministic checks.

The printer batches `RunAction` values and passes the immutable `RunStore`
returned by `reduceRun(previous, actions)` to `RunView`. Use `undefined` for
the first snapshot. A command and its lines share an opaque identity.
The view owns disclosure and scrolling state. Prompt frames are controlled by
the caller. The runtime handles editing, validation and terminal ownership.
The printer retains the original formatted output for replay.
