---
title: 機械可読なコマンド定義の範囲と契約が定まっていない
theme: ai-native
---

# Current State

terminal-output の実装により、`summarizeUsage` と JSON の `usage` イベントから、単一コマンドの名前・説明・引数・オプション・選択肢・環境変数名・可視の子コマンドなどを取得できる。機械可読な情報を取得する手段自体は既にある。

# Problem

現在の `UsageSummary` は単一コマンドのヘルプ表示用の要約であり、次の点が定まっていない。

- コマンドツリー全体の取得範囲（ルートからのパス、hidden コマンド、`run` の有無、`allowUnknownArgs` の継承結果）。
- CLI 上の入力形式を表す契約と、静的に表現できない Zod の検証・変換（`refine` / `transform` / `min` 等）の示し方。
- 0031（シェル補完）や 0009（構造化エラー）と共有する、副作用なしでコマンド定義を読み取り・解決する情報源の境界。

外部ツール、AI エージェント、シェル補完が安定して利用するための仕様とデータ契約を固める必要がある。設計詳細は `designs.md` に置く。

# Rules

- 単一ノードの読み取りロジックを共通化し、ヘルプ・ツリー定義・補完でスキーマ解析を複製しない。
- `UsageSummary` は 1 コマンドのヘルプ表示用契約として保ち、ツリー取得で既存の `usage` イベントの意味を変えない。
- 任意の Zod `refine` / `transform` を機械可読なスキーマへ完全変換できるとは約束しない。CLI の入力形式と実行後の型（`output<S>`）を区別し、表現しきれない制約は明示的なフラグ（`opaque`）で示す。
- 取得・解決時に `run` や副作用のある `setup` を実行しない。
- ルーティング降下（`name` 補完・`allowUnknownArgs` 継承・環境変数パス登録）を共通化し、ツリー走査と実行時で環境変数名や設定がずれないようにする。
- MCP サーバー自動生成はこの issue に含めない。

# Acceptance Criteria

- コマンドツリー全体の定義をライブラリ API（`describeCommandTree` 等）で取得でき、名前・パス・説明・`hidden`・`runnable`・`allowUnknownArgs`・位置引数・名前付きオプション・選択肢・必須性・環境変数名・子コマンドをヘルプ文の解析なしで参照できる。
- CLI 入力形式のヒント（`valueType`）と、静的表現を超えた検証・変換の存在（`opaque`）を安定フィールドとして提供する。
- `--`（passthrough）、hidden コマンド、lazy 定義（0004）、配列オプション（0007）、表現できない検証規則の扱いを文書化する。
- `summarizeUsage` とツリー定義が共通の単一ノード読み取りを使い、引数・オプションの要素型を共有する。
- 入力途中の引数列から対象コマンド・パス・未消費トークン・候補を、例外を投げず副作用なしで解決できる内部コアを提供し、0031（補完）と 0009（エラー対象情報）の共通基盤とする。

# Open Decisions

- CLI からのツリー定義取得入口（予約フラグ `--describe` + `definition` イベントを初版に含めるか、ライブラリ API を先行して CLI 入口を別判断にするか）。
- `CommandTreeDefinition` に独立した `schemaVersion` を持つか、0033 のパッケージ互換方針に委ねるか。
- JSON 出力モード（`HACKSH_OUTPUT=json`）や定義取得手段を、初見の呼び出し元がヘルプ等から発見できるようにするか。

# Related Files

- `src/usage.ts` — `summarizeUsage` と `UsageSummary`
- `src/schema.ts` — 引数情報の取得（`readArgInfo`, `readPositionals`）
- `src/run.ts` — `resolveCommand` の降下・ルーティング処理
- `src/environment.ts` — 環境変数パス登録と名前導出
- `docs/issues/closed/0009-structured-cli-errors/issue.md`
- `docs/issues/closed/0030-argument-environment/issue.md`
- `docs/issues/parked/0004-lazy-command-definitions/issue.md`
- `docs/issues/parked/0031-shell-completion/issue.md`
- `docs/issues/parked/0033-public-compatibility/issue.md`
