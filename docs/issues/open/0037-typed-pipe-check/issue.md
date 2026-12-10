---
title: 機械向けの stdin / stdout を持つコマンドを、入出力スキーマを宣言して安全に書けない
theme: new-feature
---

# Problem

hacksh のコマンドが機械とデータをやり取りする場面は 2 つある。

- **エージェントの hook の受け取り先。** Claude Code などは hook コマンドの stdin に JSON を 1 つ渡し、stdout の JSON と終了コードで応答を受け取る。
- **コマンド同士のパイプ。** `packages list` が `{ name, version }` を 1 行ずつ出し、`release publish` が `{ name, tag }` を 1 行ずつ受け取る。

今は、入力の検証は `ctx.stdin.readJson(schema)` でできるが、出力側には契約がない。`output.json(value: unknown)` は何も検証せず、`print` や `showUsage()` が混ざれば stdout は JSON でなくなる。hook の応答形式を間違えても、エージェントに黙って無視されるだけで気づけない。パイプの前段と後段の形が噛み合っているかは、実行して途中で失敗するまで分からない。

hook では終了コードにも意味がある。hacksh 自身は usage・validation エラーを exit 2 にするので、hook の設定ミスが「ブロック」と解釈される。逆に stdin の JSON 不正は exit 1 になり、セキュリティ用の hook が素通しになる。

解決後は、`definePipeCommand` で入力と出力の形（JSON 1 値または JSON Lines）を Zod スキーマで宣言できる。`run` は検証済みの入力を受け取り、出力を返すか yield する。これで、正しい使い方をすれば契約を守れる状態になる。終了コードの意味は hook に合わせて制御でき、宣言どうしの接続は実行前に `checkPipe` で検査できる。

[Design](./designs.md)

# Rules

- Unix パイプは通常の標準入出力（JSON / JSON Lines）のまま使い、独自のトランスポートを持ち込まない。
- 他のツールから流れてきたデータは、受信時に Zod スキーマで検証する。
- 任意の Zod `transform` や `refine` まで静的に完全判定しようとはしない。宣言から確定できる不一致だけを指摘し、判定できない部分は未確定として扱う。
- 事前検査では `run` や副作用のある処理を実行しない。
- 既存の `defineCommand` で書いたコマンドの挙動と出力は変えない。

# Decisions

- 入出力を宣言するコマンドは、`defineCommand` とは別の定義関数 `definePipeCommand` で作る。`run` の返り値の意味（データか、終了コードか）が既存と違うため、関数を分ける。`defineCommand` に `pipe` フィールドを足して実行時ファサードで誤用を拒否する旧案は採らない。
- `definePipeCommand` は、契約を宣言データとして持つ通常の `CommandDef` を返す。サブコマンド木、`runCommand`、`describeCommandTree`、`runTestCommand` はそのまま通る。
- 入力と出力の形式はそれぞれ独立に選ぶ。どちらも JSON 1 値と JSON Lines（stream）の両方に対応する。入力だけ、出力だけのコマンドも書ける。
- 出力が JSON なら `run` は値を返す。出力が JSON Lines なら `run` は async generator で、値を yield する。
- `checkPipe` / `renderPipeCheck` もこの issue に含める。判定は `compatible` / `incompatible` / `indeterminate` の 3 値にする。

# Open Decisions

各項目の選択肢と推奨は [designs.md](./designs.md) の「未決事項」にある。

1. 終了コードの経路。`HackshExitError` だけで表すか、JSON を出しつつ非ゼロで終わる結果型も用意するか。
2. hacksh 自身のエラー（usage・validation・stdin 不正など）から終了コードへの対応を、コマンド定義ごとに上書きできるようにするか。
3. 出力を宣言したコマンドが何も出力せずに正常終了することを許すか。許すならどう宣言するか。
4. `run` に渡すコンテキストの範囲。特に `exec`（stdout の継承）、`showUsage`、`prompt` をどう扱うか。
5. 名前。契約値は `jsonPipe` / `jsonLinesPipe` か `json` / `jsonLines` か。定義フィールドは `input` / `output` か `stdin` / `stdout` か。
6. 出力スキーマに `transform` があるときに何を送るか。
7. stream の契約。途中で読むのをやめた場合、途中の不正行、yield の検証失敗、下流が先に閉じた場合（EPIPE）、abort、backpressure。
8. `definePipeCommandWith<Data>()` の要否と、`rootArgs` の型推論。
9. 型付きの結果を返すテストヘルパーの要否。
10. `checkPipe` を `definePipeCommand` と同じリリースで出すか、後から出すか。
11. 公開ユニオンへの追加（`OutputPrintEvent["kind"]` の `"json-line"`、`HackshErrorKind` の `"output"`）と、利用者が作った Printer への影響。

# Acceptance Criteria

- `definePipeCommand` で JSON / JSON Lines の入力と出力を、組み合わせを問わず宣言できる。
- 宣言した入力は受信時に検証され、不一致は `run` に渡る前、または該当行を読んだ時点で `HackshStdinError` として報告される。
- 宣言した出力は送信前に検証され、違反した値は stdout に出ない。
- 出力を宣言したコマンドの stdout には、契約の出力だけが出る。
- 入力を宣言しないコマンドは stdin を読まない。`--help` や引数エラーのときに stdin の EOF を待たない。
- `checkPipe` が、必須キーの欠落（strict な上流）、形式の不一致、primitive・literal・enum の非交差を `incompatible` として、境界の index と項目の `path` 付きで報告する。refine・transform・coerce・部分的な enum の重なり・未宣言・外部の段は `compatible` と判定しない。
- `checkPipe` は `run`、副作用のある処理、Zod の検証関数を呼ばない。
- `defineCommand` で書いたコマンドの挙動と出力は変わらない。

# Related Files

- `src/command.ts` — `defineCommand`、`defineCommandWith`、`CommandDef`、`CommandContext`
- `src/command-error.ts` — `commandErrorExitCode`（エラー種別から終了コードへの対応）
- `src/stdin.ts` — `readJson` / `readJsonLines`（行番号付きの逐次検証）
- `src/command-output.ts` — `output.json`
- `src/run.ts` — 出力キューと `drain`、`run` の返り値の終了コード検査
- `src/printer.ts` — `OutputPrintEvent`
- `src/errors.ts` — `HackshErrorKind`、`HackshExitError`
- `src/exec.ts` — `stdout: "inherit"`
- `src/usage.ts` — `describeCommandTree`、`CommandTreeNode`
- `src/schema.ts` — Zod スキーマの内省
- `src/testing.ts` — `runTestCommand`
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
- `docs/issues/closed/0036-context-stdin/issue.md`
