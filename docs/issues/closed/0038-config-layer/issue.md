---
title: 設定ファイルと OS 標準ディレクトリをスキーマと統合して扱えない
theme: new-feature
---

# Problem

現在 hacksh は「CLI 引数 > 環境変数 > スキーマデフォルト」の優先順位で引数を解決できるが、設定ファイル（`~/.config/<app>/config.json` やプロジェクト直下の `<app>.config.json`）の探索・読み込みや、OS 標準パス（XDG Base Directory 等に基づく `config` / `cache` / `data` / `state`）を扱う仕組みがない。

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

# Resolution

`resolveAppPaths` は同期で、ファイルを読まない。絶対パスの `XDG_CONFIG_HOME` / `XDG_CACHE_HOME` / `XDG_DATA_HOME` / `XDG_STATE_HOME` を全プラットフォームで優先し、相対パスは無視する。無いときは Linux / macOS が `~/.config/<name>`、`~/.cache/<name>`、`~/.local/share/<name>`、`~/.local/state/<name>`、Windows が `%APPDATA%\<name>` と `%LOCALAPPDATA%\<name>\cache|data|state` である。

`CommandContext.paths` はルートコマンドの `name` と呼び出しの `env` / `homeDir` / `platform` で解決したパスを保持する。`runCommand` / `runMain` / `runTestCommand` / `explainCommand` はルートコマンドに `name` がないと `TypeError` を投げるため、`paths` は常に `AppPaths` である。値は初めて読んだときに解決する。`paths` は列挙可能で、`{ ...ctx }` にも含まれる。

`resolveAppPaths` と `loadConfig` は、`env` を省略すると `process.env` を使う。`env: {}` を渡すと XDG や Windows のアプリデータ用の環境変数は参照しない。`homeDir` を省略した場合は `os.homedir()` を使う。

`loadConfig` はプロジェクト設定を `cwd` から親へ辿り、最初の `<name>.config.json` で止まる。`cwd` が `homeDir` の中なら `homeDir` まで、外ならファイルシステムのルートまでである。ユーザー設定はアプリの config ディレクトリにある `config.json` である。対応形式は JSON のみ。`layers` はプロジェクト、ユーザーの順で、オブジェクトへはマージしない。

`runCommand` / `runMain` / `runTestCommand` で `config` を省略するか `false` を渡すと設定ファイルは読まない。`config: { cwd }` は指定したディレクトリから探索する。`config: true` と `config: {}` は `process.cwd()` から探索するが、`runTestCommand` は隔離した作業ディレクトリを使う。テストでプロジェクト設定を読むには明示的な `{ cwd }` が必要である。`homeDir` / `platform` / `env` は呼び出しオプションで指定する。`LoadedConfig` を渡すと設定ファイルは読まない。読み込みはルーティング後、引数検証前に行う。コマンド実行時は `--help` と `--version` のとき読み込まない。優先順位は CLI、環境変数、プロジェクト設定、ユーザー設定、スキーマ既定値で、配列とオブジェクトはオプション単位で置き換わる。未知のキーは無視する。位置引数は設定ファイルから埋めない。

`.meta({ config: false })` は設定対象から外し、`.meta({ config: "auth.token" })` はキーパスを指定する。省略時はルート名を除いたサブコマンド名とオプションキーである。同じキーパス、またはサブコマンド名と衝突するキーは、config を有効にしたときに `TypeError` になる。

壊れた JSON、オブジェクトでない内容、読めないファイルは `HackshConfigError`（`read` / `parse` / `invalid-shape`）になる。メッセージにファイル本文やパーサの文面は含めず、`cause` も付けない。報告時に usage は出ない。パーサは各オプションの候補を CLI、環境変数、設定ファイル、既定値の順で持っており、検証エラーは `file:keyPath` と出る。

# Related Files

- `src/paths.ts` — OS 標準ディレクトリ
- `src/config.ts` — 設定ファイルの探索とレイヤー
- `src/schema.ts` — `config` メタデータ
- `src/parser.ts` — 引数解決と候補の優先順位
- `src/environment.ts` — 環境変数からの引数解決
- `src/run.ts` — 呼び出しオプションと環境受け渡し
- `src/errors.ts` — `HackshConfigError`
- `docs/issues/closed/0030-argument-environment/issue.md`
- `docs/issues/closed/0039-value-provenance/issue.md`
