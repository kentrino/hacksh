---
title: ログレベルの入力型と実行時の正規化を揃える
theme: terminal-output
---

# Problem

`logger.ts` は `warn` を受け付けるが、`OutputOptions.logLevel` では型エラーになる。`step` と `success` がどの閾値で消えるかも分かりにくい。

# 仕様

入力だけ `LogLevel | "warn"` を許し、入口で `warning` に正規化する。ログ種別からレベルへの対応を網羅的な表で管理し、公開 JSDoc に記載する。

# 完了条件

- [x] 型付きオプションと環境変数で両表記の出力が一致し、イベントのレベルは正規形だけになる。
- [x] `step` と `success` は info で表示、warning で抑制される。未知の入力の扱いは変えない。
