import { PassThrough } from "node:stream";
export type MouseReportObserver = (chunk: Uint8Array | string) => void;

// Ink sets a UTF-8 decoder on its input. Keep the command's stdin byte-oriented
// and detach synchronously before the next terminal owner sets its raw mode.
export function createInkStdin(observe: MouseReportObserver) {
  const raw = process.stdin.isRaw;
  const flowing = process.stdin.readableFlowing;
  let active = false;
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(enabled: boolean) {
      if (active === enabled) return;
      active = enabled;
      process.stdin.setRawMode(enabled || raw);
      process.stderr.write(enabled ? "\x1b[?1000h\x1b[?1006h" : "\x1b[?1006l\x1b[?1000l");
      if (enabled) {
        process.stdin.on("data", observe);
        process.stdin.pipe(input, { end: false });
      } else {
        process.stdin.off("data", observe);
        process.stdin.unpipe(input);
        if (flowing) process.stdin.resume();
        else process.stdin.pause();
      }
    },
  });
  return input;
}
