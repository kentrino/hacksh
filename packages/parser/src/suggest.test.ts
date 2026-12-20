import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { describeOptions } from "./command.ts";
import {
  formatSuggestionList,
  optimalStringAlignmentDistance,
  rankSuggestions,
  suggestCommands,
  suggestLongOptions,
} from "./suggest.ts";
import { formatValidationIssues } from "./validation.ts";

describe("optimalStringAlignmentDistance", () => {
  it("counts adjacent transpositions as distance 1 and is case-sensitive", () => {
    expect(optimalStringAlignmentDistance(Array.from("ouptut"), Array.from("output"))).toBe(1);
    expect(optimalStringAlignmentDistance(Array.from("deply"), Array.from("deploy"))).toBe(1);
    expect(optimalStringAlignmentDistance(Array.from("Deploy"), Array.from("deploy"))).toBe(1);
    expect(optimalStringAlignmentDistance(Array.from("DEPLOY"), Array.from("deploy"))).toBe(6);
    // OSA (restricted Damerau-Levenshtein): "ca" -> "abc" requires 3 edits, not 2
    expect(optimalStringAlignmentDistance(Array.from("ca"), Array.from("abc"))).toBe(3);
  });
});

describe("rankSuggestions", () => {
  it("enforces code-point length thresholds (<=2 none, 3-5 dist<=1, >=6 dist<=2)", () => {
    // Length <= 2: never suggests
    expect(suggestCommands("a", ["b", "ab"])).toEqual([]);
    expect(suggestCommands("ab", ["ac", "ba", "abc"])).toEqual([]);
    // 2 astral code points (4 UTF-16 units) still count as length 2 -> no suggestions
    expect(suggestCommands("😀😁", ["😀😂", "😀😁😂"])).toEqual([]);
    // 3 astral code points -> max distance 1
    expect(suggestCommands("😀😁😂", ["😀😂😁", "😀😁🤣", "😀🤣😅"])).toEqual(["😀😁🤣", "😀😂😁"]);

    // Length 3-5: distance <= 1 only
    expect(suggestCommands("abc", ["abx", "axz"])).toEqual(["abx"]);
    expect(suggestCommands("deply", ["deploy", "dployx"])).toEqual(["deploy"]);
    expect(suggestCommands("dplyx", ["deploy"])).toEqual([]); // dist 2 on len 5

    // Length >= 6: distance <= 2
    expect(suggestCommands("outpxx", ["output"])).toEqual(["output"]); // dist 2 on len 6
    expect(suggestCommands("oxxpxx", ["output"])).toEqual([]); // dist 3 on len 6
  });

  it("sorts by distance ascending, then code-point order, and caps at 3", () => {
    // All distance 1 from "bax": "baa", "bab", "bac", "bad", "baA"
    // Code-point order: "baA" (U+0041) < "baa" (U+0061) < "bab" < "bac" < "bad"
    expect(suggestCommands("bax", ["bad", "bac", "bab", "baa", "baA"])).toEqual([
      "baA",
      "baa",
      "bab",
    ]);

    // Distance 1 always precedes distance 2 even when distance 2 sorts earlier
    expect(suggestCommands("abcdef", ["aacdef", "aaadef", "abcdeg"])).toEqual([
      "aacdef",
      "abcdeg",
      "aaadef",
    ]);
  });

  it("deduplicates candidates by display name using the minimum distance", () => {
    const result = rankSuggestions("dryRn", [
      { match: "dry-run", display: "--dry-run" }, // dist 2 (out of range for len 5)
      { match: "dryRun", display: "--dry-run" }, // dist 1
    ]);
    expect(result).toEqual(["--dry-run"]);

    const bothWithin = rankSuggestions("dryrun", [
      { match: "dry-run", display: "--dry-run" }, // dist 1
      { match: "dryRun", display: "--dry-run" }, // dist 1
      { match: "dryrunx", display: "--dryrunx" }, // dist 1
    ]);
    expect(bothWithin).toEqual(["--dry-run", "--dryrunx"]);
  });

  it("omits exact distance-0 matches", () => {
    expect(suggestCommands("deploy", ["deploy", "deploys"])).toEqual(["deploys"]);
  });
});

describe("suggestLongOptions", () => {
  const command = {
    args: z.object({
      output: z.string().optional(),
      dryRun: z.boolean().default(false),
      verbose: z.boolean().default(false),
      format: z.enum(["json", "text"]).optional(),
    }),
  };
  const options = describeOptions(command);

  it("strips leading -- and =value, matches camelCase and kebab-case, and returns help form", () => {
    expect(suggestLongOptions("--ouptut=json", options)).toEqual(["--output"]);
    expect(suggestLongOptions("--dryRn", options)).toEqual(["--dry-run"]);
    expect(suggestLongOptions("--dry-rn=true", options)).toEqual(["--dry-run"]);
  });

  it("includes --no- negated form only for boolean options", () => {
    expect(suggestLongOptions("--no-verboze", options)).toEqual(["--no-verbose"]);
    expect(suggestLongOptions("--no-dryRn", options)).toEqual(["--no-dry-run"]);
    expect(suggestLongOptions("--no-dry-rn", options)).toEqual(["--no-dry-run"]);
    // `output` takes a value -> negation is not enabled
    expect(suggestLongOptions("--no-ouptut", options)).toEqual([]);
    expect(suggestLongOptions("--no-output", options)).toEqual([]);
  });

  it("ignores short flags, positionals, and empty --", () => {
    expect(suggestLongOptions("-v", options)).toEqual([]);
    expect(suggestLongOptions("-abc", options)).toEqual([]);
    expect(suggestLongOptions("output", options)).toEqual([]);
    expect(suggestLongOptions("--", options)).toEqual([]);
    expect(suggestLongOptions("--=val", options)).toEqual([]);
  });

  it("includes provided builtin flags", () => {
    expect(suggestLongOptions("--hlp", options, ["help"])).toEqual(["--help"]);
    expect(suggestLongOptions("--versoin", options, ["help", "version"])).toEqual(["--version"]);
    expect(suggestLongOptions("--versoin", options, ["help"])).toEqual([]);
  });
});

describe("formatting helpers", () => {
  it("formats 1, 2, and 3 suggestions in order", () => {
    expect(formatSuggestionList(["--output"])).toBe("--output");
    expect(formatSuggestionList(["--bar", "--baz"])).toBe("--bar or --baz");
    expect(formatSuggestionList(["--bar", "--baz", "--bat"])).toBe("--bar, --baz, or --bat");
  });

  it("appends suggestions in formatValidationIssues only when present", () => {
    expect(
      formatValidationIssues([
        {
          arg: "--ouptut",
          message: "unexpected argument",
          reason: "unexpected-argument",
          suggestions: ["--output"],
        },
        {
          arg: "--zzz",
          message: "unexpected argument",
          reason: "unexpected-argument",
        },
      ]),
    ).toBe(
      [
        "Invalid arguments:",
        "  --ouptut: unexpected argument. Did you mean --output?",
        "  --zzz: unexpected argument",
      ].join("\n"),
    );
  });
});
