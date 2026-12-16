# ログツリーと時系列表示の設計

[0083 の外部設計](issue.md) に対し、ログの書式と端末の制御を次のように分ける。

| 表示 | ログの組み立て | 描画先 |
| --- | --- | --- |
| 非対話の plain | 共通の plain 整形処理 | stderr に逐次追記 |
| 対話画面の時系列表示（Timeline） | 共通の plain 整形処理 | Ink の Logs 欄 |
| 対話画面のツリー | 親 ID と各 step の状態から枝を構成 | Ink の Logs 欄 |

## 同じイベントから二つの見方を作る

行の一致を保証する対象は group、step（既存の単発 step を含む）、通常ログ（warn・error を含む）とする。wait、exec、exec-output、例外を報告する error イベントなどは各出力先の既存の表示規則に従い、比較から除く。

group の作成と step の開始で ID、親 ID、名前を登録する。通常ログは所属先 ID、終了イベントは対応する step の ID、成否、所要時間を持つ。並行処理では受信時に最後に開いた枝を使わず、発行元が付けた ID をたどる。

同じ group の同名 step が開始と逆順に完了する例。イベント名とフィールド名は説明用で、通常ログの category や level などは省略している。

```ts
[
  { type: "group", id: "api", name: "API" },
  { type: "step-start", id: "a", parentId: "api", name: "Build" },
  { type: "step-start", id: "b", parentId: "api", name: "Build" },
  { type: "log", scopeId: "a", message: "Compiling A" },
  { type: "step-end", id: "b", success: true, durationMs: 300 },
  { type: "step-end", id: "a", success: true, durationMs: 600 },
  { type: "log", scopeId: "api", message: "Ready" },
];
```

ツリーは `Compiling A` を `a` の下に置く。Timeline と非対話の plain は受信順に整形するので、`Compiling A` は `b` の終了行より前に出る。`Ready` は完了済みの step と同じく `api` の直下に置く。

plain の整形処理はイベント、解決済みのパス、色や記号の設定を受け取り、表示順に行を返す。端末への書き込みや幅の判定は呼び出し側に任せる。

| イベント | パスの起点 | 整形例 |
| --- | --- | --- |
| group 作成 | — | 行を出さない |
| step 開始 | step の親 | `[API] → Build` |
| 通常ログ | ログの所属先 | `[API › Build] Compiling` |
| step 終了 | step の親 | `[API] ✔ Build (1.5s)` |

パスが空なら接頭辞を省き、通常ログと単発 step は既存の plain 書式を使う。パスがある場合は各行の左罫線をパスに置き換え、warn・error や単発 step の記号はパスの後に残す。複数行のメッセージでは続きの行にもパスを付ける。同名の並列 step は内部では ID で区別し、表示名の区別は [issue の未決事項](issue.md#設計候補と未決事項) とする。

非対話では各行に改行を付けてすぐに書く。対話ではツリー表示中も受信順を保持し、同じ整形処理で時系列の行を作る。ツリーを深さ優先で読み出すと、並列実行で交互に届いたログの順序が失われる。成功時の折りたたみも時系列の行には影響させない。

## ログレベルと履歴

- ログレベル未指定時は非対話も対話も info 以上を表示する。対話側は trace まで受信し、非表示の debug・trace も元の位置に保持する。ツリーと Timeline のどちらでも `v` を押すと Logs 欄にフォーカスを移し、過去と今後の詳細ログをまとめて表示・非表示にする。
- レベルを明示した場合は両出力先でそのレベル以上を表示する。`v` で閾値を変更しない。表示対象外の行があってもパスの解決に必要な親情報は保持する。
- 対話側では Printer が実行終了まで受信順の履歴を保持する。表示用に行数を絞った RunStore や非表示行を除いた失敗時の出力から Timeline を復元しない。履歴の上限は長時間実行時の検証で決める。

## 表示の切り替え

- 対話画面はツリーで開始する。RunView の Activity が入力を受けている間だけ `p` で Logs 欄の表示を切り替える。プロンプト入力中は文字を奪わない。非対話の plain は stdin を読まない。
- Timeline は既定で末尾を追い、Logs 欄の ↑・↓・PageUp・PageDown でスクロールし、End で末尾に戻る。スクロール位置は表示ごとに保持する。長い行は一覧性を優先して、ANSI 制御列を幅に含めず全角文字の表示幅を考慮して末尾を省略する。元の行は変更せず、リサイズ時に表示範囲を計算し直す。切り替え時に履歴を端末へ再出力しない。失敗・中断時は従来どおり画面終了後に診断を stderr に書く。対象ログには共通の plain 整形処理を使い、画面上の省略や `v` の操作を反映しない。
- 表示モード、詳細ログの表示設定、ツリーの展開状態は Ink の外で保持し、プロンプトなどによる描画の中断後も復元する。Timeline 中も step の完了を反映し、失敗した枝はツリーに戻った時点で祖先まで開いているようにする。
- `output()` は step 内から呼んでも Outputs 欄に表示する。対話中は従来どおり終了時に stdout に一度だけ書く。切り替えで Printer を交換したり、過去のイベントを送信し直したりしない。

Ink 側の構成例。`p` で更新する `logView` は実行中の Printer が保持し、`RunView` の再描画に渡す。Outputs 欄には同じ出力データを渡し続ける。

```tsx
<Box flexDirection="column">
  {logView === "tree" ? (
    <LogTree tree={logTree} />
  ) : (
    <LogTimeline lines={timelineLines} />
  )}
  <Outputs items={outputs} />
</Box>
```

## 検証

1. issue の並列実行例を同じログレベル、色、記号で両方の出力先に渡す。一致を保証するイベントだけを対象に、非対話の stderr と Timeline の描画前の行を改行単位で比較する。失敗時の終了行も確認する。
2. 狭い画面で Timeline に切り替え、幅を広げると省略部分が再表示されること、非対話の行は省略されないことを確認する。
3. step 開始後に Timeline へ移り、結果を出してから step を失敗させる。ツリーに戻って失敗箇所が見えること、往復しても Outputs 欄は変わらず、stdout には終了時に一度だけ結果が出ることを確認する。
4. info の間に debug・trace を挟む。既定の Timeline を非対話の info と、`v` で展開した Timeline を非対話の trace と比較する。`p` とプロンプトを挟んでも詳細表示が維持され、再度 `v` で隠せることを確認する。明示的に debug を指定した場合は `v` にかかわらず debug が見え、trace が見えないことを確認する。
