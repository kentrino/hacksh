---
title: 配列やオブジェクトを名前付きオプションで受け取れない
theme: ai-native
---

# Problem

`defineCommand` は名前付きオプションに配列スキーマを指定しても拒否しないが、どの入力でも検証に失敗する。

```text
--tag a           → --tag: Invalid input: expected array, received string
--tag a --tag b   → --tag: Invalid input: expected array, received string
--tag a,b         → --tag: Invalid input: expected array, received string
```

配列やオブジェクトを渡したい利用者は、`z.string().transform(JSON.parse)` などで文字列から自分で変換するしかなく、その形式はヘルプに現れない。

解決後は、配列やオブジェクトを受け取る名前付きオプションを定義でき、その入力形式がヘルプとエラーから分かる。

# Rules

- カンマ分割や JSON 解釈を、通常の文字列オプションへ暗黙に加えない。

# Open Decisions

- CLI 上の表現（反復指定、区切り文字、JSON、キー付き指定）。
- 解決までの間、名前付きの配列オプションを `defineCommand` で拒否するか。

# Related Files

- `src/command.ts` — `defineCommand` の検査
- `src/parser.ts` — 名前付きオプションの解析
- `src/schema.ts` — `namedOptionForm`
- `src/usage.ts` — ヘルプと `UsageOptionSummary`

# Resolution

名前付きオプションの入力形式は、パイプの入力側まで剥がしたスキーマで決まる。

`z.array` の要素が文字列、数値、文字列の enum、文字列の literal、またはそれらだけの union なら、オプションは繰り返す。`--tag a --tag b` と `--tag=a` は `["a", "b"]` になる。1回だけなら `["a"]` になる。指定がなければキーは欠けたままなので、`.optional()`、`.default()`、必須時の `missing-argument` は今までどおり動く。指定した値は `.default()` を置き換える。要素は文字列のまま要素スキーマへ渡す。`z.array(z.coerce.number())` もこの形である。

`z.object` と `z.record` は JSON オブジェクトを1つ受け取る。値は JSON オブジェクトだけを通す。`null`、配列、その他の JSON 値は通さない。同じオプションを2回以上書くと reason `duplicate-option` で失敗し、メッセージは `--name: cannot be specified more than once` になる。スカラーの重複は今までどおり最後の値が残る。

`z.array(z.object)` と `z.array(z.record)` は JSON オブジェクトを繰り返す。壊れた JSON やオブジェクトでない JSON は Zod の前に reason `invalid-json` で失敗する。配列要素の Zod エラーは `--tag (2nd value)` のように順番を示し、`path` は `["tag", 1, ...]` のままである。

`z.string()` と `z.string().transform(JSON.parse)` は文字列オプションのままである。カンマ分割も JSON 解釈もしない。`z.object().transform()` は入力側がオブジェクトなので JSON として読む。

配列、オブジェクト、record は環境変数から指定できない。

`defineCommand` は次の名前付きオプションを拒否する。`z.array(z.boolean())`、配列の配列、`z.tuple`、`z.map`、`z.set`、そして要素が上記のスカラー、オブジェクト、record のいずれでもない配列である。

ヘルプと `describeCommandTree` の `UsageOptionSummary` は `repeatable` を持つ。JSON の `valueType` は `"json"` で、`valueName` を省略したときの名前は `JSON` である。表示は `--tag=<tag>...` と `(Repeatable)`、`--filter=<JSON>` と `(JSON object)`、`--rule=<JSON>...` と `(Repeatable, JSON object)` である。
