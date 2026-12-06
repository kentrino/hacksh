---
title: コマンド定義に使用例や補足を持たせてヘルプやドキュメント生成に活用できない
theme: new-feature
parked: low-priority
---

# Problem

`defineCommand` は `name` や `description` を持てるが、具体的な使用例（`examples`）やヘルプ末尾の補足（`epilog`）を宣言するフィールドがない。そのため `--help` に実践的な呼び出し例を統一フォーマットで載せられず、将来的な Markdown リファレンスや man ページ生成にも活用できない。

解決後は、コマンド定義に構造化された使用例・補足を記述でき、`--help` と機械可読なコマンド定義（0008）、さらにドキュメント生成へ同じ情報源を流用できる。

# Open Decisions

- `examples` のデータ構造（文字列配列か、`{ command, description }` 等の構造化オブジェクトか）。
- ドキュメント生成（Markdown / man ページ）をコア API に含めるか、0008 の機械可読定義を読む外部ツール／別エントリーポイントとして提供するか。
- `UsageSummary` への追加フィールドと出力レイアウト。

# Related Files

- `src/command.ts` — `CommandDef`
- `src/usage.ts` — `summarizeUsage` と `UsageSummary`
- `src/pretty.ts` — ヘルプ描画
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
