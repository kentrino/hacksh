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

# Open Decisions

- `defineCommand` での入出力スキーマ宣言 API（例: `input` / `output`、単一値とレコードストリーム／JSON Lines の区別）。
- 事前検証の起動手段（組み込みサブコマンド／CLI ヘルパー／プログラム API のどれを提供するか）。
- 出力スキーマを宣言した場合、`context.output` の型チェックや JSON 出力形式と連動させるか。
- 0008（機械可読なコマンド定義）の契約に入出力スキーマを含めるか。

# Related Files

- `src/command.ts` — `defineCommand` と `CommandDef`
- `src/schema.ts` — Zod スキーマ解析
- `src/command-output.ts` — `output.json`
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
- `docs/issues/closed/0036-context-stdin/issue.md`
