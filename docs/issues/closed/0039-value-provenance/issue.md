---
title: 引数や設定値がどのレイヤーから採用されたかを CLI 自身が説明できない
theme: new-feature
---

# Problem

引数が「CLI 引数 > 環境変数 > 設定ファイル（0038） > スキーマデフォルト」と複数レイヤーで解決されるようになると、ローカルと CI で挙動が異なるときに「なぜ `profile = staging` になったのか」を調べるために、利用者が環境変数や複数の設定ファイルを順番に開いて推理する必要がある。

hacksh は各レイヤーの優先順位とスキーマメタデータを把握しているため、解決された値だけでなく「`APP_PROFILE` から採用（プロジェクト設定の `production` より優先）」のように採用理由と上書きされた候補を CLI 自身が説明できる。

解決後は、どのレイヤーから値が採用され、どの候補が上書きされたかを構造化データおよび人間向け表示で確認でき、秘密値はマスクしたまま由来だけを示せる。

# Rules

- 秘密値（トークンやパスワード等）の生値は表示・JSON イベント・ログに出さず、由来（環境変数名や設定ファイルパス等）だけを示す。
- 説明・診断の実行で `run` の副作用を起こさない。
- 予約フラグをむやみに増やさない方針との整合を取る。

# Open Decisions

- 秘密値としてマスクすべきフィールドの指定方法（Zod `.meta({ secret: true })` 等）。
- 確認手段の提供形態（`parseArgs` 等のプログラム API での provenance 取得、CLI での診断フラグ／サブコマンド、オプトイン合成 0044 との連携）。
- 0038（Config レイヤー）導入前でも、既存の「CLI 引数 > 環境変数 > デフォルト」に対して先行実装するか。

# Resolution

`explainArgs` は1つのコマンド区間を説明する。サブコマンドへはルーティングせず、設定ファイルも読まない。環境変数は `env` を渡したときだけ読み、設定は `LoadedConfig` だけを受け取る。`explainCommand` は `runCommand` と同じ規則でルートを解決して設定を読む。`run` は呼ばない。`run` が無いコマンドも説明できる。

採用値は `parseCommandArgs` と共通の解決関数が決める。順は CLI、環境変数、プロジェクト設定、ユーザー設定、スキーマの既定値である。各フィールドは `ValueExplanation` で、採用元、候補の入力値、上書きされた候補を持つ。検証やトークン化に失敗すると `ok: false` と `issues` と由来を返す。未知のコマンドは `HackshUsageError`、壊れた設定ファイルは `HackshConfigError`、定義の衝突は `TypeError` になる。

オプションまたは位置引数へ `.meta({ secret: true })` を付けると、値があるとき `value` を出さず `redacted: true` にする。配列、オブジェクト、上書きされた候補も同じである。`renderProvenance` は `[REDACTED]` と書く。`summarizeUsage`、`renderUsage`、`describeCommandTree` は秘密の既定値を出さない。環境変数名は残す。

# Related Files

- `src/parser.ts` — 引数解決
- `src/provenance.ts` — 採用由来の説明
- `src/environment.ts` — 環境変数マッピング
- `src/schema.ts` — スキーマメタデータ
- `src/usage.ts` — ヘルプからの秘密の既定値の除外
- `src/run.ts` — `explainCommand`
- `docs/issues/closed/0030-argument-environment/issue.md`
- `docs/issues/closed/0038-config-layer/issue.md`
- `docs/issues/parked/0044-standard-flag-presets/issue.md`
