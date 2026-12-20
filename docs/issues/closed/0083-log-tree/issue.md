---
title: 永続する group と処理単位の step でログをツリー表示する
theme: terminal-output
---

# Problem

複数の処理が並行すると、単発の `step` と後続のログの対応を追いにくい。同じサービスで繰り返す処理をまとめ、実行中の進捗と完了後の詳細を確認できるようにする。CI でも出力順を保ったまま処理を識別したい。

# 外部設計

```ts
import { defineCommand } from "hacksh";

export const build = defineCommand({
  name: "build",
  async run({ logger: log, output }) {
    const api = log.group("API");
    const web = log.group("Web");

    await Promise.all([
      api.step("Build", async () => {
        api.info("Compiling");
        await compileApi();
        output.json({ service: "api", status: "built" });
      }),
      web.step("Build", async () => {
        web.info("Bundling");
        await bundleWeb();
      }),
    ]);

    api.info("Ready");
  },
});
```

- `group(name)` は親 logger の利用期間中、何度でも追記できる子 logger を返す。子の処理がすべて終わっても残る。自身の成否や所要時間は持たない。
- `step(name, fn)` は呼び出しごとに新しい枝を開き、fn の完了で閉じる。await した子処理を含め、成功時は結果を返し、失敗時は同じ例外を再送出する。既存の `step(message, properties?)` は単発のまま維持する。
- group と step はネストできる。コールバック内で同じ logger に出したログはその実行中の step に属する。並列の兄弟や別の group に混入せず、終了後の Ready は API 直下に出る。
- `output.json()` は step 内から呼んでもコマンド結果として扱う。対話画面では Logs 欄と並ぶ Outputs 欄に表示し、実行終了時に stdout に書く。非対話では呼び出しごとに stdout に書く。

## Interactive

`p` でログ欄をツリーと時系列表示に交互に切り替える。時系列表示ではログを [Plain](#plain) と同じ書式で表示し、端末の幅と高さに合わせて表示範囲を絞る。両表示で `v` による詳細ログの表示設定を共有する。[表示と入力の設計](design.md) を参照。切り替えても Outputs 欄と stdout への書き出し時点は変えない。

実行中の step にスピナーと経過時間を表示する。完了時に成否と所要時間を表示し、成功した枝は折りたたみ、失敗した枝は祖先も含めて開く。利用者は完了後も詳細を再展開できる。

```text
▼ API
  ├─ ▶ ✔ Build (1.5s)
  └─ Ready
▼ Web
  └─ ▼ ✔ Build (1.1s)
     └─ Bundling
```

## Plain

開始・通常ログ・終了を発生順に stderr へ一行ずつ追記する。全処理の完了を待たず、カーソル移動や行の上書きは行わない。色の設定と表示モードは独立させる。

```text
[API] → Build
[API › Build] Compiling
[Web] → Build
[Web › Build] Bundling
[Web] ✔ Build (1.1s)
[API] ✔ Build (1.5s)
[API] Ready
```

失敗時の終了行は `[API] ✘ Build (1.5s)` とする。

上のコマンドが stdout に書く結果は次の JSON。

```json
{
  "service": "api",
  "status": "built"
}
```

# 設計候補と未決事項

- 既存の category と独立した ID・親 ID で枝を識別し、開始・終了イベントとログから Ink、plain、JSONL で同じ階層を復元する。レベルによる絞り込みでも親子関係を壊さない。
- 実行ごとの帰属には AsyncLocalStorage を検討する。コールバック引数でも子 logger を渡すか、終了後に遅れて届くログをどこに置くかを決める。
- 同じ親で同名の group を再利用するか、同名の並列 step を plain でどう区別するかを決める。
- 長時間残る group で端末の高さを超えたとき、再展開できる履歴と再描画範囲をどう分けるか検証する。成功時に警告を見落とさない表示も検討する。
- 将来の logger 単体公開を見据え、ログの型と出力先の契約を logging 側に置く案を検討する。Ink の同梱は許容する。npm 公開自体は対象外。

# 受け入れ条件

- [x] 上例で完了順を入れ替えても帰属が正しく、すべての step が閉じた後も group に追記できる。
- [x] 同一 group 内の同名並列 step、入れ子、例外、戻り値、既存の単発 step をテストする。
- [x] Ink で成功時の折りたたみ、再展開、失敗時の展開を確認する。狭い端末でも失敗箇所をたどれる。
- [x] plain で実行中からパス付きのログを読め、終了行は各 step に一度だけ出る。再描画用の制御文字を含まない。
- [x] group・step・通常ログについて、表示対象のイベント列と色・記号の設定が同じなら、時系列表示と非対話の plain の各行が切り詰め前に一致する。
- [x] 既定では debug・trace を隠し、両表示で `v` を押すと受信済みの詳細ログも元の位置に表示できる。明示したログレベルは維持する。
- [x] 実行中に `p` で往復してもログや結果が重複しない。step 内の `output.json()` は対話では終了時に、非対話では実行中に stdout へ一度だけ出る。
