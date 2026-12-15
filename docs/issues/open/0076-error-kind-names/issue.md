---
title: 詳細と表示用要約でエラー種別の型名を分ける
theme: natural-api
---

# Problem

`hacksh` の `HackshErrorKind` は詳細の9種を指す。`hacksh/printer` では同じ名前に `thrown` と `unexpected` も含まれ、import の変更だけで分岐の前提が変わる。

# 仕様

`errors` の定義を正とし、`printer.ts` と `printer-api.ts` は `HackshErrorSummaryKind` をその名前で公開する。旧別名は非推奨にして移行例を示し、次の破壊的変更時に削除する。メインの公開範囲は維持する。

# 完了条件

- [ ] 配布物の型テストで追加の2種が要約にだけ代入でき、旧別名が移行中は同じ型になる。
- [ ] `examples/src/public-exports.types.ts` の否定テストを維持し、JSON の kind と終了コードを変えない。
