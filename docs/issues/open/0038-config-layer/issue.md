---
title: 設定ファイルと OS 標準ディレクトリをスキーマと統合して扱えない
theme: new-feature
---

# Problem

現在 hacksh は「CLI 引数 > 環境変数 > スキーマデフォルト」の優先順位で引数を解決できるが、設定ファイル（`~/.config/<app>/...` やプロジェクト直下の `.<app>rc` / `*.config.json`）の探索・読み込みや、OS 標準パス（XDG Base Directory 等に基づく `config` / `cache` / `data` / `state`）を扱う仕組みがない。

実務的な CLI では設定ファイルと標準ディレクトリの解決を毎回自前で実装する必要があり、Zod スキーマによる検証や優先順位マージも各アプリ任せになっている。

解決後は、設定ファイルも Zod スキーマで検証しつつ「CLI 引数 > 環境変数 > 設定ファイル > デフォルト」の優先順位で扱え、OS 標準パスもコンテキストまたはオプトインヘルパーから一貫して取得できる。

# Rules

- 設定ファイル探索を暗黙に有効化して既存コマンドの起動時 I/O やテストの独立性を壊さない（オプトインまたは明示設定とする）。
- テスト時にホームディレクトリや作業ディレクトリ、環境変数を差し替えて再現できる。
- エラー時に設定ファイルの秘密値を露出しない。

# Open Decisions

- `defineCommand` の `args` 解決へ直接統合するか、オプトインの `config` / `paths` ヘルパー（あるいは両方）として提供するか。
- 対応する設定ファイル形式（JSON のみか、JSONC / TOML / YAML / TS 等を外部ローダーで拡張可能にするか）。
- 探索順序（親ディレクトリへの遡り、プロジェクト設定とユーザー設定のディープマージ vs 浅いマージ）。
- 0039（値の採用由来の説明）へ各設定ファイル由来のメタデータをどう渡すか。

# Related Files

- `src/environment.ts` — 環境変数からの引数解決
- `src/parser.ts` — 引数パースとデフォルト適用
- `src/run.ts` — 呼び出しオプションと環境受け渡し
- `docs/issues/closed/0030-argument-environment/issue.md`
- `docs/issues/open/0039-value-provenance/issue.md`
