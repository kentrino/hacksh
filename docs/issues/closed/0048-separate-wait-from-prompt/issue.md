---
title: 待機表示 wait が対話入力 Prompter に同居している
theme: natural-api
---

# Problem

非同期処理の待機・スピナー表示である `prompt.wait(work, options)` が、対話入力インターフェースの `Prompter`、イベント型の `PromptState`、エラー種別の `PromptKind` に含まれている。

`select`・`autocomplete`・`confirm`・`text` はユーザーからの入力を受け取る対話操作であり、非対話環境では失敗し、テスト時は `createStubPrompter` で回答を供給する。一方 `wait` はユーザー入力を行わず、非対話環境でもそのまま実行され、`StubPromptAnswer` も消費しない（`AnswerKind` から除外されている）。この概念の混在により、`src/pretty.ts` や `src/testing.ts` に `kind === "wait"` の特別扱いが広がっている。

解決後は、対話入力（`Prompter` / `PromptState` / `PromptKind`）と待機・進行表示が別の概念・API・イベントとして分離され、それぞれが単一の責務を持つ。

# Rules

- `wait` の既存の端末ロック・出力キュー・非対話モード・キャンセル（`AbortSignal`）の振る舞いは維持する。
- `Prompter` / `PromptState` / `PromptKind` / `StubPromptCall` には対話入力だけを残し、特別扱いを減らす。
- テスト時の検証手段（`hacksh/testing`）も分離後の API に合わせて整合させる。

# Open Decisions

- `CommandContext` 上の配置名（例: `ctx.wait(work, options)` か、将来の進捗表示 0041 を見据えた別オブジェクトか）。
- `PrintEvent` でのイベント種別（例: `WaitPrintEvent` と `eventStream` の出力先ストリーム）。
- 破壊的変更に伴う移行範囲（`hacksh` / `hacksh/printer` / `hacksh/testing`）。

# Related Files

- `src/prompts.ts` — `Prompter` と `WaitOptions`
- `src/printer.ts` — `PromptState`・`WaitPromptState`・`PrintEvent`
- `src/pretty.ts` — `wait` の描画分岐
- `src/errors.ts` — `PromptKind`
- `src/testing.ts` — `StubPrompter`・`AnswerKind`・`StubPromptCall`
- `docs/issues/parked/0041-progress-and-table-output/issue.md`
