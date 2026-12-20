export type Tone =
  | "gray"
  | "magenta"
  | "blue"
  | "yellow"
  | "red"
  | "cyan"
  | "green"
  | "white"
  | "fatal";
export interface Line {
  path?: string;
  mark?: string;
  tone?: Tone;
  gap?: string;
  body: string;
  bodyTone?: Tone;
}

export function renderLine({ path, mark, tone, gap, body, bodyTone }: Line, color: boolean) {
  return (
    <row>
      {path && <text tone={color ? "gray" : undefined}>{path}</text>}
      {mark && <text tone={color ? tone : undefined}>{mark}</text>}
      {gap}
      <text tone={color ? bodyTone : undefined}>{body}</text>
    </row>
  );
}
