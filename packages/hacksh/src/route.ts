import {
  assertUniqueEnvNames,
  commandEnvPath,
  resolveCommandRoute as routeCommand,
  type CommandRoute as ParsedRoute,
  type CommandSegment as ParsedSegment,
} from "@hacksh/parser";
import { assertRootCommandTree, type AnyCommandDef } from "./command.ts";
import { HackshError, setUsageCommand } from "./errors.ts";

export type CommandRoute = ParsedRoute<AnyCommandDef>;
export type CommandSegment = ParsedSegment<AnyCommandDef>;

/** Resolve argv without throwing on unknown subcommands or checking environment names. */
export function resolveCommandRoute(root: AnyCommandDef, rawArgs: readonly string[]): CommandRoute {
  return routeCommand(root, rawArgs);
}

export function visibleCommandKeys(command: AnyCommandDef): readonly string[] {
  return Object.entries(command.subCommands ?? {})
    .filter(([, child]) => child.hidden !== true)
    .map(([key]) => key);
}

export function resolveCommand(root: AnyCommandDef, rawArgs: readonly string[]): CommandRoute {
  assertRootCommandTree(root);
  const route = resolveCommandRoute(root, rawArgs);
  if (route.unknownToken !== undefined) {
    throw setUsageCommand(
      new HackshError(`Unknown command \`${route.unknownToken}\``, {
        kind: "usage",
        reason: "unknown-command",
        route: {
          commandPath: route.commandPath,
          token: route.unknownToken,
          candidates: visibleCommandKeys(route.command),
        },
      }),
      route.command,
    );
  }
  assertUniqueEnvNames(
    route.segments.map(({ command }, index) => ({
      command,
      path: commandEnvPath(root.name, route.commandPath.slice(0, index)),
    })),
  );
  return route;
}
