---
title: exec の実行対象や作業ディレクトリをポリシーで制限できない
theme: new-feature
parked: needs-decision
---

# Problem

外部コマンドをすべて `context.exec` 経由で実行する設計になっているが、呼び出し側やコマンド定義側から「許可する実行ファイル」「許可する `cwd` の範囲」「`dryRun` の強制」といった実行ポリシーを課す仕組みがない。

AI エージェントに CLI を実行させる場面や、安全側で動作確認したい場面では、ハンドラの実装ミスや意図しない引数によって想定外のコマンドが起動されたり、ワークスペース外へ操作が及んだりするリスクをフレームワーク層で抑止できると安心感が高い。

解決後は、呼び出し単位またはコマンド定義単位で `exec` ポリシーを設定でき、違反する外部コマンド起動を実行前に構造化エラーとして拒否できる。

# Rules

- ポリシー違反は外部プロセスを起動する前に検出し、明示的なエラー理由で失敗させる（`reject: false` との整合も含めて定義する）。
- OS レベルの完全なサンドボックスを代替するものではなく、`context.exec` を通じた呼び出し境界の制御であることを明確にする（子プロセス自身が起動する孫プロセスや、ハンドラ内の直接的な Node.js API 呼び出しは対象外）。
- ポリシーを省略した場合は既存の `exec` 挙動を変えない。

# Open Decisions

- ポリシーの指定単位と表現力（実行ファイル名の許可リスト、引数パターン、`cwd` のベースディレクトリ制限、`dryRun` 強制、`interactive` / `inherit` 禁止など）。
- ポリシー違反時のエラー型と `PrintEvent` の表現（`HackshExecError` の新しい `reason` にするか別エラーにするか）。
- 0009（構造化 CLI エラー）や `ai-native` テーマでの扱い。

# Related Files

- `src/exec.ts` — `exec` 実行とオプション検証
- `src/run.ts` — `runCommand` / `runMain` オプション
- `src/errors.ts` — `HackshExecError`
- `docs/issues/closed/0009-structured-cli-errors/issue.md`
