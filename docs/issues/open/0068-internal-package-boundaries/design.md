# hacksh の内部パッケージ境界

[Issue 0068](./issue.md) の設計。表の依存先はリポジトリ内の直接依存を示す。Node.js 組み込みや Zod などの外部依存は別に管理する。

| 配置               | 許可する依存先 | 責務                                                            |
| ------------------ | -------------- | --------------------------------------------------------------- |
| `packages/schema`  | なし           | Zod スキーマの解釈、オプション名・真偽値の規則                  |
| `packages/parser`  | schema         | コマンドの宣言と検証、argv の解析、環境変数・設定値の解決と出典 |
| `packages/printer` | なし           | 出力イベント、整形、pretty、dashboard                           |
| `packages/runtime` | printer        | 子プロセス、プロンプト、待機、標準入力、端末の排他制御          |
| ルートの `src/`    | 上記4つ        | 公開 API、ルーティング、入出力の接続、実行ライフサイクル        |

## 依存グラフ

矢印は参照元から依存先へ向かう。型だけの参照も含め、図にないパッケージ間の直接依存は禁止する。

```mermaid
flowchart TD
    H["hacksh（ルート）"] --> P[parser]
    H --> S[schema]
    H --> R[runtime]
    H --> O["printer（pretty・dashboard）"]
    P --> S
    R --> O
```

## 境界をまたぐデータ

### コマンド定義と入力

- `schema.ts` と `options.ts` を schema に移す。Zod の型が公開 API に現れるため、ルートの peer dependency と互換な Zod を使う。
- `command.ts` のうち、名前、引数スキーマ、子コマンドなど解析に必要な宣言情報を parser の `CommandSpec` として切り出す。探索・検証関数は受け取った定義の具体型をジェネリクスで保持する。ルートの `CommandDef` はこの形を満たし、`run`、`CommandContext`、親から子への型推論を引き続き提供する。探索後も元のコマンドを実行できるよう、定義オブジェクトの同一性を保つ。
- `parser.ts` の `builtinFlags` と `usage.ts` の組み込みフラグの型を parser にまとめる。ルートの `usage.ts` が解析用の情報から表示用の要約を作る。parser は help 表示を呼ばない。
- `config.ts` のファイル探索・読み込みと `environment.ts` のプロセス環境取得はルート側で行う。parser には読み込んだ値、出典、環境変数のマップを渡す。キーの衝突検査、値の優先順位、`provenance.ts` の出典判定は parser に置く。明示的な未指定と空文字の扱いを既存テストで固定する。

### 出力と端末

- `printer.ts` のイベントが参照する `ExecCommand`、`LogRecord`、`UsageSummary`、`HackshErrorSummary` は表示に必要なデータの型として printer に置く。生成側がその型を満たす。実行オプションやコマンド定義をイベント型から参照しない。
- `formatExecCommand` と表示用のシリアライズを printer に移す。`serialization.ts` が使う `summarizeError` は例外クラスへの依存を確認し、クラス固有の情報が必要なら生成側で要約する。ログのマスキングや循環参照の扱いを維持する。
- `dashboard.ts` と `dashboard-printer.ts` は printer 内の `dashboard/` にまとめる。dashboard は pretty に prompt と wait の描画を委譲する。通常のエントリから Ink を静的に再エクスポートせず、`run.ts` が起動条件を満たしたときだけ内部サブパス `@hacksh/printer/dashboard` を動的に読み込む。
- `terminal.ts` の `TerminalLock` と `MouseReports` は runtime に置く。printer は端末の所有者、変更通知、マウス入力の監視を開始する操作だけをインターフェースで要求する。runtime 側で描画開始ごとに新しい `MouseReports` を生成し、ロックに登録して `observe` を渡す。prompt が同じインスタンスから未処理の入力を引き継げるようにする。終了・中断時の購読解除と端末復元は dashboard が担う。

### エラーと組み立て

`errors.ts` を丸ごと下位パッケージへ移すと、`AnyCommandDef`、`ExecFailure`、`ConfigValueOrigin` などを通じて禁止した依存が戻る。公開エラー階層と終了コードの決定はルートに残す。parser と runtime は失敗の種類と必要な値を返すか、公開例外をその場で投げる必要がある箇所ではルートからエラー生成関数を受け取る。特にユーザーの `run` 内で捕捉できる例外は、実行終了時にまとめて変換すると挙動が変わる。

`run.ts`、`command-error.ts`、`pipe*.ts`、出力先の選択、ログファイルの管理、テスト用の差し替えはルートに残す。`index.ts`、`printer-api.ts`、`testing.ts` が従来の名前で公開する。複数のエントリから同じクラスを参照する場合もコンストラクタを複製しない。

## 移行順

1. **検査と schema** — `pnpm-workspace.yaml` に `packages/*` を追加する。各パッケージは `@hacksh/<name>`、`private: true` とし、公開する内部入口を `exports` に限定する。まず schema を移し、型検査、テスト探索、配布物の生成までを通す。
2. **printer** — イベントの型と整形関数を先に分離する。端末との接続を切り出してから pretty と dashboard をまとめて移す。通常出力と PTY の両方を検証する。
3. **parser** — 宣言型と組み込みフラグを切り出し、設定・環境の取得と値解決を分ける。ルート引数、サブコマンド、help、出典、公開型のテストを通す。
4. **runtime** — 端末制御と `exec.ts`、`prompts.ts`、`wait.ts`、`stdin.ts` を移す。実行とテスト用スタブが同じイベント・例外契約を守ることを確認する。

各段階で単体テストは実装と一緒に移し、公開 API・統合・PTY テストはルートから実行する。`tsconfig.json` の include と `vite.config.ts` の test.include は現状 `src` 配下に限定されているので、移動先を明示的に含める。

## 境界の検査と配布

- 許可表を固定し、各 manifest の workspace 依存と実際の参照を照合する。許可された内部依存は `workspace:*` で宣言する。配布されるルートの実行時依存に非公開パッケージを残さない。
- CI の検査では import、再エクスポート、型参照、動的 import の解決先を調べる。相対パスで別パッケージへ抜ける参照や未公開の内部ファイルへの参照も拒否する。`printer → runtime` の型参照、`parser → src` の相対参照を違反例、dashboard の動的 import を許可例として検査自体をテストする。
- `vp pack` で内部依存を JS と型宣言の両方に取り込む。dashboard の遅延ロード用チャンクも配布物に含める。`scripts/test-packed-consumers.mjs` で workspace 外の利用側から3エントリを検証し、配布する manifest、JS、型宣言に未解決の内部依存がないことを確認する。

## 検証手順

リポジトリルートで次を実行する。境界検査は `check` から実行できるようにする。

```sh
pnpm run ready
pnpm run test:packed
pnpm run test:prompt-pty
```

テスト一覧に各パッケージの単体テストと `dashboard-pty.test.ts` が含まれることを確認する。通常出力の読み込み検査は新規プロセスで行い、dashboard では成功・失敗・中断時の出力再生、prompt との切り替え、端末復元を確認する。
