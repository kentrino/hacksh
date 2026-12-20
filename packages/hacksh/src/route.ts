import {
  assertUniqueEnvNames,
  commandEnvPath,
  formatSuggestionList,
  resolveCommandRoute as routeCommand,
  suggestCommands,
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
    const candidates = visibleCommandKeys(route.command);
    const suggestions = suggestCommands(route.unknownToken, candidates);
    const hint =
      suggestions.length > 0
        ? `. Did you mean ${formatSuggestionList(suggestions, (name) => `\`${name}\``)}?`
        : "";
    throw setUsageCommand(
      new HackshError(`Unknown command \`${route.unknownToken}\`${hint}`, {
        kind: "usage",
        reason: "unknown-command",
        route: {
          commandPath: route.commandPath,
          token: route.unknownToken,
          candidates,
          ...(suggestions.length === 0 ? {} : { suggestions }),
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
