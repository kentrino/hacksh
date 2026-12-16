---
title: checkPipe で JSON 変換による明らかな型の不一致を検出する
theme: composable-output
---

# Problem

`pipe-check.ts` は上流の Zod 出力を下流の入力に直接比較する。たとえば両側が `z.date()` だと型検査を通るが、上流の `stringifyStrictJson` が `toJSON` を持つ値を拒否し、書き込み前に失敗する。

# 仕様

フレーミングの検査を維持し、各レコードについて 既存の代入可能性に加え、`strict-json.ts` が拒否する型を検査する。Date と bigint は送信不可と扱う。配列・オブジェクト内や union の一部も検査し、送信不可を `never` に畳んで成功させない。任意の変換や Zod の追加制約は実行時検証に残す。

# 完了条件

- [x] Date → Date と bigint → bigint を型エラーにし、上流で明示的に ISO 文字列に変換した出力 → string と通常の JSON レコードは通す。入れ子と union、jsonLines → json の否定テストを含める。
- [x] 実際の入出力と型テストを対にし、型だけでは保証できない範囲を JSDoc に示す。既存の呼び出しが型エラーになる変更はマイナー更新で移行例を添える。
