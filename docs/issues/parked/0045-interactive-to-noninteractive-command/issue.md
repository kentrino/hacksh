---
title: 対話入力で組み立てた実行内容を非対話コマンドへ変換できない
theme: new-feature
parked: needs-decision
---

# Problem

CLI を初めて使うときは対話プロンプトで値を選びたいが、CI や手順書に組み込む段になると、同じ実行を再現する非対話のフラグ列を自分で組み立て直す必要がある。

hacksh は Zod スキーマからオプション名・選択肢・環境変数名を把握しており、対話入力も `prompt` としてフレームワークが所有している。TTY で不足している必須オプションをスキーマから自動でプロンプト入力させ、その結果をシェルエスケープ済みの非対話コマンドとして提示できれば、対話体験と自動化を途切れさせずにつなげる。

解決後は、スキーマに基づく不足引数の対話補完と、対話実行から再現可能な非対話ワンライナーの生成を行える。

# Rules

- 非対話環境（CI・JSON モード・非 TTY）では暗黙にプロンプトを出さず、通常どおりバリデーションエラーとする。
- 秘密値（`password` や秘密メタデータ付きオプション）は生値をコマンド文字列に出さず、対応する環境変数参照（例: `$APP_TOKEN`）等へ置き換える。
- 自動プロンプトはオプトインまたは明示的な指定によって有効化し、既存の厳密な引数エラー挙動（`ai-native`）を壊さない。

# Open Decisions

- スキーマ駆動の自動プロンプト（`z.enum` → `select`、`z.boolean` → `confirm`、`z.string` → `text` 等）と、ワンライナー出力を同一機能にするか分割するか。
- 対象シェルのエスケープ規則（POSIX sh / zsh / PowerShell）。
- ハンドラ内部で明示的に呼んだ `prompt.*` の回答を、どの範囲まで非対話引数へ対応づけるか。

# Related Files

- `src/schema.ts` — Zod スキーマ解析とメタデータ
- `src/prompts.ts` — 対話プロンプト API
- `src/environment.ts` — オプションと環境変数名の対応
- `docs/issues/parked/0040-prompt-password-multiselect/issue.md`
- `docs/issues/closed/0039-value-provenance/issue.md`
