---
title: 使用方法のエラーを安定した理由と対象で識別できない
theme: ai-native
---

# Current State

terminal-output の実装により、CLI でも JSON の `error` イベントを出力できる。`kind` は `usage`・`validation`・`prompt` などを区別し、検証エラーには `arg`、および Zod 由来の `code`・`path`・`details` がある。出力形式の選択と例外の構造化自体は既に実装済みである。

# Problem

次の点が構造化されておらず、AI エージェントや外部ツールがエラーから機械的に呼び出しを修正するには、`message` の文言解析やライブラリ内部の形への依存が必要になっている。

- `Unknown command` と `No command specified` がどちらも `kind: "usage"` のみで、理由コード・失敗したコマンドパス・入力された未知コマンド名・利用可能な候補コマンドがない。
- `parser.ts` や環境変数（0030）由来の検証失敗（値の欠落、`--no-flag=x`、不正な真偽値、未知の引数）には理由コードがなく、必須引数の未指定（`missing-argument`）も Zod の詳細に依存している。
- 検証エラーの安定契約（hacksh が所有するフィールド）と、Zod バージョンに追随する詳細フィールド（`code`・`path`・`details`）の境界が文書化されていない。

残課題は、新たな JSON 出力経路ではなく、既存の `error` イベントと `HackshUsageError` / `HackshValidationError` における安定した理由・対象・関連情報の契約である。設計詳細は `designs.md` に置く。

# Rules

- 既存の `error` イベントと `summarizeError` を拡張し、別のエラー表示経路を作らない。
- 文言や `Error.name` で分岐せずに済む、hacksh 所有の安定した `reason` 識別子を定義する。
- Zod 由来の `code`・`path`・`details` と hacksh 独自の理由コードを同じフィールドへ混ぜず、安定性を保証する範囲を明確に分ける。
- 内部の Zod スキーマや実行可能な `command` オブジェクトを公開 JSON に出さない。
- 0027（未知の引数）・0030（環境変数入力）と整合させ、入力の秘密値を構造化フィールドやエラー詳細へ不要に含めない。
- 既存の `HackshUsageError`・`HackshValidationError` コンストラクタと終了コード（0028）の後方互換を保つ。

# Acceptance Criteria

- 未知のコマンド（`unknown-command`）、コマンド未指定（`missing-command`）、引数検証失敗（`invalid-arguments`）を `message` を解析せず `reason` で区別できる。
- 失敗したコマンドパス（`commandPath`）、未知コマンドの入力トークン（`token`）、可視の候補コマンド一覧（`candidates`）を `HackshUsageError.usage` と `HackshErrorSummary.usage` から参照できる。`commandPath` を渡さない既存コンストラクタでは `usage` は無い。
- `ValidationIssueSummary` のすべての要素が hacksh 所有の必須 `reason`（`missing-value` / `unexpected-value` / `invalid-boolean` / `unexpected-argument` / `missing-argument` / `invalid-value`）を持ち、対象を `option`（0008 の `options[].name` と一致する kebab 名）・`positional`（0008 の `arguments` 添字）・`env`（環境変数名）で参照できる。
- `missing-argument` が Zod のエラー文言に依存せず判定され、未知オプション `--key=value` の値部分や Zod issue の `input` などの秘密値がエラー出力へ漏れない。
- pretty と JSON が同じ原因を示し、既存の検証エラー情報（`arg`・`message`・Zod 由来フィールド）を失わない。
- 安定性を保証する独自フィールドと、Zod 由来の非保証フィールドの扱いを文書化する。

# Decisions

- 未知コマンドのトークンは `usage.token` とする。
- `HackshPromptError` の `reason` と `prompt` は `HackshErrorSummary` のトップレベルに出す。`properties` には残さない。
- 未知の長いオプションは、`HackshValidationError` の `arg` と表示テキストから `=` 以降を除く。`allowUnknownArgs` の `extraArgs` は元のトークンのままとする。

# Related Files

- `src/errors.ts` — エラー型と `summarizeError` / `summarizeIssue`
- `src/run.ts` — ルーティングとエラー表示（`resolveCommand`, `reportCommandError`）
- `src/parser.ts` — 引数・環境変数の検証と `HackshValidationError` 生成
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
- `docs/issues/closed/0027-unknown-arguments/issue.md`
- `docs/issues/closed/0028-invocation-cancellation/issue.md`
- `docs/issues/closed/0030-argument-environment/issue.md`
- `docs/issues/parked/0033-public-compatibility/issue.md`
