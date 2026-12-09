# 引合管理システム（マルチカンパニー / 年度対応）

T-SOL 引合管理システム v3 をベースに、**1つのコードベースで複数のグループ会社・複数年度を運用できる**ように再構成したリポジトリです。
会社名・部署・年度・通貨単位はすべて `config/<会社コード>.json` で切り替わります（HTMLの書き換え不要）。

## 主な機能

- 引合〜受注〜逸注のステータス管理、部署別ダッシュボード（件数 / 受注 / 金額 / 受注率）
- ハイライト（🔴🟡🟢）＋自動ソート（赤 → 黄 → 緑 → 引合 → 見積低 → 見積高 → 受注 → 逸注）
- 期限超過 / 7日以内アラート
- CSV入出力（Excelで編集 → 一括インポート）
- **年度フィルタ**（4月始まり。受注予定日または案件Noから自動判定）
- 30秒ポーリングによる共有同期
- MongoDB または JSONファイル保存（Mongoが無くても起動可能）
- 任意で簡易Basic認証

## ディレクトリ

```
index.html            画面（設定をサーバーから受け取って自動生成）
server.js             API・保存・設定注入
config/tsol.json      現在のT-SOL設定
config/tsol-2027.json 来年度（2027年度）用の複製
config/group-example.json 他グループ会社用のサンプル
data/seed.json        初期データ（サンプル18件）
data/store-*.json     JSONモードの保存先（自動生成・gitignore済み）
csv/import_template.csv 取込用CSVひな形
```

## クイックスタート

```bash
npm install
COMPANY_CODE=tsol npm start
# → http://localhost:3000
```

MongoDB を使う場合は `.env.example` をコピーして `MONGO_URI` を設定してください。
**接続文字列は絶対にコードへ直書きせず、環境変数で渡します。**

## 会社を追加する（＝他グループ会社へ流用）

1. `config/group-example.json` をコピーして `config/<会社コード>.json` を作る
2. `company` / `appName` / `fiscalYear` / `currencyUnit` / `departments[]` を編集
   - `departments[].key` … 内部キー（英小文字）
   - `name` … 画面表示名
   - `short` … ダッシュボードID用の短縮名（3文字程度・重複不可）
   - `prefix` … 案件No自動採番の接頭辞
3. 起動時に `COMPANY_CODE=<会社コード>` を指定（クラウドなら環境変数）
4. **データは会社ごとに分ける**：`MONGO_URI` のDB名を変える、または `DATA_DIR` を分ける
   - 例：`MONGO_URI=...mongodb.net/hikiai_tsol` / `...mongodb.net/hikiai_groupA`

同じリポジトリから複数サービスを立てる（Renderなら `render.yaml` を複製して `COMPANY_CODE` を変える）だけで、各社が独立したシステムになります。

## 来年度版を作る

1. `config/tsol-2027.json` をそのまま使う（`fiscalYear: 2027`）
2. 新年度のサービスは `COMPANY_CODE=tsol-2027`、DB名も新しく（例 `hikiai_2027`）
3. 画面右上の年度セレクタで「2027年度」を選ぶと、その年度の案件だけが集計・表示されます
4. 前年度データを引き継ぐ場合はCSVでエクスポート → 新年度側でインポート（年度は受注予定日から自動判定）
   - 通期で繰り越したい案件だけ、受注予定日を新年度の日付にして取り込む

年度判定は **4月始まり**（例：2027/03/31 → 2026年度、2027/04/01 → 2027年度）。

## 環境変数

| 変数 | 必須 | 説明 |
|---|---|---|
| `COMPANY_CODE` | – | 読み込む設定ファイル名（既定 `tsol`） |
| `MONGO_URI` | – | MongoDB接続文字列。未設定ならJSONファイル保存 |
| `DATA_FILE` / `DATA_DIR` | – | JSONモードの保存先 |
| `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` | – | 両方設定時のみBasic認証が有効 |
| `PORT` | – | 既定 3000 |

## デプロイ

- Render: `render.yaml` をそのまま利用（Build: `npm install` / Start: `npm start`）
- Docker: `docker build -t hikiai . && docker run -p 3000:3000 -e COMPANY_CODE=tsol hikiai`

> ⚠️ Render無料プランはディスクが揮発するため、JSONモードだと再起動でデータが消えます。本番は MongoDB を利用してください。

## セキュリティ

- 旧版 `server.js` は MongoDB の接続文字列（ユーザー名・パスワード）がコードに直書きされ、公開リポジトリに push されていました。**このリポジトリでは環境変数方式に変更済み**です。旧接続文字列は漏洩済みとみなし、MongoDB Atlas 側で **パスワード再発行（Rotate）** してください。
- `/api/*` に認証はありません。社外公開する場合は `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` を設定するか、リバースプロキシ側でIP制限をかけてください。

## ライセンス

社内利用想定。外部配布時はご相談ください。
