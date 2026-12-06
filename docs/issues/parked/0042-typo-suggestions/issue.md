---
title: サブコマンド名やオプション名の打ち間違いに対して近い候補を示せない
theme: new-feature
parked: needs-decision
---

# Problem

サブコマンド名やオプション名を打ち間違えたとき、現在は未知のコマンド／未知の引数エラーを返すだけで、近い候補（"Did you mean ...?"）を示さない。人間が対話的に修正するときだけでなく、AI エージェントがエラー出力から自己修正する場面でも、候補があると再試行の精度と速度が上がる。

解決後は、`HackshUsageError` / `HackshValidationError` に近い候補を添え、人間向け表示と JSON エラーイベントの両方で参照できる。

# Rules

- 勝手に近い候補へフォールバック実行せず、あくまでエラーのまま候補を提示する（`ai-native` テーマの原則を維持する）。
- `hidden: true` のサブコマンドを候補に含めない。
- 距離が遠すぎる無関係な候補は出さない。

# Open Decisions

- 候補探索のアルゴリズムと距離のしきい値（編集距離、プレフィックス一致、kebab-case / camelCase 正規化など）。
- 構造化エラー（0009）のフィールド名と型（例: `suggestions?: string[]`）。
- enum の値ミスにもサジェストを広げるか、まずはサブコマンド名とオプション名に限定するか。

# Related Files

- `src/run.ts` — サブコマンド解決と `HackshUsageError`
- `src/parser.ts` — 未知のオプション検出と `HackshValidationError`
- `src/errors.ts` — エラークラス定義
- `src/pretty.ts` — エラー表示
- `docs/issues/closed/0009-structured-cli-errors/issue.md`
