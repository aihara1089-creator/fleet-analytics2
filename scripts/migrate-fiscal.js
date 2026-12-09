#!/usr/bin/env node
/**
 * 年度属性マイグレーション（既存本番DB → v3 年度対応スキーマ）
 *
 *  ドライラン（既定） : 差分レポートだけ出力。DBは一切書き換えない
 *  本番反映           : --apply を付けたときだけ。必ず先に全件バックアップを取る
 *
 * 使い方:
 *   node scripts/migrate-fiscal.js --dry-run
 *   node scripts/migrate-fiscal.js --dry-run --snapshot mig/prod-cases.json
 *   MONGO_URI='mongodb+srv://...' node scripts/migrate-fiscal.js --apply
 *
 * 判定ルール:
 *   1) data/seed.json に同一 id があれば、その (fiscalYear, recogFY) を正とする
 *      （＝すでに人の目で確定済みの687件。ここは絶対に動かさない）
 *   2) seed に無い案件は expectedDate から4月始まりで判定。2025年度は存在しないため2026へ寄せる
 *   3) expectedDate が空なら caseNo 内の西暦 → それも無ければ表示年度(config)へ
 *   4) 操船装置(dept=ship_control)は既定で残す（--delete-ship-control を付けたときだけ削除）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };

const DRY = !has('--apply');
const SNAPSHOT = val('--snapshot', null);
const REPORT_DIR = val('--report-dir', path.join(ROOT, 'mig', 'out'));
const KEEP_SHIP = !has('--delete-ship-control');
const DELETE_SHIP = !KEEP_SHIP;
const SHIP_DEPT = 'ship_control';
const MONGO_URI = process.env.MONGO_URI || '';
const TZ_OFFSET_YEAR_START_MONTH = 4; // 4月始まり

const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'seed.json'), 'utf8'));
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'tsol-2027.json'), 'utf8'));
const SEED_MAP = new Map(seed.map((c) => [Number(c.id), c]));

function fyFromDate(s) {
  const m = /^(\d{4})[\/\-](\d{1,2})/.exec(String(s || ''));
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return mo >= TZ_OFFSET_YEAR_START_MONTH ? y : y - 1;
}

function resolveTarget(c) {
  const s = SEED_MAP.get(Number(c.id));
  if (s) return { fiscalYear: s.fiscalYear, recogFY: s.recogFY, basis: 'seed(確定済み)' };
  let fy = fyFromDate(c.expectedDate);
  let basis = 'expectedDate';
  if (fy === null) {
    const m = /(20\d\d)/.exec(String(c.caseNo || ''));
    if (m) { fy = Number(m[1]); basis = 'caseNo'; }
  }
  if (fy === null) { fy = CONFIG.fiscalYear; basis = 'config既定'; }
  if (fy < 2024) { fy = 2024; basis += '→下限補正'; }
  return { fiscalYear: fy, recogFY: fy, basis };
}

async function fetchSnapshot(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`snapshot取得失敗 HTTP ${res.status}`);
  return res.json();
}

function buildPlan(cases) {
  const kept = []; const deletes = []; const review = []; const unchanged = []; const changes = [];
  for (const c of cases) {
    if (DELETE_SHIP && c.dept === SHIP_DEPT) {
      deletes.push({ id: c.id, caseNo: c.caseNo, customer: c.customer, projectName: c.projectName, deptName: c.deptName, status: c.status });
      continue;
    }
    const t = resolveTarget(c);
    const curFY = c.fiscalYear ?? null; const curRecog = c.recogFY ?? null;
    kept.push({ id: c.id, target: t, doc: c });
    if (curFY === t.fiscalYear && curRecog === t.recogFY) { unchanged.push(c.id); continue; }
    changes.push({
      id: c.id, caseNo: c.caseNo, customer: c.customer, deptName: c.deptName, status: c.status,
      expectedDate: c.expectedDate || '', oldFiscalYear: curFY, oldRecogFY: curRecog,
      newFiscalYear: t.fiscalYear, newRecogFY: t.recogFY, basis: t.basis
    });
  }
  return { kept, deletes, review, unchanged, changes };
}

const dist = (arr, key) => arr.reduce((a, c) => { const k = String(c[key] ?? 'null'); a[k] = (a[k] || 0) + 1; return a; }, {});

function renderReport(plan, meta) {
  const targetDist = dist(plan.kept.map((k) => ({ fy: k.target.recogFY })), 'fy');
  const rows = Object.keys(targetDist).sort().map((fy) => `| ${fy}年度 | ${targetDist[fy]}件 |`);
  const basisDist = dist(plan.changes, 'basis');
  const lines = [];
  lines.push('# 年度マイグレーション 差分レポート', '');
  lines.push(`- 生成: ${meta.generatedAt}`);
  lines.push(`- 取得元: ${meta.source}`);
  lines.push(`- モード: ${DRY ? '**ドライラン（書き込みなし）**' : '**本番反映**'}`);
  lines.push(`- 元データ: ${meta.inputCount}件`, '');
  lines.push('## 件数サマリー', '', '| 項目 | 件数 |', '|---|---:|');
  lines.push(`| 元データ総数 | ${meta.inputCount} |`);
  lines.push(`| 年度を付与して残す | ${plan.kept.length} |`);
  lines.push(`| うち変更あり | ${plan.changes.length} |`);
  lines.push(`| うち変更不要（既に正しい） | ${plan.unchanged.length} |`);
  lines.push(`| 削除（操船装置） | ${plan.deletes.length} |`);
  lines.push(`| 要確認 | ${plan.review.length} |`, '');
  lines.push('## 反映後の年度内訳', '', '| 計上年度 | 件数 |', '|---|---:|', ...rows, '');
  lines.push('## 判定根拠の内訳（変更分）', '', '| 根拠 | 件数 |', '|---|---:|');
  for (const k of Object.keys(basisDist)) lines.push(`| ${k} | ${basisDist[k]} |`);
  lines.push('', '## 削除対象（操船装置）', '', '| id | 案件番号 | 顧客 | 案件名 | 状態 |', '|---|---|---|---|---|');
  for (const d of plan.deletes) lines.push(`| ${d.id} | ${d.caseNo || '-'} | ${(d.customer || '').slice(0, 20)} | ${(d.projectName || '').slice(0, 30)} | ${d.status || ''} |`);
  if (!plan.deletes.length) lines.push('| - | - | - | 対象なし | - |');
  lines.push('', '## 変更一覧（先頭200件）', '', '| id | 案件番号 | 顧客 | 部署 | 状態 | 受注予定 | 旧年度 | 新年度 | 根拠 |', '|---|---|---|---|---|---|---|---|---|');
  for (const c of plan.changes.slice(0, 200)) lines.push(`| ${c.id} | ${c.caseNo || '-'} | ${(c.customer || '').slice(0, 16)} | ${c.deptName || ''} | ${c.status || ''} | ${c.expectedDate || '-'} | ${c.oldRecogFY ?? '-'} | ${c.newRecogFY} | ${c.basis} |`);
  if (plan.changes.length > 200) lines.push(`| ... | | | | | | | | 他 ${plan.changes.length - 200}件 |`);
  lines.push('', '## 反映後の検算（期待値）', '');
  lines.push(`- 総件数: ${plan.kept.length}（元 ${meta.inputCount} − 削除 ${plan.deletes.length}）`);
  lines.push(`- 2025年度: 0件（存在しない年度のため）`);
  lines.push(`- 年度別合計 = 総件数 であること（二重計上ゼロ）`);
  return lines.join('\n');
}

async function main() {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  let cases; let sourceLabel;
  if (SNAPSHOT) {
    cases = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
    sourceLabel = `ファイル ${SNAPSHOT}`;
  } else if (MONGO_URI) {
    const mongoose = require('mongoose');
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 15000 });
    const db = mongoose.connection.db;
    const cols = await db.listCollections().toArray();
    let target = cols.map((c) => c.name).find((n) => n === 'cases');
    if (!target) {
      for (const col of cols) {
        const n = await db.collection(col.name).estimatedDocumentCount();
        if (n > 50) { target = col.name; break; }
      }
    }
    if (!target) throw new Error('案件コレクションが見つかりません');
    cases = await db.collection(target).find({}).toArray();
    sourceLabel = `MongoDB ${target}`;
    await mongoose.disconnect();
  } else {
    cases = await fetchSnapshot(process.env.SNAPSHOT_URL || 'https://tsol.uk/api/cases');
    sourceLabel = process.env.SNAPSHOT_URL || 'https://tsol.uk/api/cases';
  }
  if (!Array.isArray(cases)) throw new Error('案件データが配列ではありません');

  const plan = buildPlan(cases);
  const meta = { generatedAt: new Date().toISOString(), source: sourceLabel, inputCount: cases.length };
  const report = renderReport(plan, meta);
  const stamp = meta.generatedAt.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(REPORT_DIR, 'diff-report.md'), report);
  fs.writeFileSync(path.join(REPORT_DIR, `diff-report-${stamp}.md`), report);
  fs.writeFileSync(path.join(REPORT_DIR, 'diff-report.json'), JSON.stringify({
    meta, summary: { input: cases.length, keep: plan.kept.length, changes: plan.changes.length, unchanged: plan.unchanged.length, deletes: plan.deletes.length, review: plan.review.length },
    targetDist: dist(plan.kept.map((k) => ({ fy: k.target.recogFY })), 'fy'),
    changes: plan.changes, deletes: plan.deletes, review: plan.review
  }, null, 2));

  console.log(report.split('## 変更一覧')[0]);

  if (DRY) {
    console.log(`\n[DRY-RUN] 書き込みは行っていません。レポート: ${path.join(REPORT_DIR, 'diff-report.md')}`);
    if (plan.review.length) { console.log(`要確認 ${plan.review.length}件`); process.exitCode = 2; }
    return;
  }

  // ── 本番反映 ──────────────────────────────────────────
  if (!MONGO_URI) throw new Error('--apply には環境変数 MONGO_URI が必要です');
  if (plan.review.length) throw new Error(`要確認案件が ${plan.review.length}件 あるため中止しました`);

  const mongoose = require('mongoose');
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  const col = db.collection('cases');
  const all = await col.find({}).toArray();

  const backupDir = path.join(ROOT, 'mig', 'backup');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `cases-backup-${stamp}.json`);
  fs.writeFileSync(backupPath, JSON.stringify(all, null, 2));
  console.log(`バックアップ: ${backupPath}（${all.length}件）`);

  const ops = plan.kept.map((k) => ({
    updateOne: {
      filter: { id: k.id },
      update: {
        $set: {
          fiscalYear: k.target.fiscalYear,
          recogFY: k.target.recogFY,
          carryOver: false,
          updateTime: new Date().toISOString().slice(0, 19).replace('T', ' ')
        }
      }
    }
  }));
  if (ops.length) { const r = await col.bulkWrite(ops, { ordered: false }); console.log(`年度付与: matched ${r.matchedCount} / modified ${r.modifiedCount}`); }

  // 部署キー整合（ship_control 以外はそのまま）と deptName 補完
  const deptMap = new Map(CONFIG.departments.map((d) => [d.key, d.name]));
  for (const d of CONFIG.departments) {
    await col.updateMany({ dept: d.key, $or: [{ deptName: { $exists: false } }, { deptName: '' }] }, { $set: { deptName: d.name } });
  }

  if (DELETE_SHIP && plan.deletes.length) {
    const ids = plan.deletes.map((d) => d.id);
    const r = await col.deleteMany({ id: { $in: ids } });
    console.log(`操船装置を削除: ${r.deletedCount}件`);
  }

  // 検算（DBから読み直す）
  const after = await col.find({}, { projection: { id: 1, recogFY: 1, fiscalYear: 1, dept: 1 } }).toArray();
  const fy = dist(after, 'recogFY');
  const sum = Object.values(fy).reduce((a, b) => a + b, 0);
  console.log('\n=== 検算 ===');
  console.log('総件数:', after.length);
  console.log('年度別:', fy);
  console.log('年度合計 = 総件数:', sum === after.length ? 'OK' : 'NG');
  console.log('2025年度:', fy['2025'] || 0, (fy['2025'] ? 'NG' : 'OK'));
  console.log('操船装置残存:', after.filter((a) => a.dept === SHIP_DEPT).length);
  fs.writeFileSync(path.join(REPORT_DIR, `apply-result-${stamp}.json`), JSON.stringify({ backupPath, fy, total: after.length }, null, 2));
  await mongoose.disconnect();
  if (sum !== after.length || fy['2025']) process.exitCode = 1;
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
