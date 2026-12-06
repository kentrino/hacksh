# Designs

## 1. 方針の要点

1. **`UsageSummary`（1 コマンドのヘルプ表示用）と `CommandTreeNode`（ツリー定義用）を分離する**。共有するのは単一ノードの読み取り関数と、引数・オプションの要素型。
2. **CLI 入力形式は独自フィールドで契約し、JSON Schema は初版に含めない**。表現しきれない Zod の制約はホワイトリスト判定による `opaque: boolean` で示す。
3. **コマンド降下と非 throw のルーティング解決コアを切り出し**、実行時ルーティング・ツリー走査・0031（補完）・0009（エラー対象）の共通基盤にする。

---

## 2. データ構造とライブラリ API

### 単一ノードとツリー定義

採用した公開 API は `describeCommandTree(root): CommandTreeNode` である。`{ root }` ラッパーと `schemaVersion` と CLI の `--describe` は初版に含めない。`opaque` は省略可能な `true` ではなく常に `boolean` である。

```ts
export type InputValueType = "string" | "number" | "boolean";

export interface UsageArgumentSummary {
  name: string;
  required: boolean;
  variadic: boolean;
  valueType?: InputValueType;
  opaque: boolean;
  description?: string;
  choices?: readonly string[];
  defaultValue?: unknown;
}

export interface UsageOptionSummary {
  name: string;
  flags: readonly string[];
  takesValue: boolean;
  negatable: boolean;
  valueName?: string;
  valueType?: InputValueType;
  opaque: boolean;
  required: boolean;
  description?: string;
  choices?: readonly string[];
  defaultValue?: unknown;
  env?: string;
}

export interface CommandTreeNode {
  name: string;
  commandPath: readonly string[]; // 渡したコマンドは []。子は subCommands のキー
  version?: string;
  description?: string;
  hidden: boolean;
  runnable: boolean;
  allowUnknownArgs: boolean; // 親からの継承を解決済み
  opaque: boolean; // args オブジェクト自体に check / refine / superRefine / transform がある
  arguments: readonly UsageArgumentSummary[];
  options: readonly UsageOptionSummary[];
  commands: readonly CommandTreeNode[];
}
```

- **`UsageSummary` を直接再帰化しない理由**: `UsageSummary` には `heading`・`synopsis` といった表示用フィールドがあり、`commands` は hidden を除外した `{ name, description }` のみを載せている。ここに再帰構造と hidden を混ぜると既存の `usage` イベントの意味が変わる。
- **二重解析の防止**: 単一ノードを読み取る `describeCommand` を中核に置き、`summarizeUsage(command)` はその射影として `heading`・`synopsis`・可視子コマンド要約を組み立てる。
- **環境変数名の一意性**: `describeCommandTree` は検査専用であり、名前の衝突では投げない。`runCommand` が解決した経路に対して従来どおり検査する。子の環境変数名は実行時と同じ降下で決まる。

### 降下と解決コアの共通化

現在の `resolveCommand`（`src/run.ts`）は、子コマンドへ降りる際に次の 3 つを行っている。

1. `child.name ?? key` の補完
2. `child.allowUnknownArgs ?? parent.allowUnknownArgs` の継承
3. `registerCommandPath` による環境変数パスの登録

ツリー走査がこの処理を通らないと、`optionEnvNames` が導出する環境変数名や `allowUnknownArgs` が実行時と食い違う。そのため、以下を内部コアとして切り出す。

- **`descendCommand(parent, key, child)`**: 上記 3 つを適用した子コマンド表現を返す。ルーティングとツリー走査の双方がこれを使う。
- **非 throw のルーティング解決コア**: 入力途中の `argv` を受け取り、`{ command, path, parents, rest, unknownToken?, candidates }` を返す。
  - `resolveCommand` はこのコアの薄いラッパーとして、`unknownToken` があれば `HackshUsageError` を投げ、環境変数名の一意性検査を行う。
  - 0031（補完）は例外を投げないコアと `describeCommand` を使うことで、TAB 補完ごとにツリー全体を作らず対象ノードだけを解決できる。
  - 0009（構造化エラー）はコアが返す `path` と `candidates` をそのまま `HackshUsageError` に載せられる。

---

## 3. 入力形式と `opaque` の契約

### JSON Schema を初版に含めない理由

- フラグ名・alias・`--no-` 反転・位置引数の順序・variadic・環境変数名・`allowUnknownArgs` は JSON Schema の語彙に収まらない。既存の `UsageOptionSummary` / `UsageArgumentSummary` のフィールド群がすでに CLI 文法を表している。
- パーサーが Zod に渡す入力は常に文字列か真偽値であり、`z.coerce.number()` や `z.string().transform(...)` では「CLI で渡す形」と Zod の入力型・出力型がずれる。
- `ArgumentMeta` が `JSONSchemaMeta` を拡張しているため、仮に `toJSONSchema` を将来 opt-in で載せる場合は `alias`・`env`・`valueName` の除去と未対応型のフォールバック設計が必要になる。

### `valueType` と `opaque`

- **`valueType`**: ラッパー（`optional` / `default` / `prefault` / `nullable` / `readonly` / `pipe` の入力側）を外した基底型から取るベストエフォートの入力ヒント（`"string" | "number" | "boolean"`）。`z.enum` の文字列リテラル群は `"string"`、`z.coerce.number()` は `"number"` のように扱う。
- **`opaque: boolean`**: 「ここに書かれていない検証・変換が実行時にかかる」ことを示す。`choices` や `required` は必要条件であって十分条件ではないことを機械に伝える。
- **ホワイトリスト判定**: 既知のラッパーと `string` / `boolean` / `enum` だけで構成され、追加の `checks` がない場合のみ非 `opaque` とし、それ以外（`refine`、`superRefine`、`transform`、`min`/`max`/`regex`、カスタム型、`args` オブジェクト自体の `checks` など）はすべて `opaque: true` とする。個別の制約をブラックリスト検出するより Zod の更新に強い。

---

## 4. 境界ケースの扱い

| 項目                       | 方針                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--`（passthrough）        | 全コマンドで常に受理される CLI 共通文法として文書化する。ノードごとに定数 `true` は持たせない。                                                               |
| hidden コマンド            | `UsageSummary.commands`（ヘルプ）では引き続き除外する。`CommandTreeNode.commands` には `hidden: true` 付きで含める（ツール側でフィルタ可能にする）。          |
| rest 位置引数の `required` | 現状 `false` 固定（`src/usage.ts`）。`.min(1)` などの配列長制約は `opaque: true` で示す。                                                                     |
| 配列オプション（0007）     | 0007 の表現が確定するまで `multiple` 等のフィールドは先行追加しない。                                                                                         |
| lazy 定義（0004）          | ツリー一括取得では lazy ローダーを実行せず、`lazy: true` と静的メタデータのみ返す方針とする。補完や対象コマンド指定時のみ、入力済みパス上のノードを解決する。 |

---

## 5. CLI からの取得入口（比較）

| 案                                                       | 概要                                                                                                            | 利点                                                                             | 欠点                                                       |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| A. ライブラリ API 先行                                   | `describeCommandTree(root)` を公開し、CLI 側は既存の `HACKSH_OUTPUT=json <cmd> --help`（単一ノード）を維持      | 予約フラグを増やさず、利用者の引数空間を汚さない                                 | AI が CLI 実行だけでツリー全体を一括取得できない           |
| B. 予約フラグ（例: `--describe`）+ `definition` イベント | `--version` と同じ位置（parse・run より前）で処理し、解決済みコマンド以下の部分木を `definition` イベントで返す | 予約サブコマンドより衝突が少なく、AI が 1 回の呼び出しで部分木・全体を取得できる | 予約フラグ名が増える（利用者の `--describe` と衝突しうる） |

初版はライブラリ API（`describeCommandTree`）のみとする。`--describe` は付けない。

---

## 6. 実装時の確認事項

- Zod v4 の `def.checks`（配列の空判定・`pipe` / `transform` / `coerce` の `def` 構造）を `zod` と `zod/mini` の両方で実測し、`valueType` と `opaque` の判定をテストで固定する。
- `summarizeUsage` 既存の `UsageSummary` テストおよびスナップショットに対し、`valueType` / `opaque` 追加の影響範囲を確認する。
