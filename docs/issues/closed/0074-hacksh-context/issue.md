---
title: 実行中の logger・signal・exec・wait を取得できる hacksh/context を提供する
theme: natural-api
---

# Problem

CLI が呼ぶ深いヘルパー関数やサブパッケージから、コマンドと同じログ設定・キャンセル通知・外部コマンド実行・待機表示を使うには、途中の関数すべてに `logger` / `signal` / `exec` / `wait` を引き回す必要がある。また、現在は `packages/runtime/src/exec.ts` に `createStubExec` 専用の `execContexts`（`AsyncLocalStorage`）が独立して存在しており、実行コンテキストのストアが二重になる。

# API 案

`hacksh` 本体とサブパス `hacksh/context` の両方から `getContext` / `withContext` / `HackshContext` を提供する。

```ts
import { getContext } from "hacksh/context";

export async function extractSignatures(options: ExtractOptions) {
  const { logger, signal, exec, wait } = getContext();
  logger.debug("Discovering packages", { cwd: options.cwd });
  signal.throwIfAborted();
  return wait(() => exec("git", ["status", "--short"], { cwd: options.cwd }), {
    message: "Scanning workspace",
  });
}
```

- `getContext()` は呼び出した時点のコンテキストを返す。モジュール初期化時ではなく関数内で取得する。
- `withContext<T>(patch: Partial<HackshContext>, fn: () => T): T` は指定したフィールドだけを上書きしたスコープで `fn` を実行し、省略したフィールドは親から引き継ぐ。伝播範囲はスコープ内で開始した非同期処理までとし、別プロセスや Worker への転送は対象外とする。
- `args`、`rawArgs`、`stdin`、`output`、`emit` はコマンド呼び出しに固有のため `CommandContext` に残す。
- ライブラリからは `hacksh` を `peerDependencies` として `hacksh/context` を import する。別 npm パッケージを新設しない代わりに、`hacksh` 自身の依存が伴うトレードオフを受け入れる（ただし `hacksh/context` から `ink` / `react` を静的 import しないことは配布物検査で維持する）。

# 内部設計

## 単一ストアとエントリ構成

- `packages/hacksh/src/context.ts` にストア、既定値、`getContext`、`withContext`、`HackshContext` を置く。`packages/hacksh/package.json` の `exports` に `"./context"` を追加し、`packages/hacksh/vite.config.ts` の `pack.entry` にも `src/context.ts` を追加する。`packages/hacksh/src/index.ts` からも同じ API を再エクスポートする。
- バンドルや二重インストールでモジュールが複製されても同じストアを共有できるよう、`globalThis` 上の `Symbol.for("hacksh/context/v1")` に 1 つの `AsyncLocalStorage` を置く。
- 既存の `packages/runtime/src/exec.ts` の `execContexts` は廃止し、この単一ストア内の非公開スロット（`execContext?: ExecContext` と `waitContext?: WaitContext`）へ統合する。非公開スロットは公開の `HackshContext` には露出しない。

```ts
export interface HackshContext {
  readonly logger: Logger;
  readonly signal: AbortSignal;
  readonly exec: Exec;
  readonly wait: Wait;
}
```

## コマンド外での既定動作と `withContext`

コマンド外（単体テストや通常の Node スクリプト）でも 4 フィールドすべてがそのまま使えるフォールバックを返す。

- `logger`: 何も出力しない no-op logger（`with` / `getChild` の連鎖も無出力）。
- `signal`: 中断されない既定の `AbortSignal`。
- `exec`: 表示なし（`print` は破棄、`interactive: false`、専用 `TerminalLock`、コンテキストの `signal`）で実際に子プロセスを実行する `createExec`。既定インスタンスは初回利用時に遅延生成する。
- `wait`: 表示なし（`print` は破棄、`interactive: false`、呼び出しごとに独立した `TerminalLock`、コンテキストの `signal`）の `createWait` を使い、並行フォールバック `wait` が衝突しないようにしつつ、引数検証・実行中の abort 検出を含め通常の `wait` と同じ契約を保つ。
- `createStubExec` は引き続き非公開スロットの `execContext` を参照し、`runCommand` / `runTestCommand` の外で呼ばれた場合は従来どおり例外を投げる。

`withContext(patch, fn)` の規則:

- `patch.signal` が指定された場合、親のキャンセル（Ctrl-C や broken pipe）を失わないよう `nextSignal = AbortSignal.any([parent.signal, patch.signal])` で合成する。
- `patch.signal` が指定され、かつ `patch.exec` が未指定の場合:
  - 実行元の `exec` が `createStubExec` 由来（内部ブランドで識別）ならラッパーで包まずそのまま引き継ぎ、非公開スロットの `execContext` 経由で `nextSignal` に追従させる（`exec.calls[n].options` を汚染しない）。
  - 実行元の `exec` が `createExec` 由来の既定実装なら `createExec({ ...execContext, signal: nextSignal })` で派生させる。
  - 利用者が差し替えた不透明なカスタム `exec`（`RunCommandOptions.exec` や親の `withContext({ exec })`）の場合は、呼び出し時の `options.signal` と `nextSignal` を合成して渡すラッパーで追従させる。
  - 非公開スロットの `execContext` がある場合は `{ ...execContext, signal: nextSignal }` を引き継ぐ（コマンド外では非公開スロットに `execContext` を入れない）。
- `patch.signal` が指定され、かつ `patch.wait` が未指定の場合:
  - 非公開スロットの `waitContext`（コマンド外ならフォールバック用の `WaitContext`）を使って `createWait({ ...waitContext, signal: nextSignal })` で派生させる。
  - 親が `withContext({ wait })` で差し替えたカスタム `wait` がある場合は、`nextSignal` の事前・事後中断を尊重するラッパーで追従させる。

## 実行ライフサイクルとの接続

[0070](../0070-invocation-lifecycle/issue.md) の `packages/hacksh/src/invocation.ts` のハンドラ呼び出し箇所で、コマンドに渡す `{ logger, signal, exec, wait }` と内部スロット `{ execContext, waitContext }` を 1 回のストア実行で設定する。

```ts
await runWithInvocationContext(
  { logger, signal, exec, wait },
  { execContext, waitContext, customExec: invocation.exec !== undefined },
  invoke,
);
```

# 完了条件

- [x] `hacksh` と `hacksh/context` の両方から `getContext` / `withContext` / `HackshContext` を利用できる。配布物（`pnpm run test:packed`）で `hacksh` と `hacksh/context` が同一の実行コンテキストを共有すること、および `hacksh/context` が `ink` / `react` を静的 import しないことを検証する。
- [x] `runCommand` / `runTestCommand` 内で `getContext()` からハンドラと同一の `logger` / `signal` / `exec` / `wait` が取得でき、ログレベル・ファイル出力・キャンセル・`createStubExec` が反映される。
- [x] `await` 後の継承、並行実行の分離、入れ子での部分上書き（`withContext({ logger: logger.getChild("sub") })` や `withContext({ signal })` による親キャンセル維持と `exec` / `wait` への追従）、正常終了・例外・Promise 拒否後の親スコープ復帰をテストする。
- [x] コマンド外で `getContext()` の `logger`（`with` / `getChild` 連鎖含む）・`signal`・`exec`・`wait` がフォールバック動作し、`createStubExec` は引き続きコマンド外で例外になることを確認する。
- [x] `packages/runtime/src/exec.ts` の独立した `execContexts`（`AsyncLocalStorage`）を廃止し、単一ストアへ統合する。
- [x] README と JSDoc に `hacksh/context` の使い方、コマンド外の挙動、テストでの差し替え例を記載し、`pnpm run ready`・`pnpm run test:packed`・`pnpm run test:prompt-pty` を通す。
