---
title: コマンド間のパイプ接続を実行前にスキーマで検証できない
theme: new-feature
---

# Problem

Unix パイプでコマンド同士をつなぐとき、前段が出力するデータの形と後段が標準入力から期待するデータの形が噛み合っているかは、実際に実行してみるまで分からない。たとえば `packages list` が `{ name, version }` を 1 行ずつ出力し、`release publish` が `{ name, tag }` を 1 行ずつ受け取る場合、公開処理の途中で初めて失敗する。

hacksh ではコマンド定義に Zod スキーマを使えるため、入出力の形をコマンド定義に宣言できれば、副作用のある処理を実行する前に「接続できない理由（必須キーの不足や型の不一致など）」を説明できる。

解決後は、コマンドが入出力スキーマを宣言でき、Unix パイプ自体は通常のまま保ちつつ、実行前のパイプ接続検証と受信時のランタイム検証の両方を行える。

# Rules

- Unix パイプ自体は通常の標準入出力（JSON / JSON Lines 等）のままにし、独自のトランスポートを持ち込まない。
- 他のツールから流れてきたデータは受信時に Zod スキーマで検証する。
- 任意の Zod `transform` や `refine` まで静的に完全判定しようとはせず、「必須キーがない」「プリミティブ型・enum が互いに素である」など宣言から確定できる不一致だけを指摘する。判定不能な部分は未確定として扱う。
- 検証時に `run` や副作用のある処理を実行しない。

# Decisions

契約の詳細は `designs.md` にある。

- 宣言は `defineCommand` の任意フィールド `pipe: { stdin?, stdout? }` に置く。値は `jsonPipe(schema)` / `jsonLinesPipe(schema)` が返す契約値で、`run` でも同じ値の `read` / `write` を使う。`CommandDef` と `CommandContext` の型引数は変えない。
- 事前検証はプログラム API の `checkPipe` / `renderPipeCheck` だけを提供する。組み込みサブコマンド、予約フラグ、シェル構文の解析は持たない。外部コマンドの段は `{ external: string }` で表す。
- 判定は `compatible` / `incompatible` / `indeterminate` の 3 値で、`indeterminate` には理由コードを付ける。
- 出力を宣言したコマンドでは、`output.print` / `println` / `json` を拒否し、契約値の `write` だけで出力する。`write` は JSON に往復させた値を検証し、その値を送る。違反は `HackshOutputError`（終了コード 1）にする。
- 0008 の `CommandTreeNode` に pipe の要約を載せる。未宣言のときはキーを省略する。

# Acceptance Criteria

- `checkPipe` が、必須キーの欠落（strict な上流）、形式の不一致、primitive・literal・enum の非交差を `incompatible` として、境界の index と項目の `path` 付きで報告する。
- refine・transform・coerce・部分的な enum の重なり・未宣言・外部の段を `compatible` と判定しない。
- `checkPipe` は `run`、副作用のある処理、Zod の検証関数を呼ばない。
- 宣言済みコマンドは受信時に契約のスキーマで検証し、不一致を `HackshStdinError` で報告する。
- 未宣言のコマンドの挙動と出力は変わらない。

# Related Files

- `src/command.ts` — `defineCommand` と `CommandDef`
- `src/schema.ts` — Zod スキーマ解析
- `src/command-output.ts` — `output.json`
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
- `docs/issues/closed/0036-context-stdin/issue.md`
