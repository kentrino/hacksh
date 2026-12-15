---
title: 内部パッケージの責務を分け、依存方向を CI で検査する
theme: oss-readiness
---

# Problem

分割前はコマンドの宣言、入力の解析、表示、実行が同じ `src/` にあり、機能を追加するときにどこまで参照してよいか判断しづらかった。たとえば `parser.ts` と `usage.ts` は組み込みフラグの型と実装を相互に参照し、`pretty.ts` はコマンドの表示のために子プロセスを起動する `exec.ts` を読み込む。型だけの参照も含めると、ファイルをそのまま移動してもパッケージ間に循環が残る。

# Goal

pnpm workspace に `schema`、`parser`、`theme`、`ui`、`printer`、`runtime` の6つの非公開パッケージを置く。唯一の公開パッケージ `packages/hacksh` が各機能を組み合わせ、既存の npm パッケージとして配布する。責務の配置と移行順は [設計](./design.md) を参照。

# 完了条件

- [x] 内部パッケージ間で許可する直接依存は `parser → schema`、`runtime → printer`、`printer → ui`、`printer → theme`、`ui → theme` のみ。内部パッケージから `hacksh` への逆参照も禁止し、型参照を含めて CI で検査する。
- [x] コマンドの宣言と入力の解決を、実行コンテキストや端末、設定ファイルの読み込みから独立してテストできる。
- [x] pretty と interactive のイベント処理を printer に、画面描画を ui に、共通の色定義を theme に置く。通常出力では Ink と React を読み込まず、dashboard の端末復元と終了時の出力を維持する。
- [x] `hacksh`、`hacksh/printer`、`hacksh/testing` の公開 API、型推論、エラーのクラス同一性、実行時の挙動を維持する。
- [x] ルートの検査とテストが移動先も対象にする。配布物だけを導入した利用側で実行と型検査が通り、内部パッケージの解決を要求しない。

公開エントリの追加、各パッケージの個別リリース、CLI の機能変更は対象外とする。

## 関連する変更

- [0069](../../open/0069-unified-error-model/issue.md) で errors への依存を追加する。派生クラスの廃止はそちらで扱う。
- [0070](../../open/0070-invocation-lifecycle/issue.md) は hacksh 内の実行処理、[0071](../../open/0071-option-model/issue.md) は parser と help が共有するオプション定義を扱う。どちらも公開エントリを増やさない。
