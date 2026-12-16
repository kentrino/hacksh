---
title: サブコマンド名やオプション名の打ち間違いに対して近い候補を示せない
theme: new-feature
---

# Problem

サブコマンド名やオプション名を打ち間違えたとき、現在は未知のコマンド／未知の引数エラーを返すだけで、近い候補（"Did you mean ...?"）を示さない。人間が対話的に修正するときだけでなく、AI エージェントがエラー出力から自己修正する場面でも、候補があると再試行の精度と速度が上がる。

# 仕様

- 未知のサブコマンドには現在の階層の可視の子だけを、未知のロングオプションにはその位置で有効なロングオプションだけを提示する。自動実行せず、エラー理由と終了コードを維持する。
- `UsageErrorRoute` の `unknown-command` と、未知のオプションに対応する各 `ValidationIssue` および `ValidationIssueSummary` に `suggestions?: readonly string[]` を追加する。既存の `candidates` は可視の子の全件を維持する。候補がなければ項目を省略する。
- オプションは先頭の `--` と `=` 以降の値を比較から除く。スキーマキーと kebab-case の両方で比較し、同じオプションはヘルプの表記（`--` 付き）にまとめる。否定形は有効な場合のみ扱う。コマンド名はそのまま比較する。
- 大文字小文字を区別し、隣接文字の転置も1回と数える編集距離（Optimal String Alignment）を使う。入力が Unicode コードポイントで2文字以下なら提示せず、3〜5文字なら距離1、6文字以上なら距離2まで。距離、次いで表示名のコードポイント順に最大3件を返す。
- 短縮フラグ、enum 値、位置引数、`--` 以降、転送を許可した未知の引数は対象外。

# 完了条件

- [x] `deply` から `deploy`、`--ouptut=json` から `--output` を提案し、人間向け表示と JSON エラーで同じ候補を同じ順序で確認できる。
- [x] hidden、別階層、距離の境界、同距離、重複、複数の未知オプション、候補なしをテストする。

# 関連ファイル

- `packages/hacksh/src/route.ts`
- `packages/parser/src/parser.ts`
- `packages/errors/src/detail.ts`
- `docs/issues/closed/0009-structured-cli-errors/issue.md`
