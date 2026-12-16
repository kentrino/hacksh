import { describe, expect, it } from "vite-plus/test";
import { key, openTerminal } from "../../../scripts/test-support/terminal.ts";

const fixture = new URL("./fixtures/auto-prompt-pty-cli.ts", import.meta.url);

describe("autoPrompt PTY", () => {
  it("picks a subcommand with Space inline help toggle, validates required input, and configures optional args", async () => {
    const term = openTerminal(fixture, { cols: 90, rows: 30 });
    await term.waitFor("Select a subcommand");
    expect(term.screen()).toContain("list — List worktrees");
    expect(term.screen()).toContain("new — Create a worktree");
    expect(term.screen()).not.toContain("hidden");
    expect(term.screen()).toContain("Space help");

    // Move to `new` and press Space to open inline help
    term.send(key.down + " ");
    await term.waitFor("Example   worktree new");
    expect(term.screen()).toContain("--name <name>");
    expect(term.screen()).toContain("--base <ref>");
    expect(term.screen()).toContain("--open");
    expect(term.screen()).toContain("Space hide help");
    // Dark gray background SGR 100 and no tree/branch box-drawing chars
    expect(term.raw()).toContain("\x1b[100m");
    expect(term.screen()).not.toContain("├");
    expect(term.screen()).not.toContain("└");

    // Move down to `opt` while help is open -> inline help moves to `opt`
    term.send(key.down);
    await term.waitFor("Example   worktree opt");

    // Move back up to `new`, close help with Space, then select with Enter
    term.send("\x1b[A");
    await term.waitFor("Example   worktree new");
    term.send(" ");
    await term.waitFor("Space help");
    expect(term.screen()).not.toContain("Example   worktree new");

    term.send(key.enter);
    await term.waitFor("Branch name");

    // Enter invalid value first -> shows validation reason and re-prompts
    term.send("ab" + key.enter);
    await term.waitFor("Branch name must be at least 3 chars");

    // Fix value and submit
    term.send(key.backspace.repeat(2) + "feature" + key.enter);
    await term.waitFor("Configure options");
    expect(term.screen()).toContain("--base");
    expect(term.screen()).toContain("(HEAD)");
    expect(term.screen()).toContain("--open");
    expect(term.screen()).toContain("(false)");

    // Select both `--base` and `--open`
    term.send(" " + key.down + " " + key.enter);
    await term.waitFor("base");
    term.send("main" + key.enter);

    const screen = await term.finish(0);
    expect(screen).toContain('"ran": "new"');
    expect(screen).toContain('"name": "feature"');
    expect(screen).toContain('"base": "main"');
    expect(screen).toContain('"open": true');
  });

  it("handles direct invocation with Enter-only confirmation on Configure options", async () => {
    const term = openTerminal(fixture, {
      args: ["new"],
      cols: 90,
      rows: 30,
      env: { NO_COLOR: "1" },
    });
    await term.waitFor("Branch name");
    term.send("feat" + key.enter);
    await term.waitFor("Configure options");
    // Confirm without selecting any optional args
    term.send(key.enter);

    const screen = await term.finish(0);
    expect(screen).toContain('"ran": "new"');
    expect(screen).toContain('"name": "feat"');
    expect(screen).toContain('"base": "HEAD"');
    expect(screen).toContain('"open": false');
  });

  it("starts directly at Configure options for optional-only commands and unchecks true booleans", async () => {
    const term = openTerminal(fixture, {
      args: ["opt"],
      cols: 90,
      rows: 30,
      env: { NO_COLOR: "1" },
    });
    await term.waitFor("Configure options (1 selected)");
    expect(term.screen()).toContain("--verbose");
    expect(term.screen()).toContain("(true)");
    // Uncheck `--verbose` and submit
    term.send(" " + key.enter);

    const screen = await term.finish(0);
    expect(screen).toContain('"ran": "opt"');
    expect(screen).toContain('"verbose": false');
  });

  it("does not run the command when cancelled with Esc or Ctrl+C", async () => {
    // Cancel in subcommand picker with Esc
    const picker = openTerminal(fixture, { cols: 90, rows: 30, env: { NO_COLOR: "1" } });
    await picker.waitFor("Select a subcommand");
    picker.send(key.escape);
    const pickerScreen = await picker.finish(130);
    expect(pickerScreen).not.toContain('"ran"');

    // Cancel in required prompt with Ctrl+C
    const required = openTerminal(fixture, {
      args: ["new"],
      cols: 90,
      rows: 30,
      env: { NO_COLOR: "1" },
    });
    await required.waitFor("Branch name");
    required.send(key.cancel);
    const requiredScreen = await required.finish(130);
    expect(requiredScreen).not.toContain('"ran"');

    // Cancel in Configure options with Esc
    const optional = openTerminal(fixture, {
      args: ["opt"],
      cols: 90,
      rows: 30,
      env: { NO_COLOR: "1" },
    });
    await optional.waitFor("Configure options");
    optional.send(key.escape);
    const optionalScreen = await optional.finish(130);
    expect(optionalScreen).not.toContain('"ran"');
  });

  it("keeps secret values out of screen and raw output in password prompts and Configure options", async () => {
    const term = openTerminal(fixture, {
      args: ["auth"],
      cols: 90,
      rows: 30,
      env: { NO_COLOR: "1" },
    });
    await term.waitFor("API Token");
    term.send("s3cr3t-xyz" + key.enter);
    await term.waitFor("Configure options");
    expect(term.screen()).toContain("API Token: (hidden)");
    expect(term.screen()).toContain("--backup");
    expect(term.screen()).not.toContain("secret-backup-999");
    term.send(key.enter);

    const screen = await term.finish(0);
    expect(screen).toContain('"tokenMatched": true');
    expect(screen).toContain('"backupMatched": true');
    expect(term.raw()).not.toContain("s3cr3t-xyz");
    expect(term.raw()).not.toContain("secret-backup-999");
  });
});
