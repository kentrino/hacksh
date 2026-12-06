---
title: 親コマンドのオプションをサブコマンドから参照できない
theme: new-feature
---

# Problem

現在 `src/run.ts` では、親コマンドの引数をパース・検証したあとにその結果を捨てており、サブコマンドの `run` から `--repo` や `--profile` のような親コマンドのオプション値を参照できない。

また、親オプションはサブコマンドより前に書く必要があり、`cli new --repo foo` のようにサブコマンドの後ろに親オプションを書くと未知の引数として拒否される。実用的なサブコマンド構成では、グローバルオプションをサブコマンド側から型付きで参照でき、配置の柔軟性も求められる。

解決後は、親コマンドで定義したオプションをサブコマンドのコンテキストから型安全に参照でき、グローバルオプションの配置ルールと衝突時の扱いが明確になる。

# Rules

- 親子の引数解決は 1 回の呼び出しに閉じ、コマンド定義オブジェクト自体はミューテートしない。
- 環境変数（0030）やヘルプ表示（`src/usage.ts`）と矛盾しない設計にする。

# Resolution

`ctx.rootArgs` はルートコマンドの名前付きオプションである。位置引数は入れない。ルート自身の `run` でも配下のコマンドでも同じ値である。ルートに名前付きオプションがなければ `{}` である。

コマンドが `rootArgs` を省略すると、`ctx.rootArgs` の型は `unknown` である。実行時の値は解析済みオブジェクトのままである。コマンドが `rootArgs: rootSchema` を渡すと、型はそのスキーマの名前付き出力になる。`positionals` は型から除く。

`defineCommandWith` の型引数は `Data` だけである。`defineCommand` は中間コマンドに `rootArgs` を要求しない。戻り値の `CommandDef` は、配下が要求する `Root` を反変の型引数として合成する。`unknown` は合成から外れる。子を指定しないコマンドの `Root` は `unknown` のままである。

`runCommand`、`runMain`、`runTestCommand` は、ルートの名前付き引数が合成された `Root` を満たすことを要求する。満たさない呼び出しは型エラーになる。`rootArgs` を宣言したコマンドをルートとして渡す呼び出しも型エラーになる。

実行時に子孫へ継承される名前付きオプションはルートだけである。`root -> child` でも `root -> mid -> leaf` でも、ルートのフラグは子孫の引数からルートへ戻る。エイリアス、繰り返しフラグ、短いフラグのまとまり、`--` より後ろの passthrough、`-h` の上書きも同じである。中間コマンドのオプションは子孫へ渡らない。`cli mid leaf --mid-flag` は `leaf` の未知のオプションとして拒否される。中間コマンドのオプションは `ctx.rootArgs` に入らず、`leaf` の `ROOT OPTIONS` にも出ない。中間コマンドと子が同じオプション名を使っても衝突しない。

`route.parents` と、経路上の各コマンドの引数検証は残る。環境変数名は `root -> mid -> leaf` の経路のまま、そのオプションを定義したコマンドの接頭辞を使う。`ctx.rootArgs` はルートの解析結果だけを使い、子の `rootArgs` スキーマでは再解析しない。

オプション衝突は `resolveCommand` がルートから木全体を検査する。

- ルートが `rootArgs` を持つと `TypeError` になる。ルートのオプションは `args` に書く。
- ルートの名前付きオプションと子孫の名前付きオプションが、長い名前、kebab-case、短いエイリアス、または `--no-` 形で重なると `TypeError` になる。兄弟どうしは同じ名前を使える。
- 子孫の `rootArgs` にある名前付きキーがルートの `args` に無いとき、`TypeError` はコマンド経路と欠けているキーを示す。

`rootArgs` を渡したコマンドは、`args` と同じ Zod オブジェクト検査を受ける。`positionals` は書けて、キー検査では無視する。

`summarizeUsage` は `rootOptions` を返す。ルーティングで到達したコマンドのヘルプは `OPTIONS` の後に `ROOT OPTIONS` を出す。`describeCommandTree` は例外を投げず、ノードに `rootOptions` を持たない。

# Related Files

- `src/run.ts` — `resolveCommand` と `executeCommand` での親コマンド引数パース
- `src/command.ts` — `CommandDef` と `CommandContext`
- `src/parser.ts` — トークナイズとオプション割り当て
- `src/usage.ts` — ヘルプ生成
- `docs/issues/closed/0030-argument-environment/issue.md`
