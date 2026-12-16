---
title: 実行可能な例から npm の bin 配布とテストまで辿れるようにする
theme: oss-readiness
---

# 課題

`examples/` には公開 API を使う単一ファイルの CLI とサブコマンドの例がある。CI は pack 済みの hacksh を使って型検査とテストを実行する。一方、利用者が作った CLI 自体を pack し、インストール後の bin を検証する例がない。

# 仕様

- 既存の `examples/` に最小の Node.js 用 CLI パッケージを置く。テンプレート生成、citty 移行、Deno 対応は含めない。
- 公開 API と既存のテスト手法を使い、実行可能な JavaScript と shebang、package.json の bin、配布対象ファイル、依存関係を示す。
- README から実行、テスト、pack、ローカルインストールまで辿れるようにし、必要な Node.js バージョンと権限を明記する。

# 完了条件

- [x] CI で既存の例の型検査とスモークテストを維持し、新しい例も検証する。
- [x] pack した CLI をワークスペース外の一時プロジェクトにインストールし、今回ビルドした hacksh を使って bin を起動する。help・正常入力・エラー入力の出力と終了コードを検証する。
- [x] GitHub 認証、個人設定、実際の npm 公開を必要としない。

# 関連ファイル

- `examples/packable-cli/`
- `examples/src/packable-cli.test.ts`
- `examples/README.md`
- `README.md`
- `scripts/test-packed.sh`
- `docs/issues/closed/0029-command-testing/issue.md`
