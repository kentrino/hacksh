# 単一の例外と失敗の一覧

[Issue 0069](./issue.md) では B 案を採用する。ライブラリが報告する失敗は一つの判別可能な union で表す。`instanceof HackshError` は hacksh が扱う例外かを判定し、以降の絞り込みは `detail.kind` に統一する。旧派生クラスを別名として残すと、すべての例外が同じ `instanceof` 判定に一致するため、移行時に削除する。

## 公開契約

`packages/errors/src/detail.ts` を開けば全種類と必須データが分かるようにする。各 reason や詳細型の定義は同じパッケージ内で分けてよい。

```ts
export type HackshErrorDetail =
  | { kind: "error" }
  | { kind: "usage"; reason?: UsageErrorReason | (string & {}); route?: UsageErrorRoute }
  | {
      kind: "validation";
      reason: "invalid-arguments";
      issues: readonly ValidationIssue[];
      route?: UsageErrorRoute;
    }
  | { kind: "config"; reason: ConfigErrorReason; file: string; line?: number; column?: number }
  | { kind: "exec"; result: ExecFailure }
  | { kind: "exit"; exitCode: number }
  | { kind: "pipe"; reason: PipeErrorReason; issues?: readonly StdinIssue[] }
  | {
      kind: "prompt";
      reason: PromptErrorReason;
      prompt: PromptErrorDetails;
      nonInteractiveReason?: NonInteractiveReason;
    }
  | { kind: "stdin"; reason: StdinErrorReason; line?: number; issues?: readonly StdinIssue[] };

export type HackshErrorKind = HackshErrorDetail["kind"];
export type ErrorDetailOf<K extends HackshErrorKind> = Extract<HackshErrorDetail, { kind: K }>;

export class HackshError extends Error {
  readonly #detail: HackshErrorDetail;

  constructor(message = "", detail: HackshErrorDetail = { kind: "error" }, options?: ErrorOptions) {
    super(message, options);
    this.name = "HackshError";
    if (detail.kind === "exit") assertExitCode(detail.exitCode);
    this.#detail = detail;
  }

  get detail(): HackshErrorDetail {
    return this.#detail;
  }
}
```

`error` は利用者が `new HackshError(message)` で報告する汎用の失敗に使う。既存の `assertExitCode` は errors に移し、0〜255 の整数という制約を維持する。詳細は列挙不可にし、例外のスプレッドや JSON 化で `result` が漏れないようにする。

### 利用側の移行

```ts
// 旧
throw new HackshExitError(2, "invalid input", { cause });

// 新
throw new HackshError("invalid input", { kind: "exit", exitCode: 2 }, { cause });
```

従来の `new HackshError(message, { cause })` は第2引数に `{ kind: "error" }` を挟む。JavaScript から旧形式を渡した場合も不正な detail を保持しないよう、未知・欠落した kind は TypeError にする。上のコード例はこの実行時検査を省略している。

```ts
try {
  await run();
} catch (error) {
  if (!(error instanceof HackshError)) throw error;
  const detail = error.detail;
  if (detail.kind === "validation") {
    reportIssues(detail.issues);
  } else {
    throw error;
  }
}
```

旧 `instanceof HackshUsageError` は validation も含んでいた。両方を対象にする箇所では明示的に2種類を扱う。旧 `error.command` は公開詳細から外し、利用者には `detail.route?.commandPath` を提供する。

## パッケージ境界

追加・変更する依存のみを示す。矢印は参照元から参照先へ向かう。

```mermaid
flowchart TD
  H[hacksh] --> E["@hacksh/errors"]
  P[parser] --> E
  R[runtime] --> E
  O[printer] --> E
```

- errors は `private: true` とし、内部依存はゼロにする。`scripts/check-boundaries.ts` とそのテストに反映する。`hacksh` がクラスと詳細型を再公開し、配布時は内部モジュールを同梱する。
- parser の検証情報、runtime の実行失敗・標準入力のデータ型、printer のエラー理由と要約型を errors に集める。実行関数、Zod からの変換、端末制御、描画処理は生成側・利用側に置く。実装型の参照が必要なら、失敗を記述するデータ部分だけを切り出す。
- `AnyCommandDef` は本体が保持する。ルーティング時に判明したパスを usage と validation に補い、表示用に元のコマンドが必要なら本体内の WeakMap で例外と関連付ける。例外を作り直さず、スタックと同一性を保つ。

## 要約と出力

`HackshErrorSummary` は表示・記録に必要な項目を選ぶ。各 kind の要約を返す関数の表を `{ [K in HackshErrorKind]: (detail: ErrorDetailOf<K>) => ... }` で検査し、その戻り値から組み込みの要約 union を導出する。変換時の switch は残余型が never になることを検査する。

- exec は `result.reason` のみを固有情報として出す。config はファイル名と位置、理由を許可し、原因例外や入力断片を出さない。detail 全体を properties にコピーしない。
- pipe は `kind: "pipe"` と reason を出す。issues を含める場合は stdin と同じ要約処理を通す。循環参照、ネストした cause、任意のログプロパティでも同じ保護を適用する。
- 通常の Error、Error 以外の throw、予期しない失敗の簡略表示は従来の `error`、`thrown`、`unexpected` として処理する。後二者は要約専用とし、外部例外を HackshError に変換しない。`hacksh/printer` の既存の `HackshErrorKind` は引き続き要約の全 kind を表すよう `HackshErrorSummary["kind"]` から導出する。

### Pipe の要約を受け取る Printer

`invalid-value` の例。要約の共通フィールドは省略する。現状は `reason` が追加プロパティに入り、予約キーの `issues` が消える。

```ts
// Before
const before = { kind: "error", properties: { reason: "invalid-value" } };

// After
const after = { kind: "pipe", reason: "invalid-value", issues: safeIssues };
```

外部 Printer の `switch (summary.kind)` に次の分岐を足す。既存の `never` 検査は残す。

```ts
case "pipe":
  return formatPipeFailure(summary.reason, summary.issues);
```

- `errors.test.ts` で issues あり・なしを比較し、入力値を含む元オブジェクトをそのまま転記しないことを確認する。ログ内の cause に入れた場合も検査する。
- `disconnected` は明示的に要約すれば pipe だが、実行時の自動報告と `onError` は抑止する。切断を理由に後続の別エラーを捨てない。

## 移行順と検証

1. 現行の `command-error.ts`、`run.ts`、`pipe-run.ts` の挙動をテストで固定する。usage と validation は既定値 2、invalid-environment は usage 表示なし、prompt のキャンセルは 130、空メッセージの exit は出力なし。stdin の tty、終了コード上書き、pipe 切断後の別の失敗も確認する。
2. errors を追加し、型と要約を移す。全 kind の正常例と不正な組み合わせの型テスト、情報漏洩の回帰テストを用意する。終了コードの switch では汎用の失敗も列挙し、未知の kind を default で握りつぶさない。
3. 生成側と利用側を同時に切り替える。旧クラスの生成だけを行っていた注入関数を整理する。`onError`、テスト用スタブ、対話 UI、ログ出力、利用例も対象にする。
4. `pnpm run ready`、`pnpm run test:packed`、`pnpm run test:prompt-pty` をルートで実行する。配布物から詳細型を絞り込めること、実行経路や公開エントリが異なっても同じ HackshError コンストラクタで判定できることを確認する。
