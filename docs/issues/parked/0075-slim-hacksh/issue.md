---
title: logging と pipe を独立させ、hacksh 本体を公開 API と実行の組み立てに絞る
theme: oss-readiness
parked: low-priority
---

# Problem

[0068](../../closed/0068-internal-package-boundaries/issue.md) で内部パッケージを分けても、ログの出力形式、pipe の書き込み制御、argv の経路解決、help の整形が `packages/hacksh/src/` に残る。たとえば pipe の書き込みをテストするだけでも、実行側の型が `BaseCommandContext` とコマンド定義を参照する。同じパッケージ内では、これらの処理から実行ライフサイクルへの逆参照を境界検査で防げない。

# Goal

[設計](./design.md) に従い、ログと pipe をそれぞれ単独で検証できるようにする。経路解決と help の生成・描画は既存の parser と printer に分担させる。本体は公開型、利用者のハンドラと各機能の接続、実行単位の方針と後始末を受け持つ。

# 完了条件

- [ ] 非公開の `@hacksh/logging` と `@hacksh/pipe` を追加する。型参照も含め、両者から本体・parser・互いへの依存を CI で禁止する。
- [ ] logger の生成、レベルによる絞り込み、ファイル出力を、コマンドやプロセス環境を用意せずにテストできる。
- [ ] pipe の検証、直列化、書き込み、切断処理を、公開コマンドを定義せずにテストできる。
- [ ] 実行と explain が parser の同じ経路解決を使う。help の宣言情報は parser、文字列への整形は printer が所有し、両者は互いを import しない。
- [ ] 既存の公開エントリ、型推論、ログ形式、help の内容、pipe の出力順と終了処理を維持する。配布物の利用側で非公開パッケージのインストールを要求しない。

例外 API の変更は [0069](../../closed/0069-unified-error-model/issue.md)、本体内の実行処理の分割は [0070](../../closed/0070-invocation-lifecycle/issue.md)、オプション解釈の共通化は [0071](../../closed/0071-option-model/issue.md) が扱う。各変更を重複して実装しない。
