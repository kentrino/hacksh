# Examples and packaging

Runnable examples live under [`examples/`](../../examples/README.md). To go from a runnable command to
a distributable npm `bin` package, see the minimal packable CLI in
[`examples/greet/`](../../examples/greet/README.md):

- **Requirements**: Node.js `>=22.18.0` (`"type": "module"`, no build step) and executable
  permissions on the `bin` script (`chmod +x bin/hacksh-greet.js`, starting with
  `#!/usr/bin/env node`).
- **Package layout**: `package.json` declares `bin`, `files` (`["bin", "src"]`), `engines`, and
  runtime dependencies (`hacksh` and `zod`), keeping `test/` out of the published tarball.
- **Run → Test → Pack → Local install**:

```sh
# 1. Build hacksh in this workspace and run the CLI
pnpm build
node examples/greet/bin/hacksh-greet.js World --greeting Hi --repeat 2

# 2. Run unit tests with node:test and hacksh/testing
(cd examples/greet && node --test)

# 3. Pack the CLI into a tarball (no npm publish or GitHub auth needed)
pnpm --dir examples/greet pack

# 4. Verify local install and installed bin end-to-end (same flow as CI)
pnpm test:packed
```

See [`examples/greet/README.md`](../../examples/greet/README.md) for the manual local
install commands into a temporary project outside the workspace.
