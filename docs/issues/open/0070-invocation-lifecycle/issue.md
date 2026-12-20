---
title: コマンドの経路解決、説明、端末制御を実行ライフサイクルから分離する
theme: oss-readiness
---

# Problem

`packages/hacksh/src/run.ts` で、引数をどのコマンドに渡すか、explain に何を返すか、端末をいつ復元するかを同時に管理している。たとえば Printer 選択を遅らせるだけでも、解析前の失敗、対話画面、ログの排出まで追う必要がある。

# 内部設計

[0068](../../closed/0068-internal-package-boundaries/issue.md) の hacksh 内で分割する。次は通常経路の抜粋。例外処理と後始末も含めて `withPreparedOutput` に移す。

```ts
// Before — invokeWithOutput
output = prepareOutput(root, options, options.env ?? process.env);
const outcome = await invokeCommand(root, argv, output, invocation);

// After — invocation.ts
return withPreparedOutput(root, options, invocation, (output) =>
  invokeCommand(root, argv, output, invocation),
);
```

| モジュール           | 責務と境界                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `route.ts`           | トークンから親の列、選択したコマンド、パスを返す。実行と explain で共有し、設定ファイルは読まない |
| `explain.ts`         | 解決結果を公開する説明用データへ変換し、秘密値を伏せる。ハンドラを起動しない                      |
| `terminal-output.ts` | 端末モード、Printer、ログキューを準備し、排出と端末復元を所有する                                 |
| `invocation.ts`      | ハンドラの実行、失敗の報告、終了コード、pipe の記録を管理する                                     |
| `run.ts`             | 公開関数の型、オプションの検査、runMain のシグナル管理と終了処理を残す                            |

`output.ts` は `output-policy.ts` に改名して Printer の選択を示し、`ctx.output` の実装は `command-output.ts` に残す。環境変数の参照規則は共通化し、与えられた env と prefix を使う。実行ごとの決定値をグローバルに保存しない。

## 移行順と完了条件

- [ ] 先に route と explain を抽出する。親子のオプション、`--`、未知の引数、help/version の早期終了、設定値の出典を既存テストで比較する。
- [ ] 出力の準備失敗時は fallback に一度だけ報告する。準備後は例外時も `drain` → `finish` の順に各一度呼ぶ。排出失敗・中断・エラー・非ゼロ終了では `finish(false)` にする。
- [ ] 実行処理を移し、`onError` 自体の例外、pipe 切断、テスト用の記録、シグナル解除を確認する。エラー分類は [0069](../../closed/0069-unified-error-model/issue.md) と重複実装しない。
- [ ] `pnpm run ready`、`pnpm run test:prompt-pty`、`pnpm run test:packed` で公開型、通常出力の遅延ロード、端末復元を確認する。

`runCommand` は引き続き終了コードを返す。内部の `runCommandOutcome` は記録収集用の引数も持つため、そのまま公開しない。
