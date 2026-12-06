---
title: パイプされた標準入力をコンテキスト経由で読めない
theme: new-feature
---

# Problem

`output`（stdout）・`prompt`（対話 TTY）・`exec` はすべて `CommandContext` 経由に統一されているが、`cat data.json | my-cli` のような非対話の標準入力（stdin）を読む API がない。

現状だとハンドラが `process.stdin` を直接参照することになり、`runCommand(..., { stdin })` でストリームを差し替えてテストできる設計とちぐはぐになる。また、呼び出しの `signal` による中断や `prompt` との排他制御とも連携しない。

解決後は、`CommandContext` の `stdin` 経由で非対話入力（テキスト、JSON、JSON Lines / ストリーム等）を読み取れ、テスト時に `runCommand` から差し替えられる。

# Rules

- `runCommand` / `runMain` に渡された `stdin` ストリームを使用し、`process.stdin` へ直接依存しない。
- 呼び出しの `signal` によるキャンセルに従う。
- 対話 `prompt` や `exec(..., { stdin: "inherit" })` との同時使用・排他ルールを明確にする。

# Open Decisions

- 提供するメソッド範囲（`isTTY`、`readText()`、`readJson(schema?)`、`readLines()` / `AsyncIterable` など）。
- 入力が空（EOF）または TTY のまま呼ばれたときの挙動（空文字・エラー・待機）。
- テスト時に文字列や配列から簡易に `stdin` を渡せるヘルパーを用意するか（0029 との連携）。
- 入出力スキーマ宣言・パイプ事前検証（0037）とどう接続するか。

# Related Files

- `src/command.ts` — `CommandContext`
- `src/run.ts` — `runCommand` / `runMain` と `stdin` オプション
- `src/prompts.ts` — `stdin` の TTY 判定と排他ロック
- `docs/issues/closed/0029-command-testing/issue.md`
- `docs/issues/open/0037-typed-pipe-check/issue.md`
