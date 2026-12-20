---
title: プロンプトで秘密入力と複数選択を扱えるようにする
theme: new-feature
---

# 課題

トークンやパスフレーズの入力、複数パッケージの選択を CLI 作者が独自に実装すると、既存のプロンプトと端末の排他制御やキャンセル処理を共有しにくい。

# 共通仕様

同じ issue で扱い、秘密入力、複数選択の順に独立して実装・検証する。それぞれ公開型、端末入力、描画、テスト用スタブ、README の使用例までを含める。

- 既存の単一 printer と端末ロックを使い、Ctrl-C・Escape によるキャンセル、signal による中断、EOF、重複呼び出しを既存の prompt と同じ規則で扱う。
- 非対話環境では入力を待たず、既存の `HackshError`（`detail.kind === "prompt"`、`reason: "non-interactive"`）を返す。プロンプトの kind に `password` と `multiselect` を追加する。

## 秘密入力

```ts
const token = await prompt.password({ message: "API token" }); // string
```

- 入力中は文字数も分からないよう完全に非表示とし、入力が表示されない旨を案内する。確定時も値を表示しない。初版はマスク文字の切替、初期値、検証コールバックを設けない。
- Backspace は text と同じく末尾の Unicode コードポイントを1つ削除する。Enter で空文字も含め、前後の空白を保持したまま確定する。
- 入力値は入力処理内に保持し、呼び出し元への戻り値としてのみ渡す。キーごとの描画イベントは発行しない。カスタム printer に渡す状態、PrintEvent、エラー、ログ、スタブの呼び出し履歴に値や文字数を含めない。
- 戻り値を利用者が出力する場合は保護の対象外。コマンド引数の `secret: true` とは別に、外部コマンドに渡す場合は `redact` に明示する。

## 複数選択

```ts
const targets = await prompt.multiselect({
  message: "Packages",
  options: [{ value: "cli" }, { value: "core" }],
  initialValues: ["core"],
  min: 1,
}); // ("cli" | "core")[]
```

- `options`、`label`、`hint`、`sortBy` は select と同じ仕様とする。戻り値は選択操作の順に依存せず、表示順の値の配列とする。初期選択は `initialValues` で指定し、候補のリテラル型を広げない。既定は未選択。
- 最初の行にカーソルを置き、上下キーで select と同様に移動する。Space で選択を切り替え、Enter で確定する。カーソルと選択済みの印を区別し、選択件数を表示する。初版に全選択キーは設けない。
- `min` の既定は 0、`max` は候補数。最小数未満で Enter を押した場合は必要数を案内して入力を続ける。最大数に達した状態で追加しようとした場合は選択を変えず上限を案内する。解除は常に可能。
- 候補は1件以上、値は一意とする。上下限は `0 <= min <= max <= 候補数` の整数とする。初期値の重複、候補外の値、上限超過を含む設定違反は入力開始前に `invalid-options` とする。最小数未満からの開始は許可する。

# 完了条件

- PTY で秘密入力の貼り付け、削除、確定、キャンセル、中断を検証する。入力中から終了後まで端末出力に秘密値が残らず、次のプロンプトで端末が正常に使える。
- カスタム printer、JSON 出力、失敗時のエラー、スタブの履歴にも秘密値が残らないことを検証する。
- 複数選択の型推論、安定ソート、初期選択、空配列の確定、上下限と再操作、不正設定を検証する。
- 両方で非対話時の拒否、端末ロックの解放、`createStubPrompter` と `runTestCommand` によるテストを確認する。

# 関連ファイル

- `packages/runtime/src/prompts.ts`
- `packages/printer/src/interactive.ts`
- `packages/errors/src/detail.ts`
- `packages/hacksh/src/testing.ts`
- `README.md`
