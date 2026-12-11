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

解決後は、`definePipeCommand`（および `definePipeCommandWith<Data>()`）で入力と出力の形（`pipe.json` / `pipe.jsonLines`）を Zod スキーマで宣言できる。`run` は検証済みの `ctx.input` と検証・背圧付きの `await ctx.emit(value)` だけを受け取り、従来どおり終了コードのみを返す。stdout を汚す API はコンテキストから除外され、起動単位の `exitCodes` でエラー種別ごとの終了コードを制御できる。コマンド同士の接続は `checkPipe(upstream, downstream)` と書いておけば、フィールド名・型・フレーミングの食い違いが型検査でコンパイルエラーになる。

[Design](./designs.md)

# Rules

- Unix パイプは通常の標準入出力（JSON / JSON Lines）のまま使い、独自のトランスポートを持ち込まない。
- 他のツールから流れてきたデータは、受信時に Zod スキーマで検証する。
- 事前検査は TypeScript の型検査だけで行い、実行時に Zod スキーマを解析しない。適合の判断は TypeScript と Zod の型に任せ、独自の規則を持たない。
- 型に現れない食い違い（値の制約など）は事前検査の対象にせず、実行時の入出力検証で検出する。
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
- **事前検査**: `checkPipe(upstream, downstream)` の 2 項関数とし、型だけで判定する。`definePipeCommand` の返り値型に端の型を `PipeEnds<In, Out>` として記録し、上流の `z.output` が下流の `z.input` に代入できない組と、`jsonLines` → `json` の組をコンパイルエラーにする。実行時には何もせず、結果も返さない。

# Acceptance Criteria

- `definePipeCommand` / `definePipeCommandWith<Data>()` で `pipe.json` / `pipe.jsonLines`（および省略）の入力・出力を、組み合わせを問わず宣言できる。
- 宣言した入力は受信時に検証され、`json` は `run` 前に検証済みの値として、`jsonLines` は `AsyncIterable` として渡される。不一致は `HackshStdinError` として報告される。
- 宣言した出力は `await ctx.emit(value)` で送信前に検証・厳格直列化され、違反した値は stdout に出ず `HackshPipeError` になる。`json` 出力は正常終了時にちょうど 1 回（`empty: true` なら 0 回も可）の送出を保証する。
- 出力を宣言したコマンドでは `output`・`stdin`・`prompt`・`showUsage` がコンテキストに存在せず、`exec` の `stdout: "inherit"` も起動前に拒否される。
- 入力を宣言しないコマンドは stdin を読まない。`--help` や引数エラーのときに stdin の EOF を待たない。
- イベント対応 stream への書き込みでは背圧（`'drain'`）を待ち、下流切断（EPIPE）時に `json` 未送達は `pipe` 失敗（明示的非ゼロは保持）、`jsonLines` の打ち切りは exit 0 として処理される。外部 `AbortSignal` による中断や切断と無関係な業務エラーは上書きしない。
- `runMain` / `runCommand` の `exitCodes` でエラー種別ごとの終了コードを制御でき、コマンド解決前エラーや `prepareOutput` 失敗にも適用される。`HackshExitError`・`cancelled`・signal 中断は写像対象外とし、範囲外指定は `TypeError` にする。
- `runTestCommand` の `records` で送出済みの wire 値を検証でき、失敗した書き込みは含まれず、通常コマンドでは `undefined` になる。
- `checkPipe(upstream, downstream)` は、下流の必須キーの欠落、型の不一致、上流 optional から下流必須への接続、`jsonLines` → `json`、上流の `output` の欠落、下流の `input` の欠落、`defineCommand` で作ったコマンドを、理由の読める型エラーにする。
- `checkPipe` は、上流の余分なキー、下流の `default` / `optional` キーの欠落、同じ `union` や `lazy` どうしの接続を型エラーにしない。
- `definePipeCommandWith<Data>()` や `rootArgs` を使った定義でも `checkPipe` が同じように働き、公開された型定義（`dist/index.d.ts`）からも検査できる。
- `checkPipe` は実行時に何もしない。型では見つからない食い違いは README に明記し、実行時の検証で検出する。
- `defineCommand` で書いたコマンドの挙動・出力および既存の公開エラー・イベントユニオンは変わらない。

# Reuse and Boundaries

## 既存実装をそのまま使う

- **入力**: `createStdin` / `StdinController`（`src/stdin.ts`）の `readJson(schema)` / `readJsonLines(schema)` を `ctx.input` の実体にする。TTY 拒否、`empty`、行番号付き `invalid-json` / `invalid-value`、単回読み取り、中断は既存規則のまま得られる。
- **中断の伝播**: `StdinController`・`ExecContext`・`PromptController`・`createWait` はいずれも `signal` を受け取るので、派生 `AbortSignal` を `executeCommand` で差し替えるだけでよい。
- **`exec` の拒否**: `blocksInheritedStdout` は `execute()`（`src/exec.ts`）の `blocksInheritedStdin` 判定の隣に置く。`createStubExec` も `activeExecContext()` と `createExecWithRunner` で同じ `execute()` を通るため、スタブ側の実装は不要。
- **終了コード写像**: エラーから終了コードへの変換は `handleCommandError` → `commandErrorExitCode` の 1 か所に集まっており、`prepareOutput` 失敗の経路も同じ関数を通る。`exitCodes` はここに渡す。`unexpected` は `reportUnexpectedError` の固定値 1 を置き換える。
- **テスト観測**: `runTestCommand` は `runCommandOutcome` を使っているので、`records` は `CommandOutcome` にフィールドを足して運ぶ。
- **実プロセス検証**: 背圧・EPIPE・終了コードは `src/integration.test.ts` と `src/fixtures/*-cli.ts` の既存方式に fixture を足す。`runTestCommand` 既定の stdout は `write() {}` だけの最小 writer なので、イベント対応 stream の経路は単体テストでは通らない。

## 共通基盤として切り出す

- **終了コードの範囲検査**: 「0〜255 の整数」の検査が `HackshExitError`（`src/errors.ts`）と `executeCommand`（`src/run.ts`）に重複している。`exitCodes` の検査で 3 か所目になるので 1 つの関数にまとめる。
- **Zod issue の変換**: `stdinIssues()`（`src/stdin.ts`）の `$ZodIssue` → `{ message, path, code }` 変換を共有し、`HackshPipeError.issues` を `StdinIssue` と同じ形にする。
- **コンテキスト組み立て**: `executeCommand` の `context` リテラルを、共通部（`args`・`rootArgs`・`data`・`logger`・`wait`・`exec`・`signal`・`paths`）と通常コマンド専用部（`output`・`stdin`・`prompt`・`showUsage`）に分ける。pipe 側は共通部に `input` / `emit` を足す。
- **`PreparedOutput.stdout`**: 現状 `options.stdout ?? process.stdout` は `prepareOutput` と `selectOutputPrinter` で別々に解決され、保持されていない。`prepareOutput` で 1 回解決して保持し、sink と TTY 判定で共用する。
- **契約メタデータの読み取り口**: 契約を読む内部関数を 1 つにし、`executeCommand` が使う。`checkPipe` は型だけを見るので使わない。0008 系の `describeCommandTree` での契約公開や 0043 のドキュメント生成も、将来この関数を読む。

## 共通化しない

- **直列化**: `normalizeJson`（`src/serialization.ts`）は「例外を出さず損失ありで丸める」表示用で、厳格直列化は「非 JSON 値を拒否する」契約用。方針が逆なのでオプションで統合せず、別関数にする。
- **出力経路**: pipe のレコードを `PrintEvent` / `Printer` / `PrintQueue` に載せない。載せると `OutputPrintEvent` が変わり、fire-and-forget のキューでは背圧も効かない。sink は `Printer` と並ぶ別経路にし、共有するのは終了時の失敗回収のタイミングだけにする。
- **Zod 内省**: `src/schema.ts` の内省は引数解析用にとどめる。`checkPipe` はスキーマを実行時に読まず、`zod/v4/core` の `input` / `output` 型だけを使う。
- **`validateCommand`**: `args` 用の検査（`validateArgsSchema`、positionals の規則）を `input` / `output` のスキーマに適用しない。
- **stream アダプタ**: `readChunks`（`src/stdin.ts`）の listener 着脱は同じ書き方にとどめ、読み取りと書き込みを 1 つの抽象にしない。
- **`TerminalLock`**: sink は端末を占有しないのでロックを取らない。`exec` の拒否が `TerminalLock` 取得前にあるのもそのため。
- **終了コードの既定値**: `commandErrorExitCode` の既定分岐（`stdin` の `tty` だけ 2 など）は変えない。`exitCodes` は指定されたキーだけを上書きする。

## 他 issue との接点

- **0033（公開互換）**: `HackshPipeError` の要約を `kind: "error"` に、`exec` 拒否を `"overlapping"` にとどめる判断は 0033 待ち。専用リテラルの追加は 0033 側で扱う。
- **0047（exec ポリシー）**: `blocksInheritedStdout` は `ExecContext` 上の 2 つ目の起動前拒否になる。0047 を進めるときは、両方をポリシー判定の一種として 1 か所にまとめる。
- **0006（共通フック）**: pipe の入力準備と sink 終了待ちは `executeCommand` 内の `run` 前後処理になる。0006 を再開するときは、フックがこの内側か外側かを決める必要がある。
- **0046（フライトレコーダ）**: `records` の内部収集フックは、記録対象に `emit` を含めるときの取り出し口になる。
- **0065（`stdout: "print"` の命名）**: `exec` の保護設計（[Design](./designs.md) 4.4）は `"print"` を代替として案内するので、改名時はエラーメッセージと文書が追従対象になる。
- **0004（遅延定義）**: `checkPipe` は `definePipeCommand` の返り値型を見る。遅延読み込みの子は、解決済みの定義を渡す形に限る。

# Related Files

- `src/command.ts` — `defineCommand`、`defineCommandWith`、`CommandDef`、`RootCommandDef`、`CommandContext`、`validateCommand`
- `src/command-error.ts` — `commandErrorExitCode`（エラー種別から終了コードへの対応）
- `src/stdin.ts` — `StdinController`、`readJson` / `readJsonLines`（行番号付きの逐次検証）
- `src/run.ts` — `runCommand`、`runMain`、`executeCommand`、`prepareOutput`、`CommandOutcome`
- `src/printer.ts` — `OutputWriter`、`TerminalOutput`
- `src/pretty.ts` — 既定 Printer の `consoleWriter` と `PrintQueue`
- `src/errors.ts` — `HackshError`、`HackshErrorKind`、`HackshExitError`、`HackshStdinError`、`HackshErrorSummary`
- `src/exec.ts` — `ExecOptions`、`ExecContext`、`ExecFailureReason`
- `src/schema.ts` — 引数解析用の Zod スキーマの内省
- `src/pipe.ts` — `definePipeCommand`、`PipeEnds`
- `src/pipe-check.ts` — `checkPipe`
- `src/testing.ts` — `runTestCommand`、`TestCommandResult`、`createStubExec`
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
- `docs/issues/closed/0036-context-stdin/issue.md`
