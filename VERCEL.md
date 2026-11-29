# Vercelの自動更新とGAS連携

GitHubの `main` へのpushをVercelが検知し、構文チェックと自動テストを通過した版だけをデプロイする構成です。アプリの保存・読込は `/api/gas` 経由でGoogle Apps Scriptに接続します。

## 更新の流れ

1. このフォルダでコードを変更します。
2. `npm run build` で構文・テスト・公開ファイルの生成を確認します。
3. 変更内容を確認してGitHubの `main` にcommit / pushします。
4. Vercelが自動で同じ検証を実行し、成功した場合に本番URLを更新します。
5. アプリを再読み込みして新しい版を開きます。編集中の画面を強制リロードする機能はありません。

ローカルファイルを保存するだけでは公開されません。Codexへ「変更を確認してGitHubに反映して」と依頼するか、Gitでpushしてください。別ブランチは確認用Previewになります。テスト失敗時は公開版を置き換えません。

GAS本体の更新は別工程です。`gas/Code.gs` をGitHubへpushしてもApps Scriptには反映されないため、GAS変更時はウェブアプリの再デプロイが必要です。

## 0. Vercelのプロジェクト設定

既存リポジトリは [darkreignofrain96-png/to-do-list](https://github.com/darkreignofrain96-png/to-do-list) です。アプリがリポジトリ直下にあるため、Root Directoryはルートのままです。別のリポジトリで `todo-list-tool` の下に格納する場合だけRoot Directoryを変更します。

- Framework Preset: `Other`
- Build Command: `npm run build`
- Output Directory: `dist`
- Install Command: 空欄（依存パッケージなし）
- Node.js: `22.x`
- Production Branch: `main`

ビルド設定は `vercel.json` に保存しています。画面用の8ファイル（ゲーム画像2点・単一HTMLの手帳を含む）だけを `dist` に生成します。`api/gas.js` はTo do用、`api/save.js`・`api/load.js` は手帳専用のVercel Functionです。GASのコード、説明資料、テスト、端末の診断メモ、環境変数を静的配信しません。

## 1. GASをデプロイする

1. 既存の保存先スプレッドシートを確認します。データのある運用では新規作成しません。
2. `gas/Code.gs` をApps Scriptに貼り付けます。
3. スクリプトプロパティ `SPREADSHEET_ID` を設定し、サービスの Google Sheets API（Sheets、v4）を有効にして「ウェブアプリ」として再デプロイします。
4. 実行ユーザーは「自分」にします。
5. アクセスできるユーザーと必要な認可を確認します。既存のアクセス制限を弱めないでください。
6. 発行された `https://script.google.com/macros/s/.../exec` を控えます。

## 2. Vercelに環境変数を設定する

VercelのProject SettingsでEnvironment Variablesを開き、次を追加します。

```text
GAS_WEB_APP_URL=https://script.google.com/macros/s/.../exec
GAS_SPREADSHEET_ID=保存先のスプレッドシートID
```

本番の値はProductionだけに設定してください。Previewから本番シートを書き換えないように、Previewは未設定のままにするか、別のテスト用シートとGASを使います。`.env.example` は変数名のひな形です。実際の値をGitHubに入れないでください。

環境変数を追加・変更した後は、Vercelで再デプロイしてください。

## 3. アプリ側の使い方

- Vercel上では、GAS設定画面の「WebアプリURL」は空欄のままで使えます。
- 初回表示時にVercel APIの設定が確認できると、自動保存はONになります。
- 初回の端末データとシートが異なる場合は上書きせず停止します。端末をバックアップして「GAS読込」で確認してから同期を開始します。
- 手元ですでにGAS設定を保存しているブラウザでは、その手元設定が優先されます。
- 接続確認は「連携」→「GAS設定」→「接続確認」で行えます。

## セキュリティメモ

VercelのAPIが公開されている場合、そのURLを知っている人が保存APIにアクセスできる可能性があります。本番シートの環境変数を入れる前に、本番URLを含むDeployment Protectionまたはアプリ側の認証を設定してください。Previewだけの保護では本番データは守れません。既存のアクセス制限は解除しないでください。

同期プロトコル2の版チェック・排他制御は認証ではありません。旧アプリ、古いGASデプロイ、Driveコネクタの直接書き込みを同時に走らせないでください。詳しくは [gas/SETUP.md](gas/SETUP.md) を参照してください。
