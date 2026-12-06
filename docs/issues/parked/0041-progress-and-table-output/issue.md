---
title: 件数ベースの進捗表示とテーブル・Key-Value 出力の仕組みがない
theme: new-feature
parked: needs-decision
---

# Problem

`prompt.wait` は不定時間のスピナーとして使えるが、`12 / 50` のような件数ベースの進捗表示（Determinate Progress）がなく、バッチ処理系 CLI の進捗を構造化イベントと対話 UI の両方で綺麗に表せない。

また、出力面でもテーブルや Key-Value 形式の整形は利用者任せ（`output.print(renderTable(rows))`）になっている。hacksh はすでに `stdout.columns` と Unicode 表示幅計算を持っているにもかかわらず、日本語など全角文字を含むテーブル整形と JSON モードでの構造化出力を両立する標準手段がない。

解決後は、進捗バーとテーブル／Key-Value 出力を単一 printer 経由で扱え、pretty モードでは端末幅・Unicode 幅に応じて整形し、JSON モードでは構造化イベントとして出力できる。

# Rules

- 進捗表示は `prompt.wait` と同じく stderr / printer のターミナルロック・出力キュー・非対話モードのルールに従い、stdout の結果データに混在させない。
- テーブル／Key-Value 出力は既存の Unicode 表示幅計算と `stdout.columns` を再利用する。

# Open Decisions

- `composable-output` テーマの Non-goals（「表・CSV・YAML など多数のレンダラー」）との境界をどう整理するか（コアに最小限のテーブル／Key-Value だけ持つか、別エントリーポイントやヘルパーにするか）。
- Determinate Progress を `prompt.progress` に置くか、`logger` や別 API に置くか。
- 進捗イベントとテーブル出力の `PrintEvent` スキーマおよび既存 JSON-lines 互換性（0033）への影響。

# Related Files

- `src/prompts.ts` — `prompt.wait`
- `src/command-output.ts` — `output` API
- `src/pretty.ts` — Unicode 表示幅・折り返し計算と描画
- `src/terminal.ts` — 端末幅と Unicode 設定
- `docs/themes/composable-output.md`
- `docs/issues/parked/0033-public-compatibility/issue.md`
