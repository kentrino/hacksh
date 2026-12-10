---
title: サブコマンドの name とルート専用制約 rootArgs が型と実行時で分裂している
theme: natural-api
---

# Problem

コマンド定義（`CommandDef`）ではサブコマンドにも `name` を設定できる一方、ルーティング、`commandPath`、`logger.category`、デフォルトログファイル名はすべて `subCommands` のキーを識別子として使っている。しかし `summarizeUsage`（`UsageSummary.name`・`heading`）や `describeCommandTree`（`CommandTreeNode.name`）では `child.name ?? key` が残っており、1 つのサブコマンドに 2 つの名前が並存する。

また、ルートコマンドへの `rootArgs` 指定は実行時の `assertRootCommandTree` で `TypeError` として拒否されるが、`defineCommand({ name: "app", args: rootSchema, rootArgs: rootSchema })` のように型チェックを通ってしまう組み合わせがある。

解決後は、サブコマンドの識別子は `subCommands` のキーに一本化され、ルート専用・サブコマンド専用の制約が定義時の型レベルで表現される。

# Rules

- ルートのコマンド名とサブコマンドの `subCommands` キーを単一の情報源とし、ヘルプ・ツリー定義・ルーティング・ログカテゴリで識別子がずれないようにする。
- ルートコマンドで無効な `rootArgs` の指定は、実行時だけでなく型レベルでも防ぐ。
- 単一コマンド（サブコマンドを持たないルート）やサブコマンド定義の記述量は増やさない。

# Open Decisions

- サブコマンドで `name` を型・実行時ともに禁止してルート専用にするか、別用途（表示名など）と切り分けるか。
- `defineCommand` のオーバーロードで `name`（ルート）と `rootArgs`（サブコマンド）を排他にするだけで十分か、`NamedCommandDef` の型構成を見直すか。

# Related Files

- `src/command.ts` — `CommandDef`・`NamedCommandDef`・`DefineCommand`・`assertRootCommandTree`
- `src/usage.ts` — `summarizeUsage`・`describeCommandTree`
- `src/run.ts` — ルーティングと `logger.category`
- `docs/issues/closed/0035-parent-command-options/issue.md`
