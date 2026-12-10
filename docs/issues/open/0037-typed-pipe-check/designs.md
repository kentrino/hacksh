# Designs

## 1. 方針の要点

1. **契約を唯一の情報源にし、型・実行時保護・静的検査を導出する。** 入出力を持つコマンドは `definePipeCommand`（および `definePipeCommandWith<Data>()`）で定義し、記述子は `pipe.json(schema, { empty?: boolean })` と `pipe.jsonLines(schema)` に統一する。端を持たない場合は省略する。
2. **チャネルを型と実行時の両方で隔離する。** `run` のコンテキストから `output`・`stdin`・`prompt`・`showUsage` を外し、宣言に応じた `input` と `await emit(value)` だけを渡す。`run` の返り値は `defineCommand` と同じく終了コードのみにする。
3. **専用 sink で背圧と下流切断を扱う。** 既定の `PrintQueue`・`consoleWriter`・`normalizeJson` を通さず、`PreparedOutput.stdout` へ直接書き込む専用経路を設ける。既存の `Output`・`OutputPrintEvent`・`HackshErrorKind`・`ExecFailureReason` の公開ユニオンは増やさない。
4. **終了コードの写像は起動単位で制御する。** `runMain` / `runCommand` に `exitCodes` オプションを設け、コマンド解決前エラーや `prepareOutput` 失敗も含めて hook 仕様などに合わせられるようにする。
5. **事前検査は 2 項の純粋関数 `checkPipe(upstream, downstream)` とする。** 包含証明と反例証明を分離した 3 値判定（`compatible` / `incompatible` / `indeterminate`）とし、副作用や getter を一切評価しない。

---

## 2. Example

### hook（JSON → JSON + 起動単位の終了コード写像）

```ts
const guard = definePipeCommand({
  name: "guard",
  input: pipe.json(HookInput),
  output: pipe.json(HookResponse, { empty: true }),
  args: z.object({ strict: z.boolean().optional() }),
  async run({ input, emit, args, logger }) {
    const verdict = evaluatePolicy(input, args.strict);
    if (verdict.allow) {
      return 0; // empty: true のため無出力で正常終了できる
    }
    logger.warn(verdict.reason); // stderr
    await emit({ decision: "block", reason: verdict.reason });
    return 2;
  },
});

await runMain(guard, {
  exitCodes: { usage: 1, stdin: 2, pipe: 2, error: 1, unexpected: 2 },
});
```

### 一覧生成（出力のみ: JSON Lines）

```ts
const listPackages = definePipeCommand({
  name: "list-packages",
  output: pipe.jsonLines(PackageSchema),
  async run({ emit, logger, signal }) {
    for await (const pkg of scanPackages({ signal })) {
      logger.info(`found ${pkg.name}`); // stderr
      await emit(pkg);
    }
  },
});
```

### フィルタ・変換（JSON Lines → JSON Lines）

```ts
const onlyPublic = definePipeCommand({
  name: "only-public",
  input: pipe.jsonLines(PackageSchema),
  output: pipe.jsonLines(PublicPackageSchema),
  async run({ input, emit }) {
    for await (const pkg of input) {
      if (!pkg.private) {
        await emit({ name: pkg.name, version: pkg.version });
      }
    }
  },
});
```

### シンク（入力のみ: JSON Lines）

```ts
const publish = definePipeCommand({
  name: "publish",
  input: pipe.jsonLines(PublicPackageSchema),
  async run({ input, exec, logger }) {
    let count = 0;
    for await (const pkg of input) {
      await exec("npm", ["publish", pkg.name], { stdout: "print" });
      count += 1;
    }
    logger.info(`published ${count} packages`);
  },
});
```

### サブコマンド木への組み込みと事前検査

```ts
const cli = defineCommand({
  name: "agent-tools",
  subCommands: { guard, listPackages, onlyPublic, publish },
});

for (const [upstream, downstream] of [
  [listPackages, onlyPublic],
  [onlyPublic, publish],
] as const) {
  const result = checkPipe(upstream, downstream);
  if (result.status !== "compatible") {
    throw new Error(JSON.stringify(result));
  }
}
```

---

## 3. 定義とコンテキストの型

### 3.1 定義関数と記述子

- `definePipeCommand` と `definePipeCommandWith<Data>()` を提供する。`defineCommand` / `defineCommandWith<Data>()` と同様に名前推論・`Data` / `Root` の型伝播・`rootArgs` を維持する。
- 記述子は次の 2 種類とし、端を持たない場合は `input` / `output` を省略する。
  - `pipe.json(schema, { empty?: boolean })`
  - `pipe.jsonLines(schema)`
- `definePipeCommand` は契約メタデータを持つ通常の `CommandDef` を返し、`RootCommandDef` に代入できる。`subCommands`、`runCommand`、`runMain`、`describeCommandTree`、`runTestCommand` にそのまま渡せる。
- 返す `CommandDef` の `run` は標準シグネチャのアダプタとし、実際の pipe 実行分岐は `executeCommand` が `resolved.command` の契約を見て行う。
- 親コマンドの pipe 契約は子コマンドに継承しない。`validateCommand` に追加のハイブリッド制約は設けない。`--help` / `--version` は `resolveCommand` 直後の既存経路のまま振る舞う。

### 3.2 `run` コンテキストと返り値

- 既存の `CommandContext` から `output`・`stdin`・`prompt`・`showUsage` を除外する。`args`・`rootArgs`・`data`・`logger`・`wait`・`exec`・`signal`・`paths` は引き続き利用できる。
- 宣言に応じたメンバーをコンテキストへ追加する。

| 入力宣言            | コンテキストの `input`                           |
| ------------------- | ------------------------------------------------ |
| 省略                | 存在しない（stdin を読まない）                   |
| `pipe.json(S)`      | `z.output<S>`（`run` 前に読み取り・検証済み）    |
| `pipe.jsonLines(S)` | `AsyncIterable<z.output<S>>`（1 回だけ消費可能） |

| 出力宣言                   | コンテキストの `emit`                  |
| -------------------------- | -------------------------------------- |
| 省略                       | 存在しない                             |
| `pipe.json(S, { empty? })` | `(value: z.input<S>) => Promise<void>` |
| `pipe.jsonLines(S)`        | `(value: z.input<S>) => Promise<void>` |

- `run` の返り値は `defineCommand` と同じく終了コード（`number | void | Promise<number | void>`）のみとする。

---

## 4. 実行時の扱い

### 4.1 入力

- 既存の `StdinController`（`src/stdin.ts`）を再利用し、TTY 判定・空入力・行番号・単回読み取り・中断の規則を維持する。
- `pipe.json` は `run` を呼ぶ前に読み取りと検証を済ませるため、入力不正時にコマンド本体の副作用が起きない。
- `pipe.jsonLines` は `for await` で読んだ行ごとに検証し、途中で読むのを止めた場合、未読の行は検証しない。不正行は行番号付きの `HackshStdinError` になる。
- 入力を宣言しないコマンドは stdin に一切触れない。`--help` や引数エラー時に stdin の EOF を待たない。

### 4.2 出力・直列化・エラー

- `emit(value)` は入力値をスキーマで非同期検証（`safeParseAsync`）し、検証後の `z.output<S>` を厳格に JSON 直列化して 1 行（コンパクト JSON + `\n`）で送出する。`normalizeJson` は使わない。
- 厳格直列化の規則:
  - 有限数・文字列・真偽値・`null`・密な配列・通常オブジェクトのみを許可する。
  - オブジェクトのプロパティ値が `undefined` のキーは省略する。
  - それ以外の非 JSON 値（トップレベルや配列要素の `undefined`、`bigint`、非有限数、`Date`、`toJSON`、getter、循環参照など）は契約違反とする。
- `pipe.json` の出力回数検査:
  - 2 回目の `emit` は契約違反とする。
  - 正常終了（終了コード 0 または `undefined`）時に未送達の場合は契約違反とする。ただし `{ empty: true }` の場合は 0 回を許す。
  - 非ゼロ終了（`return 2` や `HackshExitError` 等）時は未出力を許す。
- 出力契約違反は新設の `HackshPipeError extends HackshError` で表す。
  - クラス上に `reason` と `issues` を持つ。
  - `HackshErrorSummary` 上の `kind` は既存の `"error"` を用いる（`HackshErrorKind` には追加しない）。
  - 既定の終了コードは 1 とし、usage は表示しない。違反した値は stdout に出さない。

### 4.3 専用 sink と背圧

- `PreparedOutput`（`src/run.ts`）に `stdout: TerminalOutput` を保持し、`PrintQueue` と `consoleWriter` を迂回して専用 sink へ渡す。
- 書き込み先の判定は `write.length` に依存せず、次の 2 経路に分ける。
  1. **イベント対応 stream**: `on` / `once` / `removeListener` の 3 メソッドを持つ場合。専用内部アダプタで `'error'` リスナーにより EPIPE を検出し、`write()` が `false` を返したときは `'drain'` を待つ（write コールバック完了は待たない）。
  2. **最小 `OutputWriter`**: それ以外。同期完了として扱い、同期 throw のみを失敗として捕捉する。
- `emit` は呼び出し順に直列化し、1 件ずつ背圧を待つことで未処理キューが無制限に膨らまないようにする。
- `run` の終了時には未完了の書き込みと失敗を回収する。`run` が 0（または `undefined`）を返した後に未完了の `emit` が失敗した場合は、失敗終了とする。

### 4.4 `exec` の保護

- `ExecOptions.stdout` の既定値 `"pipe"`（`src/exec.ts`）は変更しない。
- `ExecContext` に `blocksInheritedStdout` を追加し、既存の `blocksInheritedStdin` と同じ位置（`TerminalLock` 取得前）で、解決済み `stdio.stdout === "inherit"` のみを既存 reason `"overlapping"` で拒否する。
- `stderr: "inherit"` は stdout を汚さないため拒否しない。
- `dryRun` は拒否判定より前に `skipped` を返す現行の順序を維持する。
- 子プロセスの出力を診断用途で見せたい場合は `stdout: "print"`（既定 Printer で `stderr` に出力される）を案内する。
- `createStubExec` も `activeExecContext()` を経由するため、実実行とスタブの双方で一貫して拒否される。

### 4.5 下流切断（EPIPE）と中断

- `executeCommand` 内で派生 `AbortSignal`（`AbortSignal.any([signal, brokenPipe.signal])`）を作り、`ctx.signal`・`StdinController`・`ExecContext` へ渡す。
- 切断の判定は、pipe 実行・入力準備・sink 終了待ちを包む `executeCommand` の内側境界で行う。対象は「`brokenPipe` フラグが立っており、かつ外部 `signal` が abort されていない」場合に限る。
  - 外部 `signal` による中断が先に確定していれば、従来の中断経路を優先する（`AbortSignal.any` により `error === invocation.signal.reason` の同一性は保たれる）。
  - 切断とは無関係な業務エラーは、`jsonLines` の exit 0 で握り潰さない。
- 切断時の終了コードとエラー報告:
  - **`pipe.json` で未送達**: `HackshPipeError`（`reason: "disconnected"`）として終了コード写像の `pipe` 分類に乗せ、エラー報告は抑止する。`run` が切断を catch して 0 や `undefined` を返した場合でも、未送達を優先して失敗終了にする（hook の fail-open を防ぐ）。明示的な非ゼロ終了コードは保持する。
  - **`pipe.jsonLines` で切断により打ち切り**: exit 0 で終了し、エラー報告は抑止する。明示的な非ゼロ終了コードは保持する。
  - いずれの場合も、切断後の `emit` は毎回 reject する。

### 4.6 起動単位の終了コード写像

- `RunMainOptions` と `RunCommandOptions` に次のオプションを追加する。

```ts
type ExitCodeOverrides = Partial<
  Record<"usage" | "stdin" | "pipe" | "error" | "unexpected", number>
>;
```

- 各キーの対象:
  - `usage`: `HackshUsageError`・`HackshValidationError`（引数不正・サブコマンド誤指定・親セグメントの引数エラー等）
  - `stdin`: `HackshStdinError` 全 reason
  - `pipe`: `HackshPipeError` 全 reason
  - `error`: その他の `HackshError`
  - `unexpected`: 非 `HackshError` の例外。`runMain` の報告経路でのみ有効とし、`runCommand` は従来どおり reject する
- 適用範囲にはコマンド解決前エラー、親引数のエラー、`prepareOutput` の失敗も含める。
- 写像の対象外: `HackshExitError`、`cancelled`（130）、シグナルによる中断。
- 範囲外（有効な終了コード整数以外）の値が指定された場合は `TypeError` を投げる。

---

## 5. テスト（`runTestCommand`）

- `TestCommandResult`（`src/testing.ts`）に `records?: readonly unknown[]` を追加する。
- `records` は stdout を傍受して再パースするのではなく、テスト実行時の内部収集フックにより sink が書き込み成功した wire 値を `CommandOutcome` 経由で返す。
- 失敗した書き込みは `records` に含めない。通常実行（非テスト）では全件をメモリに保持しない。
- 通常の `defineCommand` コマンドでは `records` は `undefined` とする。
- 実プロセスでの stdout 隔離・背圧・EPIPE・終了コード写像は、実プロセスを起動する統合テストで検証する。

---

## 6. 事前検査 API（`checkPipe`）

```ts
const result = checkPipe(upstream, downstream);
// result.status: "compatible" | "incompatible" | "indeterminate"
```

- 隣接する 2 コマンドを受け取る同期の純粋関数とする。`run`、副作用のある処理、Zod の検証関数や getter は一切実行しない。
- `definePipeCommand` で作られていない通常コマンドが渡された場合は `indeterminate` とする。

### 6.1 3 値判定の原則（包含証明と反例証明の分離）

- **`compatible`**: 上流が送りうるすべての値を下流が受理すると証明できた場合のみ返す。
- **`incompatible`**: 下流が拒否する値を上流が実際に送出しうると証明できた場合のみ返す。
- **`indeterminate`**: 上記のどちらも証明できない場合はすべて `indeterminate` とする。

### 6.2 フレーミングと端の規則

- 端の欠落（上流に出力がない、下流に入力がない）は `incompatible`。
- フレーミングの対応:
  - `json` → `json`: 可
  - `jsonLines` → `jsonLines`: 可
  - `json` → `jsonLines`: 可（1 行コンパクト JSON は 1 件の JSON Lines として受理できる）
  - `jsonLines` → `json`: `incompatible`
- `pipe.json(S, { empty: true })` の上流から `pipe.json` 入力の下流へは `incompatible`（空入力は `HackshStdinError(reason: "empty")` で失敗するため）。

### 6.3 スキーマ比較と Zod 内省の規則

- **オブジェクトの意味論**:
  - `strip` の上流は、宣言されたキーのみを送出する閉じたオブジェクトとして扱う。
  - 余剰キーを出しうる開いたオブジェクトは `loose` と `catchall` のみとする。
  - `default` は下流の入力側でのみ「キー省略可」として扱い、`def.defaultValue` は読まない。
- **check の扱い（ホワイトリスト方式）**:
  - 上流側の check を無視してよいのは **包含証明（`compatible`）** のときに限る。上流に `refine` 等がある場合にそれを無視して作った反例では `incompatible` にしない（`indeterminate` とする）。
  - 下流側の組み込み check は、既知の check 名のホワイトリストに載っており、かつ上流に境界値・`inclusive` 等が一致する同等の制約がある場合のみ証明済みとする。
  - `z.int()`（`def.format === "safeint"`）と `z.number().int()`（`number_format` check）など、同じ制約の複数表現は比較前に正規化する。
  - `custom`（`refine` / `superRefine` / 関数 `check()`）、`overwrite`（`trim` / `toLowerCase` 等）、未知の check 名、`transform`、`coerce`、codec はすべて `indeterminate` とする。
  - 同一スキーマ参照であることだけを理由にした短絡判定は行わない（下流に `custom` check がある場合は `indeterminate`）。
- **shape の 2 形対応と循環停止**:
  - `zod@4` の `z.object` は未評価時に `def.shape` が getter（`desc.get.raw` を保持）であり、1 度 `safeParse` を通すと値プロパティに置き換わる。
  - `Object.getOwnPropertyDescriptor(def, "shape")` で accessor 形と値形の両方に対応する。accessor の場合は `raw` の各キーをプロパティ記述子で調べ、未評価の getter キーや `raw` のない accessor は getter を実行せずに `indeterminate` とする。
  - どちらの形でも訪問済み集合（`visited`）で循環を停止する。

---

## 7. 範囲外

- 通常コマンド（`defineCommand`）の `output.*` に対する背圧・EPIPE 対応（既定の `consoleWriter` と fire-and-forget の `PrintQueue` は既存挙動として維持する）。
- `HackshErrorKind`・`ExecFailureReason`・`OutputPrintEvent` への新規リテラル追加（公開互換方針の確定まで `kind: "error"` と `"overlapping"` を用いる）。
- `describeCommandTree` / `CommandTreeNode` と `--help` での入出力契約公開（フレーミング種別、スキーマ、JSON Schema 出力）。
- 親コマンドの `run` が既定 stdout の `ctx.showUsage()` を呼ぶ既存パターンの変更。
- `console.log`・`process.stdout.write` の直書きや依存ライブラリによる stdout 出力のサンドボックス化。
- 出力側で wire 表現へ変換する Zod codec（encode 方向）。codec を含むスキーマは `indeterminate` とする。
- `checkPipe` の型レベル版、3 段以上を一括で検査する API、結果を人間向けに描画する `render*` 関数。
- コマンド単位の終了コード上書き（1 つの CLI に hook と人間向けコマンドが同居する場合は別エントリに分けて回避する）。
- stdout と stderr が両方 TTY のときの `wait` フレーム描画と pipe 出力の表示調停。
- Zod `^4.0.0` の複数マイナー版に対する内部表現互換テスト行列の整備（実測は `4.6.7` 基準のため、実装時に検証・拡張する）。
