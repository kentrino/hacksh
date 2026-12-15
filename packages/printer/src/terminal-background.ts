// Avoid terminal queries that would race with prompt input.
export function terminalBackground(env: Readonly<Record<string, string | undefined>>) {
  const explicit = env.HACKSH_BACKGROUND;
  if (explicit && /^#[a-f\d]{6}$/iu.test(explicit)) return explicit;
  const index = env.COLORFGBG?.split(";").at(-1);
  return index === "7" || index === "15" ? "#ffffff" : undefined;
}
