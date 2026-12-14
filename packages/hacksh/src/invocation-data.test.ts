import { afterEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  defineCommandWith,
  describeCommandTree,
  parseArgs,
  renderUsage,
  runCommand,
  runMain,
  showUsage,
  summarizeUsage,
  type CommandDef,
  type RootCommandDef,
  type DefineCommand,
} from "./index.ts";
import type { EmptyArgs } from "@hacksh/schema";

interface AppData {
  tenant: string;
  user: string;
}

interface TenantData {
  tenant: string;
}

const defineApp = defineCommandWith<AppData>();
const defineTenant = defineCommandWith<TenantData>();
const defineOptional = defineCommandWith<AppData | undefined>();

const initialExitCode = process.exitCode;
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = initialExitCode;
});

describe("invocation data", () => {
  it("gives each call its own data, including overlapping calls", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = 0;
    const seen: string[] = [];
    const command = defineApp({
      name: "command",
      async run({ data }) {
        entered += 1;
        if (entered === 2) release();
        await gate;
        seen.push(`${data.tenant}:${data.user}`);
      },
    });

    await Promise.all([
      runCommand(command, [], { data: { tenant: "a", user: "1" } }),
      runCommand(command, [], { data: { tenant: "b", user: "2" } }),
    ]);
    expect(seen.sort()).toEqual(["a:1", "b:2"]);
    expect(command).not.toHaveProperty("data");

    const sequential: string[] = [];
    const again = defineApp({
      name: "command",
      run({ data }) {
        sequential.push(`${data.tenant}:${data.user}`);
      },
    });
    await runCommand(again, [], { data: { tenant: "a", user: "1" } });
    await runCommand(again, [], { data: { tenant: "b", user: "2" } });
    expect(sequential).toEqual(["a:1", "b:2"]);
    expect(again).not.toHaveProperty("data");
  });

  it("passes options.data through runMain", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    let seen: AppData | undefined;
    const command = defineApp({
      name: "command",
      run({ data }) {
        seen = data;
      },
    });
    await runMain(command, { argv: [], data: { tenant: "acme", user: "ada" } });
    expect(seen).toEqual({ tenant: "acme", user: "ada" });
    expect(exit).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it("accepts plain and narrower children and still passes the call's data", async () => {
    const args = z.object({ name: z.string() });
    let plainData: unknown;
    let tenant: string | undefined;
    const plain = defineCommand({
      run({ data }) {
        expectTypeOf(data).toEqualTypeOf<unknown>();
        plainData = data;
      },
    });
    const tenantChild = defineTenant({
      run({ data }) {
        expectTypeOf(data).toEqualTypeOf<TenantData>();
        tenant = data.tenant;
      },
    });
    const typed = defineApp({
      args,
      subCommands: { plain },
      run({ args: parsed, data }) {
        expectTypeOf(parsed).toEqualTypeOf<{ name: string }>();
        expectTypeOf(data).toEqualTypeOf<AppData>();
      },
    });
    expectTypeOf(typed).toEqualTypeOf<
      CommandDef<typeof args, { plain: typeof plain }, AppData> & { rootArgs?: undefined }
    >();
    await expect(parseArgs(typed, ["--name", "ada"])).resolves.toMatchObject({
      args: { name: "ada" },
    });

    const root = defineApp({ name: "command", subCommands: { plain, tenant: tenantChild } });
    const app = { tenant: "acme", user: "ada" };
    await expect(runCommand(root, ["plain"], { data: app })).resolves.toBe(0);
    expect(plainData).toEqual(app);
    await expect(runCommand(root, ["tenant"], { data: app })).resolves.toBe(0);
    expect(tenant).toBe("acme");

    const tree = describeCommandTree(root);
    expect(tree.commands.map((command) => command.name)).toEqual(["plain", "tenant"]);
    expect(summarizeUsage(root).commands.map((command) => command.name)).toEqual([
      "plain",
      "tenant",
    ]);
    expect(renderUsage(root)).toContain("plain");
    const events: string[] = [];
    await showUsage(root, {
      printer: {
        print(event) {
          events.push(event.type);
        },
      },
    });
    expect(events).toEqual(["usage"]);
  });

  it("allows omitting data when undefined is part of the data type", async () => {
    const command = defineOptional({
      name: "command",
      run({ data }) {
        expectTypeOf(data).toEqualTypeOf<AppData | undefined>();
        return data === undefined ? 0 : data.user.length;
      },
    });
    await expect(runCommand(command, [])).resolves.toBe(0);
    await expect(runCommand(command, [], {})).resolves.toBe(0);
    await expect(runCommand(command, [], { data: { tenant: "acme", user: "ab" } })).resolves.toBe(
      2,
    );
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await runMain(command, { argv: [] });
    expect(exit).not.toHaveBeenCalled();
  });
});

function rejectedInvocationData(
  dataRoot: RootCommandDef<EmptyArgs, {}, AppData>,
  narrow: DefineCommand<TenantData>,
  wide: CommandDef<EmptyArgs, {}, AppData>,
): void {
  // @ts-expect-error data is required
  void runCommand(dataRoot, []);
  // @ts-expect-error data is required
  void runCommand(dataRoot, [], {});
  // @ts-expect-error data must be AppData
  void runCommand(dataRoot, [], { data: { tenant: "acme" } });
  // @ts-expect-error data is required
  void runMain(dataRoot);
  // @ts-expect-error a plain command does not accept invocation data
  void runCommand(defineCommand({ name: "command" }), [], { data: { tenant: "acme" } });
  // @ts-expect-error a plain command cannot take a child that requires AppData
  defineCommand({ subCommands: { wide } });
  // @ts-expect-error a narrower parent cannot take a child that requires wider data
  narrow({ subCommands: { wide } });
  describeCommandTree(dataRoot);
  summarizeUsage(dataRoot);
}

void rejectedInvocationData;
