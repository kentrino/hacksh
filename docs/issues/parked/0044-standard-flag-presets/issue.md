---
title: 頻出の標準フラグをオプトインで合成する手段がない
theme: new-feature
parked: low-priority
---

# Problem

hacksh は予約フラグを増やさない方針をとっており、`--verbose` / `--quiet` / `--json` / `--log-level` のようなフラグ名をアプリケーションのスキーマに開放している。この方針自体は自由度が高く望ましいが、多くの CLI が必要とするログレベル切り替えや出力形式切り替えを、毎回スキーマ定義と `run` 側の配線で書き直す手間がある。

解決後は、予約フラグを増やさない原則を維持したまま、よく使う標準フラグと実行時挙動をオプトインのプリセット／ヘルパーとして合成できる。

# Rules

- どの標準フラグもデフォルトでは予約せず、明示的に合成したコマンド／CLI だけで有効になる。
- 既存の `<CLI_NAME>_LOG_LEVEL`、`<CLI_NAME>_LOG_FILE`、`<CLI_NAME>_LOG_DIR` の優先順位ルールと矛盾しないようにする。出力形式の `<CLI_NAME>_OUTPUT` は無い。

# Open Decisions

- 合成の仕組み（Zod スキーマの合成ヘルパーか、共通前後処理 0006 / プラグイン機構の上に乗せるか、`runMain` 起動時の前処理か）。
- 初期プリセットに含める候補（`--verbose` / `--quiet` / `--log-level` / `--json` / `--no-color` 等）。
- 親コマンドのグローバルオプション（0035）と組み合わせたときの動作。

# Related Files

- `src/command.ts` — `defineCommand`
- `src/options.ts` — 出力形式・ログレベルの解決
- `src/run.ts` — `runMain` / `runCommand`
- `docs/issues/parked/0006-shared-command-hooks/issue.md`
- `docs/issues/closed/0035-parent-command-options/issue.md`
