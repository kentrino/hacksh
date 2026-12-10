# Designs

## 1. 方針の要点

1. **契約は小さな値として共有する**。`jsonPipe(schema)` / `jsonLinesPipe(schema)` が返す契約値を `defineCommand` の `pipe` に宣言し、`run` でも同じ値の `read` / `write` を使う。`CommandDef` と `CommandContext` の型引数は変えない。
2. **事前検査は自前の最小 IR 同士を比べる同期の純粋関数にする**。Zod スキーマから IR を作り、`describeCommandTree` と検査 API で同じ IR を共有する。JSON Schema 変換には依存しない。
3. **判定は 3 値にする**。包含を証明できれば `compatible`、受理集合が交わらないことを証明できれば `incompatible`、それ以外は `indeterminate`。未確定を成功と誤認させない。

---

## 2. 宣言と契約値

```ts
const listed = jsonLinesPipe(z.strictObject({ name: z.string(), version: z.string() }));
const release = jsonLinesPipe(z.object({ name: z.string(), tag: z.string() }));

const list = defineCommand({
  pipe: { stdout: listed },
  async run({ output }) {
    await listed.write(output, { name: "core", version: "1.0.0" });
  },
});

const publish = defineCommand({
  pipe: { stdin: release },
  async run({ stdin }) {
    for await (const item of release.read(stdin)) await publishPackage(item);
  },
});
```

- `pipe?: { stdin?; stdout? }` は `CommandDef` の任意フィールドである。未宣言のコマンドの挙動は変えない。
- 契約値のシリアライズ値は `"json" | "jsonl"` である。関数名は既存の `readJsonLines` に合わせて `jsonLines` 系にする。
- `read(stdin, options?)` は Zod の output 型を返す。`options` は `StdinReadOptions`（`allowTTY` を含む）をそのまま受け取り、既存の `StdinController` に委譲する。JSON Lines は既存どおり逐次検証する。
- `write(output, value)` は Zod の input 型を受け取り、非同期に検証するので必ず await する。

### 宣言済みコマンドでの実行時の扱い

- 契約の照合は、実行ごとに生成される `Output` / `Stdin` に対してモジュール内の `WeakMap` で状態を持たせて行う。公開 interface は変えない。入れ子実行でも状態は混ざらない。
- **stdin**: `stdin` を宣言したコマンドの `ctx.stdin` は、`readText` / `readLines` / `readJson` / `readJsonLines` を拒否するファサードにする。`isTTY` と `blocksInheritedStdin` は素通しする。拒否は作者の誤用なので `TypeError` で表し、`StdinErrorReason` は広げない。宣言と異なる契約値での `read` も拒否する。
- **stdout**: `stdout` を宣言したコマンドでは、`print` / `println` / `json` を同期の throw で拒否する。宣言と異なる契約値での `write` も拒否する。
- **write の値**: `JSON.parse(JSON.stringify(value))` で往復させた値を `safeParseAsync` で検証し、検証に通った値そのものを送る。parse の変換結果は送らない。`undefined` のキーは落ちて欠落として検出される。`bigint` と循環参照は `invalid-value` にする。
- **送信経路**: 契約出力には `normalizeJson` をかけ直さず、専用経路でコンパクトな `JSON.stringify` を出す（`jsonl` は 1 行、`json` は整形した 1 値）。これで検証した値とワイヤ上の値が一致する。既存の非契約 `output.json` の表示は変えない。
- **直列化と終了処理**:
  - `write` は実行単位の Promise チェーンで直列化し、最初の失敗を保持する。
  - 正常 return・非ゼロ終了・throw のどの経路でも、保留中の `write` を回収する。失敗が重なった場合は元の例外を優先し、`write` の失敗は `cause` に保持する。回収後は状態を閉じ、以降の遅延 `write` は拒否する。
- **出力回数**: `json` 契約で 2 回目の `write` は違反である。未出力の検査は終了コード 0 の正常終了に限る。`jsonl` は 0 件でもよい。
- `--help` / `--version` は `run` の前に終わるので対象外である。`run` 内で `showUsage()` だけを出して 0 で終了した場合は未出力違反とする。
- 出力違反は `HackshOutputError`（`HackshErrorKind` の `"output"`）で表し、終了コード 1、usage は表示しない。pretty では issues を表示する。

---

## 3. 事前検査 API

```ts
const report = checkPipe([list, publish]);
console.log(renderPipeCheck(report));

checkPipe([{ external: "curl" }, publish]); // indeterminate（reason: external）
```

- 中心は IR 同士を比べる同期の純粋関数である。`checkPipe` はコマンド参照を受け取る薄いラッパーで、部分木のコマンドも渡せる。ルーティングや argv の解決は行わない。
- 外部コマンドの段は `{ external: string }` で表す。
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

---

## 4. IR

- 扱う型: string / number / boolean / null / literal / enum / object（`additional: "strip" | "strict" | "loose"`）と optional / default / nullable / readonly。
- それ以外のパスと `coerce` は `{ kind: "opaque" }` にする。opaque はパス単位で保持する。
- optional かどうかは `_zod.optin` ではなく `def.type` で判定する。
- 既存の内省（`src/schema.ts`）は最上位で止まるので、再帰する walker を新しく書く。循環するスキーマと default の動的値は実行せず、停止規則を設ける。
- `zod` / `zod/v4` / `zod/mini` で `def` の構造が同じことは、実測した版での事実である。peer 依存の全版での保証とは区別する。

### ツリー定義との関係（0008）

- `CommandTreeNode` に pipe の要約（形式と IR）を載せる。未宣言のときはキーごと省略する。

---

## 5. 公開ユニオンの追加と移行

- `OutputPrintEvent["kind"]` に `"json-line"` を追加し、pretty で明示的に分岐する。`OutputPrintEvent["kind"]` を網羅分岐している利用者独自の Printer は対応が必要になる。
- `HackshErrorKind` に `"output"` を追加する。
- `Output.jsonLine` は公開 interface に追加しない。利用者が実装した `Output` を壊すため、契約値の内部送信経路だけで送る。

---

## 6. 文書化する限界

- JSON Lines では、途中で検証に失敗しても先行行の副作用は取り消されない。全件を受理してから副作用を始めたい場合は、コマンド側で蓄積する。
- 事前検査の `compatible` は契約同士の互換性であり、外部データやコマンド本体の安全性を証明しない。
- 保証範囲は hacksh が管理する `output` イベントだけである。`process.stdout` への直接書き込みは対象外である。

---

## 7. 範囲外

- `--format` などの引数で出力契約が変わるコマンド。初版では未宣言（`indeterminate`）として扱う。
- text などのフレーミング、`stdin` を読まない・何も出力しないことの明示宣言。
- シェルのパイプライン文字列の解析、検証用サブコマンドや予約フラグ、OS パイプへの自動フック。
- `ctx` の型で宣言を強制する方式。
- 別バイナリ間での定義の受け渡しと契約の版管理（0008 で `--describe` を見送っている）。
- 引数スキーマと I/O 契約の JSON Schema 公開。
- Printer のバックプレッシャー、下流の早期終了時の EPIPE / SIGPIPE、usage が stdout に出る問題。
- `hacksh/testing` で上流の出力を下流の stdin につなぐヘルパー。
