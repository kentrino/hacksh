---
title: サブパッケージから実行中の logger と signal を取得できる @hacksh/context を公開する
theme: natural-api
---

# Problem

CLI が呼ぶライブラリの深い関数でデバッグログを出すには、途中の関数にも logger を渡す必要がある。ライブラリの関数シグネチャを保ったまま、コマンドと同じログ設定とキャンセル通知を使いたい。

# API 案

ライブラリは `@hacksh/context` だけに依存する。CLI 側は従来どおり関数を呼ぶ。

```ts
import { getContext } from "@hacksh/context";

export async function extractSignatures(options: ExtractOptions) {
  const { logger, signal } = getContext();
  logger.debug("Discovering packages", { cwd: options.cwd });
  signal.throwIfAborted();
  return discoverPackages(options);
}
```

`getContext()` は呼び出した時点の値を返す。モジュールの初期化時に取得すると、その後のコマンド実行を反映しないため、関数内で取得する。コマンド外でも使えるよう、既定では出力しない logger と中断されていない signal を返す。`args`、`input`、`output` はコマンドに閉じる。

# 内部設計

`packages/context` に外部依存のない公開パッケージを追加する。既存の `Logger` インターフェースとプロパティの型、何も出力しない実装を置く。実際の出力は引き続き hacksh が担い、既存の型の公開元を維持する。[0068](../../closed/0068-internal-package-boundaries/issue.md) の非公開パッケージ分割とは別に、公開対象と依存検査に追加する。

hacksh は `@hacksh/*` をバンドルするため、ライブラリが直接 import したコピーと同じストアを参照できるようにする。同じ JS 実行環境内で互換性のあるコピーが共有するキーを定める。

```ts
import { AsyncLocalStorage } from "node:async_hooks";

export interface HackshContext {
  readonly logger: Logger;
  readonly signal: AbortSignal;
}

const key = Symbol.for("@hacksh/context/v1");
const registry = globalThis as typeof globalThis & {
  [key]?: AsyncLocalStorage<HackshContext>;
};
const storage = (registry[key] ??= new AsyncLocalStorage<HackshContext>());

export function getContext(): HackshContext {
  return storage.getStore() ?? defaultContext;
}

export function withContext<T>(patch: Partial<HackshContext>, fn: () => T): T {
  const parent = getContext();
  return storage.run(
    {
      logger: patch.logger ?? parent.logger,
      signal: patch.signal ?? parent.signal,
    },
    fn,
  );
}
```

[0070](../../closed/0070-invocation-lifecycle/issue.md) のハンドラ呼び出し箇所で、コマンドに渡す値をそのまま設定する。既存の exec 用ストアは独立して維持する。

```ts
const { logger, signal } = commandContext;
await withContext({ logger, signal }, () => command.run(commandContext));
```

`withContext({ logger: logger.getChild("extract") }, fn)` で配下のログだけを分類できる。省略した signal は親から引き継ぐ。伝播範囲はスコープ内で開始した非同期処理までとし、別プロセスや Worker への転送は対象外とする。

# 完了条件

- [ ] 配布物を使い、hacksh 本体と別にインストールした `@hacksh/context` から、ハンドラと同一の logger と signal が取得できることを検証する。ログレベル、ファイル出力、キャンセルが反映される。
- [ ] `await` 後の継承、並行実行の分離、入れ子での部分上書き、正常終了・例外・Promise の拒否後の親スコープ復帰をテストする。
- [ ] hacksh 未導入でも型検査と実行が通り、既定 logger の `with` と `getChild` を連鎖しても出力されない。
- [ ] 公開設定とリリース手順を整備し、README に関数内での取得例とテストでの差し替え例を載せる。
