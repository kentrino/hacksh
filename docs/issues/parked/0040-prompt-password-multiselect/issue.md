---
title: プロンプトでマスク入力と複数選択を扱えない
theme: new-feature
parked: needs-decision
---

# Problem

現在の `prompt` は `select`、`autocomplete`、`confirm`、`text` を提供するが、API トークンやパスフレーズを受け取るマスク入力（`password`）と、対象パッケージや環境を複数選ぶ `multiselect` がない。

特に `password` は実務で頻出であり、利用者が自前で標準入力を扱うと `prompt` のターミナルロック・キャンセル処理・単一 printer との整合が崩れる。また `exec` の `redact` と同様、入力の生値がログや `PrintEvent`、確定後の再描画に残らない保証がフレームワーク側にあると一貫性が出る。

解決後は、`prompt.password` で秘密値を安全に入力でき、`prompt.multiselect` で複数選択を型安全に行える。

# Rules

- `password` の生値は `PrintEvent`、確定表示、エラー、ログのいずれにも出力しない（マスクまたは非表示とする）。
- 既存の `prompt` と同じく、単一 printer・ターミナルロック・`signal`・非対話環境での `HackshPromptError` ルールに従う。
- `multiselect` は `select` と同様にリテラルユニオン型や `sortBy` の設計と一貫させる。

# Open Decisions

- `password` のマスク表示方式（`*` / `•` 表示と完全非表示の切替をオプションにするか）。
- `multiselect` の操作体系（Space でトグル・Enter で確定、`a` で全選択など）と最小・最大選択数の検証。
- `password` と `multiselect` を 1 つの実装で進めるか、個別に分割するか。

# Related Files

- `src/prompts.ts` — `PromptContext` と各プロンプト実装
- `src/pretty.ts` — プロンプトの描画と再描画
- `src/printer-api.ts` — `PrintEvent` とプロンプト状態型
- `README.md` — Interactive input セクション
