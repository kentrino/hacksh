---
title: "@hacksh/errors に例外を集約し、単一の HackshError と判別可能な union に統一する"
theme: natural-api
---

# Problem

現在は `packages/hacksh/src/errors.ts` の例外クラス、`packages/printer/src/printer.ts` の要約型、parser と runtime の失敗理由を照合しないと、hacksh がどんな失敗を報告するか分からない。実際、`HackshPipeError` に対応する要約の分岐がなく、ログ上は一般の `error` として扱われる。

# 決定

[設計](./design.md) の B 案を採用する。例外クラスは `HackshError` 一つにし、失敗の種類と固有のデータを `HackshErrorDetail` に列挙する。利用者は `error.detail.kind` で分岐する。既存の派生クラスを廃止する破壊的変更として扱う。

0068 で整備したパッケージ境界を拡張する。logging・pipe の独立パッケージ化はこの変更に含めない。

# 完了条件

- [x] 非公開の `@hacksh/errors` が他の内部パッケージに依存せず、例外、詳細型、要約変換を提供する。型だけの逆参照も CI で拒否する。
- [x] `hacksh` から単一クラスと詳細型を公開する。旧派生クラス、専用の Options 型、旧クラスを使う判定を廃止する。
- [x] 詳細の種類を一か所で確認できる。種類の追加時に要約変換と終了コード判定の分岐漏れを型検査で検出する。
- [x] pipe の要約に `kind`・`reason` と存在する場合のみ安全な `issues` が残る。外部 Printer の網羅分岐に `pipe` を加える移行例を示す。
- [x] 子プロセスの出力や設定ファイルの内容がログに混入しない。
- [x] 終了コード、usage 表示、キャンセル、切断、予期しない例外の伝播を維持する。
- [x] README、JSDoc、examples、テスト、配布物の検証を新 API に移行し、旧 API からの書き換え例を公開する。
