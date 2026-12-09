# 切り替え手順書（方式A: 既存 tsol.uk をそのまま使う）

対象: `https://tsol.uk/`（Render サービス `fleet-analytics2` / Cloudflare DNS）
目的: URL・ドメイン・DNSを一切変えずに、新システム（v3.5）へ中身だけ差し替える

---

## 0. 前提と現状

| 項目 | 現状 |
|---|---|
| ドメイン | `tsol.uk`（Cloudflare管理・変更不要） |
| ホスティング | Render `fleet-analytics2`（Aレコード 216.24.57.16 / .18） |
| リポジトリ | `aihara1089-creator/fleet-analytics2` main → 自動デプロイ |
| 本番DB | 763件・旧スキーマ（`fiscalYear` / `recogFY` なし） |
| 新システム | 763件（操船装置72件を含む・削除なし） |

**作業順序が重要**: ①DB移行 → ②コード切替。逆にすると年度が空欄の画面が一瞬公開される。

---

## 1. 事前準備

### 1-1. Render の環境変数（Settings → Environment）
| Key | Value |
|---|---|
| `MONGO_URI` | 既存の接続文字列（コピーして保管） |
| `COMPANY_CODE` | `tsol-2027` |
| `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` | 任意（設定すると関係者以外をブロック） |

> 旧 `fa2/server.js` は接続文字列が直書きで公開済み。**この機会に Atlas でパスワードを再発行**し、新 `MONGO_URI` を入れ直すことを推奨。

### 1-2. バックアップ
1. Atlas → Backup（または `mongodump`）でスナップショット取得
2. 移行スクリプトも `--apply` 時に全件JSONを自動保存（`mig/backup/cases-backup-<日時>.json`）

### 1-3. スナップショット取得（差分の確定）
```
curl -sS https://tsol.uk/api/cases -o mig/prod-cases.json
```
切替直前にもう一度取り直すこと（作業中に新規案件が入るため）。

---

## 2. ドライラン

```
node scripts/migrate-fiscal.js --dry-run --snapshot mig/prod-cases.json
```

書き込みは一切しない。`mig/out/diff-report.md` に差分レポートが出る。

---

## 3. 差分レポートの確認（合格条件）

| 項目 | 期待値 |
|---|---:|
| 元データ総数 | 763 |
| 年度を付与して残す | 763 |
| 削除（操船装置） | 0（既定で残す） |
| 要確認 | **0** |
| 2026年度 | 636 |
| 2027年度 | 121 |
| 2028年度 | 2 |

- `2026 + 2027 + 2028 = 総件数` になっていること（＝二重計上ゼロ）
- `2025年度 0件`（存在しない年度）
- 削除72件の一覧に、残したい案件が混ざっていないこと
- 要確認が0でない場合は**そこで停止**（`--apply` は自動で中断する）

### 操船装置も削除したい場合（既定は残す）
```
node scripts/migrate-fiscal.js --dry-run --delete-ship-control
```

---

## 4. 本番DBへ反映

```
MONGO_URI='mongodb+srv://...' node scripts/migrate-fiscal.js --apply --snapshot mig/prod-cases.json
```

実行内容（順番固定）:
1. 全件バックアップをJSON保存
2. `fiscalYear` / `recogFY` / `carryOver=false` を全763件に一括設定
3. DBから読み直して検算 → `総件数 / 年度別 / 合計一致 / 2025=0` を表示

`NG` が出たら **5章に進まず**、`apply-result-*.json` と `mig/backup/` を確認。

---

## 5. コード切替（デプロイ）

```
git add -A && git commit -m "v3.5: 年度対応・UI刷新・操船装置削除・年度移動機能"
git push origin main
```

Render が自動ビルド（`npm install` → `node server.js`）。3〜5分。

確認:
- `https://tsol.uk/api/health` → `{"ok":true,"company":"T-SOL","store":"mongo"}`
- **`store` が `mongo` であること**（`json` なら `MONGO_URI` 未設定）

---

## 6. 煙テスト（5分）

- [ ] トップが新UIで表示される（影・グラデなしのフラットUI）
- [ ] 年度プルダウンが `2028年度（2件）/ 2027年度（121件）/ 2026年度（636件）/ 全年度（759件）`
- [ ] ステータス5つが最初から全部ON、逸注も選択中に見える
- [ ] 30秒放置しても画面が動かない（自動更新なし）
- [ ] 「手動更新」で最新化され、スクロール位置が維持される
- [ ] 1件選択 → 一括操作「年度: 2027年度へ移動」→ 確認 → 件数が動く
- [ ] 部署ボタンが6つ（操船装置を含む）
- [ ] 追加・編集・削除が反映される

---

## 7. ロールバック

| 症状 | 戻し方 |
|---|---|
| 画面が壊れた | Render → Deploys → 直前の成功デプロイを **Redeploy** |
| データがおかしい | `mig/backup/cases-backup-<日時>.json` を `mongoimport` で戻す（`--mode=upsert`） |
| 両方 | 上記2つを順に実施（コード→データの順） |

DBのバックアップは消さないこと。確認が終わるまで `mig/backup/` を保持。

---

## 8. 留意点

- 年度移動は `recogFY` の付け替えのみ。**元の発生年度 `fiscalYear` は保持**しているので、後から「元は2026年度」を追跡できる
- 2027年度の案件を2028へ送る等、年度プルダウンにない年度へも一括操作から移動可能
- `docs/` と `scripts/` は本番動作に不要（デプロイ物に含まれても害はない）
- 操船装置72件の控え: `csv/archived-操船装置-2026.csv`
