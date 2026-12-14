import { Text } from "ink";
import { createElement } from "react";

export interface DashboardProps {
  readonly logs: readonly string[];
  readonly verbose: readonly string[];
  readonly outputs: readonly string[];
  readonly color: boolean;
  readonly commands: ReadonlySet<number>;
}

export function Dashboard(props: DashboardProps) {
  return createElement(Text, null, [...props.logs, props.outputs.join("")].join("\n"));
}
