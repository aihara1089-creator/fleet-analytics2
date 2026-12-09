# グループ会社への展開手順（チェックリスト）

## 1. コードを配る
- このリポジトリを fork / clone（各社が自分でデプロイする場合）
- もしくは運営側で1リポジトリのまま、サービスだけ複数立てる（推奨：更新が1か所で済む）

## 2. 設定ファイルを作る
```bash
cp config/group-example.json config/groupA.json
```
部署を自社の組織に合わせて書き換える。`short` は3文字・重複禁止。

## 3. データを分離する
| 方式 | 設定 |
|---|---|
| MongoDB（推奨） | `MONGO_URI` のDB名を会社ごとに変える |
| JSONファイル | `DATA_DIR=./data/groupA` のように分ける |

## 4. 初期データ
- 何も入れず開始：`data/seed.json` を空配列 `[]` にする
- 既存Excelから移行：`csv/import_template.csv` の形式に整えて画面からインポート
  - `dept` は設定ファイルの `key` か `name`（日本語）のどちらでも可

## 5. 公開
- Render: `render.yaml` をコピーし `COMPANY_CODE` と `MONGO_URI` を変更
- 社内限定にするなら Basic 認証を設定

## 6. 運用
- 年度切替：設定の `fiscalYear` を更新し、新年度用DB/サービスを用意
- バックアップ：MongoDB Atlas の自動バックアップ、またはCSVエクスポートを月次で保存

## よくある詰まり
- **部署が表示されない** → `short` の重複、または `key` の綴り違い
- **年度が想定と違う** → 受注予定日が入っているとそちらが優先。案件Noの年号より日付が優先される
- **データが消える** → JSONモード＋揮発ディスク。MongoDBへ移行
