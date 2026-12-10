# Designs

## 1. 方針の要点

1. **入出力を宣言するコマンドは `definePipeCommand` で作る。** `run` は検証済みの入力を受け取り、出力を返すか yield する。stdout に書く API を `run` に渡さないので、誤用を実行時に拒否する仕組みは要らない。
2. **戻り値は契約データを持つ通常の `CommandDef` にする。** 実行のルーティング、ツリー記述、テスト用ヘルパーは既存のものをそのまま使う。
3. **事前検査は自前の最小 IR 同士を比べる同期の純粋関数にする。** 判定は 3 値で、`indeterminate` を成功と誤認させない。

---

## 2. 案の比較

| 案                                      | 概要                                                                                                                                           | 評価                                                                                                             |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A. `pipe` フィールド（旧案）            | `defineCommand({ pipe: { stdin, stdout }, run })`。`run` では契約値の `read` / `write` を使い、`output.print` などは実行時ファサードで拒否する | 拒否用のファサード、`write` の直列化、保留分の回収、出力回数の検査が必要になる。`run` の返り値は終了コードのまま |
| B. `definePipeCommand`（採用）          | 返り値と yield を出力にする別の定義関数                                                                                                        | 上の後始末が不要になる。JSON 出力は検証してから 1 回だけ書くので、部分出力が起きない。定義関数が増える           |
| C. `run` アダプタ                       | `defineCommand({ args, run: pipe({ input, output }, fn) })`                                                                                    | 定義関数は増えない。`args` の型が内側に流れる推論が不安定で、契約が関数の中に隠れる                              |
| D. `pipe` 宣言で `run` の型を切り替える | 入口は `defineCommand` だけ                                                                                                                    | 既存のオーバーロードが倍になり、推論とエラーメッセージが悪化する                                                 |

B を採る。旧案の §7 で範囲外にしていた「`ctx` の型で宣言を強制する方式」を、この判断で採用に変えた。

---

## 3. Example

### hook（JSON → JSON）

```ts
const guard = definePipeCommand({
  name: "guard",
  input: jsonPipe(HookInput),
  output: jsonPipe(HookResponse),
  args: z.object({ strict: z.boolean().optional() }),
  async run({ input, args, logger }) {
    if (isDangerous(input.tool_input, args.strict)) {
      throw new HackshExitError(2, "この操作は許可されていません");
    }
    return {};
  },
});
```

```sh
echo '{"tool_name":"Bash","tool_input":{"command":"ls"}}' | guard
# stdout: {}
# exit 0
```

### 行ごとの変換（JSON Lines → JSON Lines）

```ts
const publish = definePipeCommand({
  input: jsonLinesPipe(Release),
  output: jsonLinesPipe(Result),
  async *run({ input }) {
    for await (const item of input) yield await publishPackage(item);
  },
});
```

### 集計（JSON Lines → JSON）、入力のみ、出力のみ

```ts
definePipeCommand({
  input: jsonLinesPipe(Row),
  output: jsonPipe(Summary),
  async run({ input }) {
    let count = 0;
    for await (const _ of input) count++;
    return { count };
  },
});

definePipeCommand({
  input: jsonPipe(Notification),
  async run({ input }) {
    await notify(input);
  },
});

definePipeCommand({
  output: jsonLinesPipe(Package),
  async *run() {
    yield* listPackages();
  },
});
```

### サブコマンド木への組み込み

```ts
const cli = defineCommand({
  name: "agent-tools",
  subCommands: { guard, publish },
});
```

---

## 4. 型の形

| 入力               | `run` が受け取る `input`                                |
| ------------------ | ------------------------------------------------------- |
| なし               | なし（stdin を読まない）                                |
| `jsonPipe(S)`      | `z.output<S>`。`run` を呼ぶ前に読み取りと検証を済ませる |
| `jsonLinesPipe(S)` | `AsyncIterable<z.output<S>>`。1 回だけ消費できる        |

| 出力               | `run` の返り値                     |
| ------------------ | ---------------------------------- |
| なし               | `void`                             |
| `jsonPipe(S)`      | `Promise<z.input<S>>`              |
| `jsonLinesPipe(S)` | `AsyncGenerator<z.input<S>, void>` |

- `run` の形は出力の形式だけで決まる。
- 入力が JSON 1 値の場合は副作用より前に検証が終わるので、入力の誤りで副作用が起きることはない。
- 出力なしの `run` が数値を返しても、それを終了コードとして扱わない。終了コードの経路は §6 で決める。

---

## 5. 実行時の扱い

### 入力

- 既存の `StdinController` と `readJson` / `readJsonLines` に処理を任せる。JSON Lines は行番号付きで逐次検証する（`src/stdin.ts`）。
- 入力を宣言しないコマンドは stdin に触れない。

### 出力

- 返り値または yield された値を `JSON.parse(JSON.stringify(value))` で往復させ、その値を `safeParseAsync` で検証してから送る。`undefined` のキーは落ちるので、欠落として検出される。`bigint` と循環参照は違反にする。
- 違反は `HackshOutputError`（`HackshErrorKind` の `"output"`）で表す。終了コードは 1 で、usage は表示しない。違反した値は stdout に出さない。
- 契約出力は専用の経路でコンパクトな `JSON.stringify` として送る。`jsonl` は 1 行、`json` は 1 値。既存の `output.json` の表示は変えない。
- JSON Lines は 1 行の書き込みが終わるまで、次の値を generator に要求しない。今の出力は実行の最後にまとめて `drain` する作り（`src/run.ts`）なので、行ごとに待てる経路を新しく作る。

### 文書化する限界

- JSON Lines では、途中で失敗してもそれまでに出力した行と副作用は取り消せない。全件を受理してから副作用を始めたいなら、コマンド側で蓄積する。
- 保証の範囲は hacksh が管理する出力だけである。`process.stdout` や `console.log` への直接書き込みは対象外である。
- `checkPipe` の `compatible` は契約同士が噛み合うことしか示さない。外部データやコマンド本体の安全性は証明しない。

---

## 6. 未決事項

各項目の先頭の選択肢を推奨とする。

### 6.1 終了コードの経路

- **a. `HackshExitError` だけで表す。** 通常の完了は 0。ブロックは `throw new HackshExitError(2, "理由")` で表し、メッセージは stderr に出て stdout は空になる。入力だけのコマンドでも終わり方が同じになる。
- b. JSON を出しつつ非ゼロで終わるための専用の結果型を用意する。素の `{ output, exitCode }` を自動で判別すると、同じ形の JSON データと衝突する。そのため判別できる専用の型が要る。

Claude Code では、終了コードと JSON と stderr の組み合わせの意味が hook イベントごとに異なる。汎用 API に hook 固有の解釈を埋め込まず、まず a で出す。必要になったら b を足す。

`throw new HackshExitError(0)` を「明示的に何も出力せずに終わる」として許すかどうかも、ここで決める。

### 6.2 hacksh 自身のエラーの終了コード

今の `commandErrorExitCode` は次のように対応している。

| エラー                                 | 終了コード | hook での意味                                                                                       |
| -------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------- |
| usage・validation エラー、stdin が TTY | 2          | ブロック。hook の引数を設定ミスすると、すべてのツール呼び出しがブロックされ、usage 文がモデルに渡る |
| stdin の JSON 不正・スキーマ不一致     | 1          | 非ブロック。セキュリティ用の hook が素通しになる                                                    |

- **a. `definePipeCommand` に、エラー種別から終了コードへの対応を上書きする宣言を持たせる。**
- b. 対応は変えず、仕様に明記して利用者に回避させる。

### 6.3 出力を宣言したコマンドの無出力

hook では「意見なし、exit 0、stdout 空」がいちばん多い。

- **a. 宣言で無出力を許す（例: `jsonPipe(S).optional()`）。** そのうえで `undefined` を返したら何も出力しない。
- b. 常に `undefined` を無出力として扱う。
- c. 無出力は常に違反にする。

### 6.4 `run` に渡すコンテキスト

- **a. 既存の `CommandContext` から `output` と `stdin` を除き、`input` を足す。** `exec`・`signal`・`paths`・`data`・`rootArgs`・`logger`・`wait` はそのまま使える。
- b. 必要な能力だけを明示的に選んで渡す。

どちらの場合も、stdout を汚す経路が残るので扱いを決める。

- `showUsage()` は既定で stdout に出す。pipe コマンドでは stderr を既定にするか、コンテキストから外す。
- `exec` の `stdout: "inherit"` は子プロセスが stdout に直接書く。出力を宣言したコマンドでは拒否するか、stderr に回す。
- `prompt` は stdin を使う。入力を宣言したコマンドでは使えないようにする。

拒否の理由を stderr に出すとき、`logger` を使うとログレベルによって消える場合がある。確実に出したい場合は `HackshExitError` のメッセージを使う。

### 6.5 名前

- 契約値: **`jsonPipe` / `jsonLinesPipe`**（既存の `readJsonLines` と並べて衝突しにくい）か、`json` / `jsonLines`（短いが汎用的すぎる）か。
- 定義フィールド: **`input` / `output`** か、`stdin` / `stdout` か。`output` は `ctx.output` と同じ名前で意味が違う。ただし a 案のコンテキストでは `ctx.output` がなくなるので、衝突は起きない。
- ログ: 既存に合わせて `logger` にする（新しい名前 `log` は作らない）。

### 6.6 出力スキーマの `transform`

```ts
const S = z.string().transform((s) => s.length);
// output: jsonPipe(S) のとき、run は string を返す。stdout には何を出すか。
```

- **a. 検証に通った往復後の値をそのまま送り、変換結果は送らない。** 入力側の `input` は変換後の値なので非対称になる。このことを文書に書く。
- b. 変換結果を送る。この場合、下流のスキーマとの比較が `z.output` 基準になる。

### 6.7 stream（JSON Lines）の契約

| 論点                             | 推奨                                                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 途中で読むのをやめる             | 許す。読んでいない行は検証しない。無限ストリームや先頭だけ使うコマンドのため                                   |
| 入力の途中に不正な行がある       | その行を読んだ時点で、行番号付きの `HackshStdinError` を `for await` の中から throw する。それまでの出力は残る |
| yield した値が出力契約に違反する | `HackshOutputError` で止める。それまでの行は残る                                                               |
| 下流が先に閉じる（EPIPE）        | `generator.return()` を呼んで `finally` を走らせ、黙って exit 0 にする                                         |
| abort（`signal`）                | `generator.return()` で後始末してから終わる                                                                    |
| generator の `return` の値       | 型で禁止する（`AsyncGenerator<T, void>`）                                                                      |
| 0 件                             | 入力も出力も 0 行でよい                                                                                        |

EPIPE の扱いは今の `src/` にないので、新しく作る。

### 6.8 `definePipeCommandWith<Data>()` と `rootArgs`

`defineCommandWith<Data>()` に対応する `definePipeCommandWith` が要る。`rootArgs` と `data` の型推論を `defineCommand` と同じように通すこと、戻り値の型を広い `CommandDef` に潰さないことを確かめる。

### 6.9 テストヘルパー

`runTestCommand` はそのまま使える。ただし出力は `events` から探すことになり、型も付かない。

- **a. 型付きの `{ output, exitCode, error }` を返す薄いヘルパーを `hacksh/testing` に足す。**
- b. 足さない。

stdout に契約の出力だけが出ることと、終了前に送信が終わることは、`runTestCommand` のイベントでは確かめられない。実プロセスを通すテストを別に書く。

### 6.10 `checkPipe` を出す時期

- **a. `definePipeCommand` を先に出し、`checkPipe` は後のリリースで出す。** 契約データが定義に残っていれば、後から足しても既存の定義を変えずに済む。
- b. 同じリリースで出す。

### 6.11 公開ユニオンの追加

- `OutputPrintEvent["kind"]` に `"json-line"` を追加し、pretty Printer で明示的に分岐する。`OutputPrintEvent["kind"]` を網羅的に分岐している利用者の Printer は対応が必要になる。
- `HackshErrorKind` に `"output"` を追加する。
- `Output` の公開 interface にはメソッドを足さない。足すと、利用者が実装した `Output` が壊れる。

---

## 7. 事前検査 API（`checkPipe`）

```ts
const report = checkPipe([list, publish]);
console.log(renderPipeCheck(report));

checkPipe([{ external: "curl" }, publish]); // indeterminate（reason: external）
```

- 中心は IR 同士を比べる同期の純粋関数である。`checkPipe` はコマンド参照を受け取る薄いラッパーで、部分木のコマンドも渡せる。ルーティングや argv の解決は行わない。
- `definePipeCommand` で作っていないコマンドは未宣言の段として扱う。外部コマンドの段は `{ external: string }` で表す。
- `run` や副作用のある処理、Zod の検証関数は呼ばない。

### 結果

- `ok` の判別共用体に `status` を添える。`ok` は `compatible` のときだけ `true` である。
- issue は境界の 0 始まり index、項目の `path`、`code`、構造化した `expected` / `actual` を持つ。生データは含めない。
- `indeterminate` には理由コード `partial-overlap` / `opaque` / `undeclared` / `external` を付ける。

### 判定規則

- 形式が異なる（`json` → `jsonl` など）場合は `incompatible`。
- primitive・literal・enum が交わらない場合は `incompatible`。enum が部分的に重なる場合は `indeterminate`（`partial-overlap`）。
- 余剰キー: 非 strict な上流は、宣言外のキーを出し得るものとして扱う。
  - 上流の必須キーを strict な下流が受理しないと証明できれば `incompatible`。
  - 下流が必須とするキーが非 strict な上流に宣言されていない場合は、欠落と確定せず `indeterminate`。strict な上流に無い場合は `incompatible`。
- 下流に refine がある場合は `compatible` を出さない。上流の refine は無視してよい。
- 親に refine があっても子の構造は保持し、既知の項目で証明できる不一致は残す。

### IR

- 扱う型: string / number / boolean / null / literal / enum / object（`additional: "strip" | "strict" | "loose"`）と optional / default / nullable / readonly。
- それ以外のパスと `coerce` は `{ kind: "opaque" }` にする。opaque はパス単位で保持する。
- optional かどうかは `_zod.optin` ではなく `def.type` で判定する。
- 既存の内省（`src/schema.ts`）は最上位で止まるので、再帰する walker を新しく書く。循環するスキーマと default の動的値は実行せず、停止規則を設ける。
- `zod` / `zod/v4` / `zod/mini` で `def` の構造が同じことは、実測した版での事実である。peer 依存の全版での保証とは区別する。

### ツリー定義との関係（0008）

- `CommandTreeNode` に入出力の要約（形式と IR）を載せる。未宣言のときはキーごと省略する。
- `checkPipe` を後で出す場合（6.10 の a）でも、形式だけは先に載せられる。

---

## 8. 範囲外

- `--format` などの引数で出力契約が変わるコマンド。`checkPipe` では未宣言（`indeterminate`）として扱う。
- text などのフレーミング。
- シェルのパイプライン文字列の解析、検証用サブコマンドや予約フラグ、OS パイプへの自動フック。
- 別バイナリ間での定義の受け渡しと契約の版管理（0008 で `--describe` を見送っている）。
- 引数スキーマと I/O 契約の JSON Schema 公開。
- `hacksh/testing` で上流の出力を下流の stdin につなぐヘルパー。
- `defineCommand` で書いたコマンドの usage が stdout に出る問題。
