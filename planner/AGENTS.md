# AGENTS.md

このリポジトリで作業するコーディングエージェント向けの手引きです。

## プロジェクト概要

「思考を現実化する手帳」は、人生理念から日々の行動までを記入するプランナー Web アプリです。全体の流れは **理念 → ビジョン → 目標 → 計画 → 実践 → 振り返り**。入力はブラウザに自動保存され、Google スプレッドシートと双方向で同期します。

## ファイル構成

| パス | 役割 |
|---|---|
| `index.html` | アプリ本体。HTML/CSS/JS すべてを含む単一ファイル(約 50KB) |
| `api/save.js` | Vercel Serverless Function。POST されたデータを GAS に中継 |
| `api/load.js` | Vercel Serverless Function。GAS から保存済み JSON を取得 |
| `api/_lib.js` | CORS・トークン認証・`GAS_URL` 取得の共通処理 |
| `gas/Code.gs` | スプレッドシート側の Google Apps Script(`doPost` / `doGet`) |
| `README.md` | 利用者向けのセットアップ手順 |

ビルド工程・npm 依存・テストランナーはありません。`index.html` をブラウザで開けばそのまま動きます。

## アーキテクチャ

```
ブラウザ (index.html)
  ├─ localStorage: 自動保存(キー "achievementPlanner_v1")
  └─ fetch → Vercel (api/save.js, api/load.js)
               └─ fetch → GAS ウェブアプリ (gas/Code.gs)
                            └─ Google スプレッドシート
                                 ├─ 閲覧用 10 シート(人が読む用)
                                 └─ 隠しシート "_data"(state の JSON 全体)
```

- Vercel 側は **GAS への中継のみ**。Google サービスアカウントや `googleapis` は使いません(意図的な設計)。
- 環境変数: `GAS_URL`(必須)、`ACCESS_TOKEN`(任意。設定時はヘッダー `X-App-Token` が一致するリクエストのみ許可)。
- フロントの `apiBase()` は、`settings.apiUrl` が空で http(s) 配信中なら同一オリジン、`file://` なら URL 設定が必要、という判定を行います。

## 状態管理(重要)

グローバル変数 `state` が唯一の真実です。`defaults()` が全キーの初期値を定義しています。

```
state = {
  ui:          { tab, month "YYYY-MM", week "YYYY-MM-DD"(月曜), day "YYYY-MM-DD" },
  history:     { rows: [{age, year, kind:"過去"|"未来", event}] },
  wish100:     { items: [{text, done}] × 100 },
  goals:       { rinen, vision, fields: [{name, ideal, current, gap, goal, deadline}] × 7 },
  primetime:   { want, deadline, current, gap, tasks: [{text, quadrant:"1".."4", startBy}] },
  longterm:    { startYear, goals[6], top, profile: [{label, values[10]}], themes: [{name, image, keys, years[10]}] },
  annual:      { year, goals[6], top, events, themes: [{name, image, keys, months[12]}] },
  monthly:     { "YYYY-MM": { goal, top, image, keys, notes, habits: [{name, days:{1:true,…}}] } },
  weekly:      { "YYYY-MM-DD": { goal, top, fixed, reserve, days: [{am, pm, eve, memo}] × 7 } },
  daily:       { "YYYY-MM-DD": { top, result, todos: [{text, pri:"A"|"B"|"C", order, est, done}], timeline: {"HH:00": text} } },
  affirmation: { q1, q2, q3, text },
  settings:    { apiUrl, apiToken },
  meta:        { updatedAt }   // ISO 文字列。ローカルとクラウドの新旧判定に使う
}
```

- `monthly` / `weekly` / `daily` は日付キーごとに遅延生成します(`ensureMonthly` / `ensureWeekly` / `ensureDaily`)。
- `meta.updatedAt` は `scheduleSave()` と送信時に更新されます。起動時の自動読み込みはこの値の比較で判断するため、壊さないでください。

## 実装の約束ごと

1. **データバインドは `data-path` 属性で行う。** 入力要素に `data-path="goals.fields.0.ideal"` を持たせると、`content` の `input` イベントが `set(path, value)` で `state` に反映します。個別のイベントリスナーは追加しないでください。数値は `data-type="num"`、チェックボックスは `data-type="bool"` を付けます。
2. **UI は毎回 `render()` で作り直す。** 各タブは HTML 文字列を返す `renderXxx()` 関数です。差分更新や仮想 DOM はありません。
3. **ユーザー入力を HTML に埋めるときは必ず `esc()` を通す。** 値の挿入には `ta()`(textarea)、`inp()`(input)、`chk()`(checkbox)のヘルパーを使ってください。
4. **自由記述欄は `ta(path, 1)` を使う。** 1 行の `<input type="text">` だと長文が隠れるため、自由記述は textarea にして `autoGrow()` で内容に合わせて伸ばす方針です(PC・スマホ共通)。
5. **テーブルのセルには `data-label` を付ける。** スマホ幅(≤700px)では CSS でテーブルをカード積み上げ表示に切り替え、`td::before` が `data-label` を項目名として表示します。ヘッダー行には `class="hdr"`、削除ボタンのセルには `class="actcell"` が必要です。`.tblwrap` には `rtable` クラスを付けます。
6. **スプレッドシート出力は `aoaXxx()` 関数が担当する。** 二次元配列を返し、`allSheets()` が 10 シート分をまとめます。state にフィールドを追加したら、対応する `aoa` 関数も更新してください。
7. **入力欄の文字サイズは 16px 未満にしない。** iOS で入力時に自動ズームされるのを防ぐためです。
8. **外部ライブラリを増やさない。** 現状の依存は Excel 書き出し用の SheetJS(CDN)のみです。

## 動作確認の方法

自動テストは同梱していません。変更後は最低限この手順を実行してください。

1. `index.html` をブラウザで開き、11 タブすべてが表示されエラーが出ないこと(DevTools の Console を確認)
2. 何か入力してリロードし、内容が残ること(localStorage の自動保存)
3. 「Excelに書き出す」で 10 シートの .xlsx が生成されること
4. 幅 390px 程度(スマホ表示)で、表が横スクロールせずカード形式で項目名付きに切り替わること
5. 連携を変更した場合は、Vercel 環境変数を設定した環境で「スプレッドシートへ送信」→「スプレッドシートから読込」が往復すること

Node で簡易検証する場合は jsdom が使えます(`<script src>` の CDN 行を取り除いてから読み込むと、ネットワークなしで `render()` まで実行できます)。

## 既知の課題・注意点

- **Vercel で 404 になる場合**: GitHub リポジトリ直下に `index.html` が無いことが原因であることが多いです。zip をフォルダごとプッシュした場合は、Vercel の Settings → Build and Deployment → Root Directory にそのフォルダ名を設定して再デプロイしてください。
- `gas/Code.gs` を更新したら、Apps Script 側で「デプロイを管理」→「新しいバージョン」の再デプロイが必要です(URL は不変)。
- `_data` シートは 1 セル 40,000 文字ずつ分割して保存しています。この分割ロジックは `gas/Code.gs` と読み出し側の両方に関係します。
- スプレッドシートの `_data` シートを削除すると復元できなくなります。
- `ACCESS_TOKEN` 未設定だと、URL を知っている誰でも読み書きできます。

## コミットとドキュメント

- コミットメッセージは日本語、1 行目に要約、本文に箇条書きで変更点を書く慣習です。
- 利用者向けの手順を変えたときは `README.md` も合わせて更新してください。
