---
title: secret 指定した文字列を exec のコマンド表示でも伏せる範囲を決める
theme: process-execution
parked: needs-decision
---

# Problem

`secret: true` は help と explain で値を隠すが、`examples/src/cli-options.ts` では `exec` ごとに同じ値を `redact` に指定している。指定を忘れるとコマンドの表示に値が残る。

# 変更案

```ts
// Before
await exec("deploy", ["--token", args.token], { redact: [args.token] });

// After — token は z.string().meta({ secret: true }) で宣言済み
await exec("deploy", ["--token", args.token]);
```

## 判断が必要な点

短い文字列も部分一致で伏せるため、既定で有効にするとファイル名や cwd の可読性が変わる。自動適用と実行単位の明示的な有効化のどちらを採るか、変換前の値や配列を対象に含めるかを決める。上の例は自動適用案。

## 内部設計案

- hacksh が検証済みのルートと実行対象の名前付き引数から、secret の非空文字列を呼び出しごとに収集する。runtime にスキーマ依存を加えない。
- 明示的な `redact` は従来どおり検証する。自動収集分と重複を除き、長い値から置換して共通の接頭辞による末尾の露出を防ぐ。実プロセスに渡す引数を変更しない。
- 対象は既存の `redact` が扱うコマンド情報。子プロセスの stdout・stderr や任意のログ本文には別途対策が必要なことを明記する。

# 完了条件

- [ ] 適用方針と対象型を README に明記し、example を採用した方式に移行する。
- [ ] 通常実行、dry run、失敗時のコマンド情報と Printer イベントで値が残らない。テスト用のスタブと実行時で表示契約を揃える。
- [ ] 空文字の自動除外と明示的な `redact: [""]` の拒否を区別する。並列実行間で値を共有しない。
