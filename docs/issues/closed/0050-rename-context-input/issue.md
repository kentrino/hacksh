---
title: CommandContext.input が標準入力・対話入力と語彙衝突している
theme: natural-api
---

# Problem

`CommandContext` では、未パースの CLI 引数トークン群（`argv`・`unknown`・`passthrough`）が `ctx.input` と名付けられている。

一方、同じコードベースで `input` という語は標準入力（`ctx.stdin`、`TerminalInput`、`HackshStdinError` の `"input-error"`、`exec(..., { input })`）や対話入力（`prompt`）を指す語として使われており、`ctx.input` が標準入力なのか CLI 引数なのか名前から判別しにくい。

解決後は、CLI の生引数・未知引数・パススルー引数を保持するフィールドが、標準入力や対話入力と混同しない名前に統一される。

# Rules

- 1 つの概念に 1 つの語を対応させ、`input` は標準入力・端末入力の語彙として残す。
- 名前変更に合わせて、関連する JSDoc、ドキュメント（`README.md`）、テスト、公開型定義を同じ変更で更新する。

# Open Decisions

- 新しいフィールド名（例: `ctx.rawArgs`、`ctx.argv`、`ctx.tokens` のどれが `ctx.args` / `ctx.rootArgs` と並べたときに最も自然か）。
- 内部フィールド名（`argv`・`unknown`・`passthrough`）はそのままでよいか、親フィールド名に合わせて調整するか。

# Related Files

- `src/command.ts` — `CommandContext`
- `src/run.ts` — `CommandContext` の生成
- `src/exec.ts` — `ExecOptions.input`
- `src/stdin.ts` — `Stdin`
- `README.md` — `The run context`・`Unknown arguments and forwarding`
