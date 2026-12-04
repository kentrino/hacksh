# Designs

## 1. 方針の要点

1. **`HackshUsageError` の第 3 引数を `ErrorOptions` の上位互換へ広げ**、`reason` と `usage` 対象情報をトップレベルの `HackshErrorSummary` へ載せる。
2. **すべての `ValidationIssueSummary` に hacksh 所有の必須 `reason` を付与**し、Zod 由来の `code`・`path`・`details` と明確に分離する。
3. **対象参照（`option` / `positional` / `env`）を 0008・0030 の識別子と一致**させ、呼び出し元がエラーから 0008 の定義を引いて自己修正できるようにする。

---

## 2. `HackshUsageError` と `HackshErrorSummary`

### 型定義とコンストラクタ互換

```ts
export type HackshUsageErrorReason = "unknown-command" | "missing-command" | "invalid-arguments";

export interface HackshUsageErrorOptions extends ErrorOptions {
  reason?: HackshUsageErrorReason | (string & {}); // アプリ独自の値も許容
  commandPath?: readonly string[];
  token?: string; // unknown-command で入力されたトークン
  candidates?: readonly string[]; // 可視の子コマンド名（hidden は除外）
}

export interface UsageErrorDetails {
  commandPath: readonly string[];
  token?: string;
  candidates?: readonly string[];
}

// HackshErrorSummary に追加するフィールド
export interface HackshErrorSummary {
  kind: HackshErrorKind;
  reason?: string;
  name: string;
  message: string;
  usage?: UsageErrorDetails;
  prompt?: PromptErrorDetails;
  stack?: string;
  cause?: unknown;
  issues?: readonly ValidationIssueSummary[];
  properties?: Readonly<Record<string, unknown>>;
  value?: unknown;
}
```

- **コンストラクタ後方互換**: `new HackshUsageError(message, command, { cause })` はそのまま動作する。`commandPath` を渡したときだけ `error.usage` を置く。渡さない既存呼び出しでは `usage` は `undefined` のままとする。`HackshValidationError(command, issues)` の既存シグネチャも維持し、`reason: "invalid-arguments"` を設定する。任意の第 3 引数で `commandPath` などを受け取り、`super` に渡す。
- **`kind` と `reason` の関係**: `kind`（`"usage"` / `"validation"` / `"prompt"` / `"error"` / `"thrown"`）は粗い分類として維持し、`reason` を細分の識別子とする。`kind: "validation"` は常に `reason: "invalid-arguments"` になる。
- **`summarizeErrorWithSeen` の reserved はクラスごと**: `HackshUsageError`（検証エラーを含む）では `reason` と `usage` を `properties` に写さない。`HackshPromptError` では `reason` と `prompt` を写さない。任意の `Error` や `cause` では `reason`、`usage`、`prompt`、`input` を予約しない。

### 対象情報のルール

| `reason`              | `usage.commandPath`                               | `usage.token`                        | `usage.candidates`                 |
| --------------------- | ------------------------------------------------- | ------------------------------------ | ---------------------------------- |
| `"unknown-command"`   | 解決が止まった親コマンドのパス（ルートなら `[]`） | 未知コマンドとして入力されたトークン | その親の可視子コマンド名一覧       |
| `"missing-command"`   | `run` を持たない対象コマンドのパス                | なし                                 | そのコマンドの可視子コマンド名一覧 |
| `"invalid-arguments"` | 検証に失敗したコマンドのパス                      | なし                                 | なし                               |

- `candidates` は `hidden: true` の子コマンドを含めない。詳細な定義が必要な場合は 0008 側で取得する設計とし、エラーにはコマンド名のみを載せる。
- ルーティング解決の `commandPath` と `candidates` は、0008 で切り出す非 throw の解決コアから供給する。

---

## 3. `ValidationIssueSummary` の安定契約と Zod 由来情報の分離

```ts
export type ValidationIssueReason =
  | "missing-value" // --opt に値がない（parser）
  | "unexpected-value" // --no-flag=x（parser）
  | "invalid-boolean" // --flag=maybe、または env の true/false 以外
  | "unexpected-argument" // 未知オプション・余剰位置引数（0027）
  | "missing-argument" // 必須オプション・必須位置引数の未指定
  | "invalid-value"; // それ以外の Zod 検証失敗

export interface HackshIssue {
  arg: string;
  message: string;
  reason?: ValidationIssueReason; // 省略時は "invalid-value"（既存呼び出しと互換）
  option?: string;
  positional?: number;
  env?: string;
  issue?: $ZodIssue;
}

export interface ValidationIssueSummary {
  // --- hacksh が安定性を保証するフィールド ---
  reason: ValidationIssueReason;
  arg: string;
  message: string;
  option?: string; // kebab 名（0008 の UsageOptionSummary.name と一致）
  positional?: number; // 0 始まりの位置引数添字（0008 の UsageArgumentSummary 配列と一致）
  env?: string; // 値が環境変数由来の場合の変数名（0030）

  // --- Zod 由来（reason が schema 系のときのみ存在、Zod バージョンに追随し安定非保証） ---
  code?: string;
  path?: readonly PropertyKey[];
  details?: Readonly<Record<string, unknown>>;
}
```

### 設計判断の理由

- **Zod の `code` に混ぜない**: Zod の `code`（`invalid_type` 等）は Zod のバージョンに追随する。同じフィールドに hacksh のコードを混ぜると安定契約の境界が曖昧になる。`reason` を新設すれば既存の `code`・`path`・`details` を壊さず情報を保持できる。
- **検出元と値の出所を別軸にする**: 環境変数から読み込んだ値が Zod 検証で失敗する場合があるため、`source: "arg" | "env"` のような単一列挙ではなく、`env` フィールドの有無で環境変数由来を表す。
- **`missing-argument` の判定方法**: Zod のエラーメッセージに依存せず、`parser.ts` で組み立てた `input` オブジェクトに該当キーが存在しない（位置引数の場合は `path[1]` の添字が入力数以上）ことで判定する。エージェントの自己修正に最も重要な失敗理由であるため、`invalid-value` から独立させる。

---

## 4. 秘密値保護

- **入力値は構造化フィールドに載せない**: 値そのものを返す例外は `unknown-command` の `token` と `unexpected-argument` のトークンに限る。
- **未知オプションの `=` 以降を除去**: `--token=secret` のような未知の長いオプションが渡された場合、`HackshValidationError` の `arg` と表示テキストからは `=` 以降を落として `--token` のみを載せる。`allowUnknownArgs` の `extraArgs` は元のトークンのままとする。
- **`summarizeIssue` で `input` を除外**: `src/errors.ts` の `summarizeIssue` は `code`・`path`・`message`・`inst` 以外の列挙可能キーを `details` に写している。Zod で `reportInput` が有効な場合に生の入力値が `details.input` へ漏れるため、`input` も明示的に除外する。

---

## 5. 他機能との整合

- **終了コード（0028）**: 現行の `1` を維持し、`reason` と終了コードを結び付けない。usage エラーを終了コード `2` にする変更は、必要であれば別の破壊的変更として切り離す。
- **`HackshPromptError` との整合**: `reason` は `summary.reason` に、`prompt` は `summary.prompt` に出す。どちらも `summary.properties` には残さない。
- **pretty 表示**: `pretty.ts` は `HackshErrorSummary` を受け取るため、JSON と同じ情報源から表示する。`unknown-command` / `missing-command` では引き続き `showUsage` が stderr に出るため、人間・エージェントの双方にとって同じ原因と候補が確認できる。
