---
title: 実行時の入出力と外部コマンド結果を記録してオフライン再生できない
theme: new-feature
parked: needs-decision
---

# Problem

CLI の不具合や CI 上での失敗を再現しようとしても、外部コマンド（`git` / `gh` / `curl` 等）の出力、環境変数、対話入力、標準入力が揃わないと手元で同じ状況を再現しにくい。また、再現できたケースをそのままユニットテストへ落とし込む手間も大きい。

hacksh では `argv`・`env`・`stdin`・`prompt`・`exec`・`output`・`logger` がすべて `CommandContext` と単一 `Printer` を通るため、1 回の実行を副作用のないトレース（カセット）として記録し、後からオフライン再生したり `runCommand` テストの雛形を生成したりできる構造を備えている。

解決後は、秘密値をマスクした実行トレースを記録し、外部プロセスを起動せずに同じコマンド実行を再生できる。

# Rules

- `exec` の `redact` 対象や秘密メタデータ付きの引数・環境変数・`password` 入力の生値をトレースへ書き出さない。
- 録画は明示的に有効化したときだけ行い、通常の実行パフォーマンスや I/O に影響を与えない。
- 再生時は実際の外部コマンド起動や TTY 操作を行わず、記録済みの結果だけをコンテキスト経由で返す。

# Open Decisions

- トレースファイルの形式とスキーマバージョニング。
- `exec` の引数や呼び出し順序が再生時にわずかに異なった場合の照合ルール（厳密一致か、柔軟なマッチャーを許すか）。
- テストコード生成をコア API に含めるか、トレースファイルを読む補助ツールとして切り出すか。

# Related Files

- `src/run.ts` — `runCommand` とコンテキスト生成
- `src/exec.ts` — `exec` 呼び出しと `redact`
- `src/prompts.ts` — 対話入力
- `src/printer.ts` — 単一 `Printer` と `PrintEvent`
- `docs/issues/closed/0029-command-testing/issue.md`
- `docs/issues/closed/0036-context-stdin/issue.md`
