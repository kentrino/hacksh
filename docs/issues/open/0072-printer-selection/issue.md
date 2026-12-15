---
title: 解析済みのルートオプションから実行時の Printer を選べるようにする
theme: terminal-output
---

# Problem

`examples/src/prompts-cli.ts` と `examples/src/stdin-forward-cli.ts` が `argv` を直接調べている。`--ascii=1` と環境変数を見落とし、`--` 以降の文字列にも反応する。

# API 案

```ts
// Before
const useAscii = argv.includes("--ascii") || argv.includes("--ascii=true");
await runMain(promptsCli, {
  argv,
  printer: useAscii ? createPrettyPrinter({ symbols: "ascii" }) : undefined,
});

// After
await runMain(promptsCli, {
  argv,
  selectPrinter: ({ rootArgs }) =>
    rootArgs.ascii ? createPrettyPrinter({ symbols: "ascii" }) : undefined,
});
```

`runMain` と `runCommand` に同期の `selectPrinter({ rootArgs, mode })` を追加する。共通の `OutputOptions.printer` は固定 Printer のままにし、単独の usage 表示に引数解析を要求しない。固定指定との同時指定は型と実行時の両方で拒否する。`rootArgs` はルートのスキーマから推論し、位置引数を含めない。

## 内部設計

1. 現在の出力準備で既定の出力先とログキューを作る。固定 Printer がある場合は従来どおり最初から使う。help、version、解析失敗では選択関数を呼ばない。
2. 親と子の検証がすべて成功した後、対話画面やハンドラの開始前に一度だけ選ぶ。`undefined` は自動選択を維持する。Printer が返った場合だけ対話画面を無効にする。
3. [0070](../../closed/0070-invocation-lifecycle/issue.md) の出力管理側で primary を切り替える。ログレベルを再適用し、ファイル出力とキューは再作成しない。選択中の例外は既存の実行エラー経路を通し、再選択しない。

# 完了条件

- [ ] 両 example から手判定を削除する。`--ascii=1`、`PROMPTS_CLI_ASCII=1`、明示的な false、`--` 後の転送を検証する。
- [ ] 子コマンドでの型推論、従来の固定指定、早期終了時の呼び出し回数、選択失敗時の後始末をテストする。
- [ ] PTY で自動選択時の対話画面とカスタム指定時の非対話出力を確認する。ログの二重記録がないことを検証し、README と JSDoc に選択時点を書く。
