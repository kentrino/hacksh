---
title: 実行中の logger・signal・exec・wait を取得できる hacksh/context を提供する
theme: natural-api
---

# Problem

CLI が呼ぶ深いヘルパー関数やサブパッケージから、コマンドと同じログ設定・キャンセル通知・外部コマンド実行・待機表示を使うには、途中の関数すべてに `logger` / `signal` / `exec` / `wait` を引き回す必要がある。また、現在は `packages/runtime/src/exec.ts` に `createStubExec` 専用の `execContexts`（`AsyncLocalStorage`）が独立して存在しており、実行コンテキストのストアが二重になる。

# API 案

`hacksh` 本体と軽量サブパス `hacksh/context` の両方から `getContext` / `withContext` / `HackshContext` を提供する。

```ts
import { getContext } from "hacksh/context";

export async function extractSignatures(options: ExtractOptions) {
  const { logger, signal, exec, wait } = getContext();
  logger.debug("Discovering packages", { cwd: options.cwd });
  signal.throwIfAborted();
  return wait("Scanning workspace", () => exec("git", ["status", "--short"], { cwd: options.cwd }));
}
```

- `getContext()` は呼び出した時点のコンテキストを返す。モジュール初期化時ではなく関数内で取得する。
- `args`、`rawArgs`、`stdin`、`output`、`emit` はコマンド呼び出しに固有のため `CommandContext` に残す。
- ライブラリからは `hacksh` を `peerDependencies`（必要なら optional）として `hacksh/context` を import する。別 npm パッケージを新設しない代わりに、`hacksh` 自身の依存が伴うトレードオフを受け入れる。

# 内部設計

## 単一ストアとエントリ構成

- `packages/hacksh/src/context.ts` にストア、既定値、`getContext`、`withContext`、`HackshContext` を置き、`packages/hacksh/package.json` の `exports` に `"./context"` を追加する。`packages/hacksh/src/index.ts` からも同じ API を再エクスポートする。
- バンドルや二重インストールでモジュールが複製されても同じストアを共有できるよう、`globalThis` 上の `Symbol.for("hacksh/context/v1")` に 1 つの `AsyncLocalStorage` を置く。
- 既存の `packages/runtime/src/exec.ts` の `execContexts` は廃止し、この単一ストア内の非公開スロット（`ExecContext | undefined`）へ統合する。`ExecContext`（`terminal`、`print`、`onCommandEnd` など）は公開の `HackshContext` には露出しない。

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
- `exec`: 表示なし（`print` は破棄、`interactive: false`、専用 `TerminalLock`、コンテキストの `signal`）で実際に子プロセスを実行する `createExec`。初期化コストを抑えるため遅延生成する。
- `wait`: 引数検証と `signal.throwIfAborted()` を行い、表示なしで `work()` を実行して結果を返す。
- `createStubExec` は引き続き内部の `ExecContext` スロットを参照し、`runCommand` / `runTestCommand` の外で呼ばれた場合は従来どおり例外を投げる。

`withContext(patch, fn)` で `signal` だけを差し替えた場合、`exec` / `wait` を明示指定していなければ差し替え後の `signal` を使うように派生させる（`getContext().signal` と `getContext().exec` / `wait` のキャンセルが食い違わないようにする）。非公開の `ExecContext` スロットも `withContext` の内側へ引き継ぎ、`patch.signal` があれば反映する。

## 実行ライフサイクルとの接続

[0070](../../closed/0070-invocation-lifecycle/issue.md) の `packages/hacksh/src/invocation.ts` のハンドラ呼び出し箇所で、コマンドに渡す `{ logger, signal, exec, wait }` と内部 `ExecContext` を 1 回のストア実行で設定する。

```ts
await runWithInvocationContext({ logger, signal, exec, wait }, execContext, invoke);
```

# 完了条件

- [ ] `hacksh` と `hacksh/context` の両方から `getContext` / `withContext` / `HackshContext` を利用できる。配布物（`pnpm run test:packed`）で `hacksh` と `hacksh/context` の両エントリが同一の実行コンテキストを共有することを検証する。
- [ ] `runCommand` / `runTestCommand` 内で `getContext()` からハンドラと同一の `logger` / `signal` / `exec` / `wait` が取得でき、ログレベル・ファイル出力・キャンセル・`createStubExec` が反映される。
- [ ] `await` 後の継承、並行実行の分離、入れ子での部分上書き（`withContext({ logger: logger.getChild("sub") })` や `withContext({ signal })` による `exec` / `wait` への追従）、正常終了・例外・Promise 拒否後の親スコープ復帰をテストする。
- [ ] コマンド外で `getContext()` の `logger`（`with` / `getChild` 連鎖含む）・`signal`・`exec`・`wait` がフォールバック動作し、`createStubExec` は引き続きコマンド外で例外になることを確認する。
- [ ] `packages/runtime/src/exec.ts` の独立した `execContexts`（`AsyncLocalStorage`）を廃止し、単一ストアへ統合する。
- [ ] README と JSDoc に `hacksh/context` の使い方、コマンド外の挙動、テストでの差し替え例を記載し、`pnpm run ready`・`pnpm run test:packed`・`pnpm run test:prompt-pty` を通す。
