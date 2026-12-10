---
title: ヘルプ・ツリー検査 API の配置と検証境界が揃っていない
theme: natural-api
---

# Problem

ヘルプ表示やコマンドツリー検査の公開 API に、エントリーポイント配置とツリー検証契約のずれがある。

1. `showUsage` と `ShowUsageOptions` はメインエントリーポイント `hacksh` から公開されているが、必須オプション `printer: Printer` の型と実装（`createPrettyPrinter` 等）は `hacksh/printer` にしかないため、`hacksh` 単体では `showUsage` を自然に呼べない。
2. `runCommand`・`runMain`・`runTestCommand`・`explainCommand` は `NamedCommandDef` を要求し `assertRootCommandTree` でツリー整合性を検査するが、`describeCommandTree`・`summarizeUsage`・`renderUsage` は未検査のまま任意の `CommandDef` を通す。そのため、ルートと子のオプション衝突や `rootArgs` 不整合を含む壊れたツリーでも、実行時まで気付けない。

解決後は、`Printer` に依存する API の配置と、コマンドツリーを受け取る公開 API の検証契約が揃う。

# Rules

- メインエントリーポイント `hacksh` の関数は、`hacksh/printer` なしでも完結して呼べる形にする。
- コマンドツリーの検証を行う API と行わない API の境界を意図的かつ明確にし、利用者を驚かせない契約にする。
- `ctx.showUsage()`・`ctx.renderUsage()` の使い勝手は損なわない。

# Open Decisions

- トップレベルの `showUsage` / `ShowUsageOptions` を `hacksh/printer` へ移すか、`printer` を省略可能にして組み込みの pretty 出力へフォールバックさせるか。
- `describeCommandTree`・`summarizeUsage`・`renderUsage` に `assertRootCommandTree` を通すか（部分ツリーの単体検査を許容するユースケースがあるか）。

# Related Files

- `src/index.ts` — `showUsage`・`ShowUsageOptions` の公開
- `src/printer-api.ts` — `hacksh/printer` エントリーポイント
- `src/usage.ts` — `describeCommandTree`・`summarizeUsage`・`renderUsage`・`showUsage`
- `src/command.ts` — `assertRootCommandTree`
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
- `docs/issues/closed/0022-single-printer/issue.md`
