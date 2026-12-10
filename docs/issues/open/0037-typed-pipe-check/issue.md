---
title: 機械向けの stdin / stdout を持つコマンドを、入出力スキーマを宣言して安全に書けない
theme: new-feature
---

# Problem

hacksh のコマンドが機械とデータをやり取りする場面は 2 つある。

- **エージェントの hook の受け取り先。** Claude Code などは hook コマンドの stdin に JSON を 1 つ渡し、stdout の JSON と終了コードで応答を受け取る。
- **コマンド同士のパイプ。** `packages list` が `{ name, version }` を 1 行ずつ出し、`release publish` が `{ name, tag }` を 1 行ずつ受け取る。

今は、入力の検証は `ctx.stdin.readJson(schema)` でできるが、出力側には契約がない。`output.json(value: unknown)` は何も検証せず、`print` や `showUsage()` や `exec(..., { stdout: "inherit" })` が混ざれば stdout は JSON でなくなる。hook の応答形式を間違えても、エージェントに黙って無視されるだけで気づけない。パイプの前段と後段の形が噛み合っているかは、実行して途中で失敗するまで分からない。

hook では終了コードにも意味がある。hacksh 自身は usage・validation エラーを exit 2 にするので、hook の設定ミスが「ブロック」と解釈される。逆に stdin の JSON 不正は exit 1 になり、セキュリティ用の hook が素通しになる。

解決後は、`definePipeCommand`（および `definePipeCommandWith<Data>()`）で入力と出力の形（`pipe.json` / `pipe.jsonLines`）を Zod スキーマで宣言できる。`run` は検証済みの `ctx.input` と検証・背圧付きの `await ctx.emit(value)` だけを受け取り、従来どおり終了コードのみを返す。stdout を汚す API はコンテキストから除外され、起動単位の `exitCodes` でエラー種別ごとの終了コードを制御できる。コマンド同士の接続は実行前に `checkPipe(upstream, downstream)` で検査できる。

[Design](./designs.md)

# Rules

- Unix パイプは通常の標準入出力（JSON / JSON Lines）のまま使い、独自のトランスポートを持ち込まない。
- 他のツールから流れてきたデータは、受信時に Zod スキーマで検証する。
- 任意の Zod `transform` や `refine` まで静的に完全判定しようとはしない。包含・反例を証明できる範囲だけを断定し、判定できない部分は `indeterminate` とする。
- 事前検査では `run`、副作用のある処理、Zod の検証関数や getter（`def.defaultValue`・再帰 getter 等）を実行しない。
- 既存の `defineCommand` で書いたコマンドの挙動と出力、および既存の公開ユニオン（`HackshErrorKind`・`ExecFailureReason`・`OutputPrintEvent`）は変えない。

# Decisions

- **定義関数と記述子**: `definePipeCommand` / `definePipeCommandWith<Data>()` を設け、入出力は `pipe.json(schema, { empty?: boolean })` と `pipe.jsonLines(schema)` で宣言する。入力のみ・出力のみのコマンドは、持たない側のフィールドを省略する。
- **コンテキスト隔離と `run` の形**: `run` のコンテキストから `output`・`stdin`・`prompt`・`showUsage` を外し、宣言に応じた `input` と `await emit(value)` を提供する。`run` の返り値は `defineCommand` と同じく終了コードのみとする（generator や専用 Result 型は採らない）。
- **既存コマンド木との統合**: `definePipeCommand` は契約を持つ通常の `CommandDef`（`RootCommandDef` に代入可能）を返す。実行時の分岐は `executeCommand` が `resolved.command` の契約を見て行い、親の契約は子に継承しない。`--help` / `--version` は既存経路のままにする。
- **専用 sink と厳格直列化**: `PrintQueue`・`consoleWriter`・`normalizeJson` を通さず、`PreparedOutput.stdout` へ直接書く専用 sink を使う。`emit` は呼び出し順に直列化し、イベント対応 stream では背圧（`'drain'`）と EPIPE を扱う。object で値が `undefined` のキーのみ省略し、それ以外の非 JSON 値は `HackshPipeError`（要約は既存の `kind: "error"`）にする。
- **`exec` の保護**: 既定の `stdout: "pipe"` は変えず、解決済みの `stdio.stdout === "inherit"` のみを `ExecContext.blocksInheritedStdout` により既存 reason `"overlapping"` で拒否する。
- **下流切断（EPIPE）**: `executeCommand` 内で派生 `AbortSignal` を作り、外部中断でない場合に限り切断を処理する。`json` 出力が未送達なら `run` が 0 / `undefined` を返しても `HackshPipeError`（`reason: "disconnected"`）として失敗させ（明示的非ゼロは保持）、`jsonLines` が切断で打ち切られた場合は exit 0 とする。
- **終了コード写像**: コマンド単位ではなく起動単位（`runMain` / `runCommand`）の `exitCodes`（`"usage" | "stdin" | "pipe" | "error" | "unexpected"`）で制御し、コマンド解決前エラーや `prepareOutput` 失敗も含めて写像する。
- **テスト観測**: `TestCommandResult` に `records?: readonly unknown[]` を追加し、sink が書き込み成功した wire 値を `CommandOutcome` 経由で返す（通常コマンドでは `undefined`）。
- **事前検査**: `checkPipe(upstream, downstream)` の 2 項関数とし、`compatible` / `incompatible` / `indeterminate` の 3 値で判定する。包含証明と反例証明を分離し、check はホワイトリスト方式、shape は accessor（`raw`）と値の両形に対応する。

# Acceptance Criteria

- `definePipeCommand` / `definePipeCommandWith<Data>()` で `pipe.json` / `pipe.jsonLines`（および省略）の入力・出力を、組み合わせを問わず宣言できる。
- 宣言した入力は受信時に検証され、`json` は `run` 前に検証済みの値として、`jsonLines` は `AsyncIterable` として渡される。不一致は `HackshStdinError` として報告される。
- 宣言した出力は `await ctx.emit(value)` で送信前に検証・厳格直列化され、違反した値は stdout に出ず `HackshPipeError` になる。`json` 出力は正常終了時にちょうど 1 回（`empty: true` なら 0 回も可）の送出を保証する。
- 出力を宣言したコマンドでは `output`・`stdin`・`prompt`・`showUsage` がコンテキストに存在せず、`exec` の `stdout: "inherit"` も起動前に拒否される。
- 入力を宣言しないコマンドは stdin を読まない。`--help` や引数エラーのときに stdin の EOF を待たない。
- イベント対応 stream への書き込みでは背圧（`'drain'`）を待ち、下流切断（EPIPE）時に `json` 未送達は `pipe` 失敗（明示的非ゼロは保持）、`jsonLines` の打ち切りは exit 0 として処理される。外部 `AbortSignal` による中断や切断と無関係な業務エラーは上書きしない。
- `runMain` / `runCommand` の `exitCodes` でエラー種別ごとの終了コードを制御でき、コマンド解決前エラーや `prepareOutput` 失敗にも適用される。`HackshExitError`・`cancelled`・signal 中断は写像対象外とし、範囲外指定は `TypeError` にする。
- `runTestCommand` の `records` で送出済みの wire 値を検証でき、失敗した書き込みは含まれず、通常コマンドでは `undefined` になる。
- `checkPipe(upstream, downstream)` が、包含を証明できる場合のみ `compatible`、送出可能な反例を証明できる場合のみ `incompatible`、それ以外（`custom`・`overwrite`・未知 check・`transform`・`coerce`・codec・未評価 getter・未宣言コマンド等）を `indeterminate` として報告する。
- `checkPipe` は `run`、副作用のある処理、Zod の検証関数や getter を呼ばない。
- `defineCommand` で書いたコマンドの挙動・出力および既存の公開エラー・イベントユニオンは変わらない。

# Related Files

- `src/command.ts` — `defineCommand`、`defineCommandWith`、`CommandDef`、`RootCommandDef`、`CommandContext`、`validateCommand`
- `src/command-error.ts` — `commandErrorExitCode`（エラー種別から終了コードへの対応）
- `src/stdin.ts` — `StdinController`、`readJson` / `readJsonLines`（行番号付きの逐次検証）
- `src/run.ts` — `runCommand`、`runMain`、`executeCommand`、`prepareOutput`、`CommandOutcome`
- `src/printer.ts` — `OutputWriter`、`TerminalOutput`
- `src/pretty.ts` — 既定 Printer の `consoleWriter` と `PrintQueue`
- `src/errors.ts` — `HackshError`、`HackshErrorKind`、`HackshExitError`、`HackshStdinError`、`HackshErrorSummary`
- `src/exec.ts` — `ExecOptions`、`ExecContext`、`ExecFailureReason`
- `src/schema.ts` — Zod スキーマの内省
- `src/testing.ts` — `runTestCommand`、`TestCommandResult`、`createStubExec`
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
- `docs/issues/closed/0036-context-stdin/issue.md`
