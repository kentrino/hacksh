---
title: オプションの解析、衝突検査、help で宣言の解釈を共有する
theme: natural-api
---

# Problem

`packages/parser/src/parser.ts` の `optionModel`、同 `command.ts` の `optionFlags`、`packages/hacksh/src/usage.ts` の `describeCommand` が同じ宣言から名前や alias を組み立てる。新しい形式を追加すると、受理する綴りと help に出す綴りが別々に変わり得る。

# 内部設計

`@hacksh/parser` に `describeOptions(command)` を置き、名前付きオプションを宣言順に返す。公開 npm エントリには出さない。

```ts
// Before — usage.ts
const info = readArgInfo(schema);
const name = kebabCase(key);
const form = namedOptionForm(schema);

// After — usage.ts の表示用変換
const options = describeOptions(command).map((option) => ({
  name: option.kebabName,
  flags: [...option.aliases.map((a) => "-" + a), "--" + option.kebabName],
  negatable: !option.takesValue,
  repeatable: option.form === "repeatable",
}));
```

- schema が Zod を解釈する。`schema/src/options.ts` の名前変換・alias と真偽値の規則はそれぞれ `option-names.ts` と `boolean-values.ts` に分け、`namedOptionForm` はスキーマ解釈側に残す。
- parser は元の key、正規名、alias、値の要否、form、表示に必要なメタデータを保持する。衝突検査とトークン化は同じ受理名の列を使う。元の key も受理し、help には正規名を出す。組み込みフラグは alias の確定後に解決する。
- help 固有の整形、環境変数名とコマンドパスの組み合わせは利用側で行う。位置引数は名前付き宣言から除く。

## 解析に渡す値

`hacksh/src/parser.ts` のアダプターから `settleCommandArgs` と `resolveArgLayers` まで、同じオブジェクトで出典と解析方針を渡す。

```ts
// Before
resolveArgLayers(command, tokenized, env, envPath, config, allowUnknownArgs, includePositionals);

// After
resolveArgLayers(command, tokenized, {
  sources: { env, envPath, config },
  allowUnknownArgs,
  includePositionals,
});
```

# 完了条件

- [ ] 同一の宣言について camelCase、kebab-case、短縮名、否定形、JSON、繰り返し、衝突の解析結果と help を対にして検証する。
- [ ] `-h`・`-v` の上書きを含む既存の優先順位を維持する。上書きの警告や禁止は互換性判断を伴うため含めない。
- [ ] 実行と explain で argv・env・config・既定値の優先順と出典が一致する。`false` の明示指定と省略を区別し、親の位置引数を子に渡さない。
- [ ] [0068](../../closed/0068-internal-package-boundaries/issue.md) の依存方向と公開型を維持し、`pnpm run ready` を通す。
