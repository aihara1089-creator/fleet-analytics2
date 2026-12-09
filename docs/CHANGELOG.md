# CHANGELOG

## v3.1.0 — 2026-11-26
- 会社・部署・年度・通貨単位を `config/*.json` で切替可能に（マルチカンパニー対応）
- 年度フィルタ（4月始まり）を追加。案件の `fiscalYear` を受注予定日/案件Noから自動算出
- ダッシュボードと部署ボタン、案件登録/編集の部署選択を設定から自動生成
- MongoDB接続文字列の直書きを廃止し、環境変数方式へ（セキュリティ修正）
- MongoDBが無い環境でもJSONファイルで起動可能に
- Basic認証（任意）、`/api/health`、`render.yaml`、Dockerfile を追加
- 会社追加・年度切替の手順書（docs/MULTI_COMPANY.md）を追加

## v3.0 — 以前
- T-SOL 引合管理システム（MongoDB版）
