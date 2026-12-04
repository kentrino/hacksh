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

`CommandContext.parentArgs` は祖先の名前付きオプションを外側から順に一つへまとめたオブジェクトである。ルートの値は `{}` である。位置引数は入れない。

`CommandDef` の 4 番目の型引数 `Parent` が、そのコマンドの `parentArgs` の形である。`defineCommandWith<Data, ParentArgs>()` の 2 番目の型引数で、祖先に要求する形を指定する。親の `defineCommand` は、子が要求する `Parent` へ親自身の `Parent` と親の名前付きオプションを渡せることを検査する。どの祖先もそのオプションを定義していなければ、その親の `defineCommand` が型エラーになる。

サブコマンド名より後ろに書いた祖先のオプションも、その祖先の引数として読む。`--` より後ろは passthrough のままである。まだ選んでいない子のオプションは、今のコマンドの未知の引数である。

同じロングオプション、kebab-case の名前、エイリアス、または `--no-` 形が祖先と子孫で重なると `TypeError` になる。`defineCommand` は配下のコマンド全体を検査する。`defineCommand` を通らないオブジェクトは、`runCommand` が解決した経路で同じ検査をする。

祖先オプションの環境変数は、そのオプションを定義したコマンドの接頭辞を使う。CLI 引数、環境変数、既定値の順は、オプションがサブコマンドの前でも後ろでも同じである。検証エラーはそのオプションを持つコマンドの経路を示す。

`summarizeUsage` は `globalOptions` を返す。ルーティングで到達したコマンドのヘルプは `OPTIONS` の後に `GLOBAL OPTIONS` を出す。`describeCommandTree` のノードは同じ配列を持たない。祖先ノードの `options` が同じ情報である。

# Related Files

- `src/run.ts` — `resolveCommand` と `executeCommand` での親コマンド引数パース
- `src/command.ts` — `CommandDef` と `CommandContext`
- `src/parser.ts` — トークナイズとオプション割り当て
- `src/usage.ts` — ヘルプ生成
- `docs/issues/closed/0030-argument-environment/issue.md`
