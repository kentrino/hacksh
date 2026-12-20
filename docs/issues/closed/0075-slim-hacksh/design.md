# hacksh 本体に残す責務と内部パッケージの境界

[Issue 0075](./issue.md) では、コマンドを定義・実行しなくても検証できる処理を本体から移す。移動先が本体の型を必要とするときは、実際に読み書きする値と操作まで引数を絞る。行数は完了条件にしない。

## 依存グラフ

矢印は許可する直接依存を表す。[0069](../../closed/0069-unified-error-model/design.md) の errors 導入後を想定する。既存の theme と ui への依存も示す。

```mermaid
flowchart TD
  H[hacksh] --> L[logging]
  H --> G[config]
  G --> P
  G --> E
  H --> B[testing]
  B --> C
  B --> R
  B --> O
  H --> C[context]
  C --> L
  C --> R
  H --> F[pipe]
  H --> P[parser]
  H --> S[schema]
  H --> R[runtime]
  H --> O[printer]
  H --> E[errors]
  L --> O
  L --> E
  F --> R
  F --> O
  F --> S
  F --> E
  P --> S
  P --> E
  R --> O
  R --> E
  O --> E
  O --> U[ui]
  O --> T[theme]
  U --> T
```

`scripts/check-boundaries.ts` の許可表と各 manifest を同期する。実際に使う依存だけを宣言し、型だけの参照にも同じ制約を適用する。新規パッケージは `private: true` とし、必要な入口だけを `exports` に載せる。

## 1. logging

| 現在のファイル      | logging に移す                                                                 | hacksh に残す                                           |
| ------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `logger.ts`         | logger の生成、カテゴリとプロパティの継承、補間、レベル検証とフィルタ          | コマンドと env からレベルを選ぶ処理                     |
| `log-file.ts`       | 出力先の検証、ファイルの作成・書き込み、JSONL とテキストの整形、Printer の合成 | 環境変数名の解決、実行情報の受け渡し                    |
| `run.ts` の出力準備 | ファイル出力先ごとの書き込み管理                                               | 端末用 Printer の選択、各出力先の接続、排出と終了の順序 |

現在は両ファイルが parser の `runtimeEnvNames` を参照する。prefix と env を解釈する処理を本体に集め、logging には候補値とエラー表示用の取得元を渡す。明示指定、環境変数、既定値の優先順位を維持する。画面の閾値でファイル向けレコードまで落とさないよう、出力先ごとにフィルタを適用する。

イベントの契約は printer に残す。printer は logger やファイル出力を生成しない。[0072](../../closed/0072-printer-selection/issue.md) の Printer 選択と [0074](../../closed/0074-hacksh-context/issue.md) の実行コンテキストの設定は本体側の責務とする。`@hacksh/context` は非同期スコープの管理、上書きと復元、キャンセルの伝播、コマンド外の既定値を担う。本体は `hacksh/context` とルートから同じ公開 API を再エクスポートする。公開エントリの型宣言には内部パッケージ `@hacksh/logging` の参照を残さずバンドルする。

## 2. pipe

`pipe-sink.ts`、`strict-json.ts` と `pipe-run.ts` の入出力処理を移す。`pipe.ts` のうち入出力スキーマと契約を表す型は pipe が所有する。`defineCommand` との結合、公開ジェネリクス、ハンドラの登録・取得、コマンド同士を比較する `pipe-check.ts` の公開型は本体に残す。

現在の `PipeInvocation` は `base: BaseCommandContext` と `readPipeRun` の戻り値を要求する。代わりに本体でハンドラをクロージャに包み、pipe からは入力と emit を渡して呼べるようにする。

```ts
// 接続部分の概略。base の組み立てとハンドラの型推論は本体が所有する。
await runPipe({
  contract,
  stdin,
  stdout,
  signal,
  brokenPipe,
  records,
  invoke: (input, emit) => run(Object.assign(base, { input, emit })),
});
```

pipe は入力検証、emit の検証と直列化、保留中の書き込みの完了待ち、最初の失敗の保持を担当する。記録するのは書き込みに成功した値だけとする。下流切断を通知する signal と実行自体の signal を区別し、切断に起因しないハンドラの失敗を隠さない。終了コードと報告の方針は本体が決める。

## 3. 経路解決と help

- **parser** は [0070](../../closed/0070-invocation-lifecycle/issue.md) の `route.ts` から、トークンの所属判定、親子の探索、未消費引数と未知トークンの返却を引き取る。宣言型に対してジェネリックに動作し、元のコマンドを保持する。未知のサブコマンドを例外にする判断や環境変数名の検査タイミングは本体で決める。
- **parser** は `usage.ts` の `describeCommand` などから、宣言順、alias、既定値の秘匿、環境変数名、組み込みフラグの情報を生成する。[0071](../../closed/0071-option-model/issue.md) の `describeOptions` を共有する。
- **printer** は `formatUsage`、`appendOptions` などの整形と描画を担当する。入力は既存の表示用 `UsageSummary` に限定する。
- **hacksh** は parser の宣言情報を printer の表示型に変換する。`describeCommandTree`、`summarizeUsage`、`renderUsage`、`showUsage` の公開窓口、対象パスの選択、出力先の指定を残す。parser から printer の型を import しない。

## 4. 実行ライフサイクルとの接続

[0070](../../closed/0070-invocation-lifecycle/issue.md) の分担を引き継ぐ。`run.ts` は公開関数とシグナル管理、`invocation.ts` は実行と失敗の報告、`explain.ts` は出典の公開と秘匿、`terminal-output.ts` は出力の準備と後始末を担う。設定ファイルの探索・読み込みとアプリのディレクトリ解決は `@hacksh/config`、設定値と引数の対応付けは parser が担う。`@hacksh/testing` は exec・プロンプト・標準入力のスタブと設定違反の記録を提供する。本体の `testing.ts` は `runTestCommand` の実行とイベント・出力の収集を担う。実行ごとに logger、signal、出力先を接続し、モジュールの共有状態に保存しない。

## 移行と検証

1. 既存の公開 API と出力をテストで固定する。先に実行側との接続を分離し、一時的な本体への逆参照を作らない。
2. logging と pipe を個別に抽出する。移した単体テストがルートのテスト対象に含まれることを確認し、境界検査に `logging → parser`、`pipe → hacksh`、`printer → logging` の違反例を加える。
3. 完了済みの 0070（`route.ts`）と 0071（`describeOptions`）の成果をそのまま parser と printer へ移す。既存の公開関数のテストは本体に残す。
4. 各段階で以下の回帰を確認し、ルートから `pnpm run ready`、`pnpm run test:packed`、`pnpm run test:prompt-pty` を実行する。

| 対象         | 比較する挙動                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| logging      | 子カテゴリ、レベル指定の優先順、画面とファイルの別々の閾値、JSONL・テキスト、排出失敗時の後始末             |
| pipe         | 入出力型の推論、未出力・重複、JSON にできない値、並行 emit の順序、切断と独立した失敗、テスト用記録         |
| route / help | 親子のオプション、位置引数、`--`、未知の引数、help/version の早期終了、secret の秘匿、実行と explain の一致 |
| 配布物       | 既存3エントリの実行と型検査、通常出力時の UI 遅延ロード、非公開パッケージへの未解決参照がないこと           |
