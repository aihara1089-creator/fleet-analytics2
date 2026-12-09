#!/usr/bin/env node
/**
 * 進行中案件（引合・見積提出）を1つの年度へ集約する
 *   受注・逸注（決着済み）は発生年度に残す
 *
 *   node scripts/consolidate-pipeline.js --dry-run
 *   MONGO_URI='...' node scripts/consolidate-pipeline.js --apply --to 2027
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const argTo = (() => { const i = args.indexOf('--to'); return i >= 0 ? Number(args[i + 1]) : null; })();
const MONGO_URI = process.env.MONGO_URI || '';
const TARGET_FY = argTo || Number(process.env.PIPELINE_FY) || 2027;
const OPEN = ['引合', '見積提出（高）', '見積提出（低）'];

(async () => {
  let rows; let col = null; let close = async () => {};
  if (MONGO_URI) {
    const mongoose = require('mongoose');
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 15000 });
    const db = mongoose.connection.db;
    col = db.collection('cases');
    rows = await col.find({}).toArray();
    close = () => mongoose.disconnect();
  } else {
    rows = await (await fetch('https://tsol.uk/api/cases')).json();
  }

  const targets = rows.filter((c) => OPEN.includes(c.status) && Number(c.recogFY) !== TARGET_FY);
  console.log(`対象: ${targets.length}件 / 全${rows.length}件 → ${TARGET_FY}年度へ集約`);
  const byFrom = {};
  for (const c of targets) { const k = `${c.recogFY}(${c.status})`; byFrom[k] = (byFrom[k] || 0) + 1; }
  for (const k of Object.keys(byFrom).sort()) console.log(`  ${k}: ${byFrom[k]}件`);

  if (!APPLY) { console.log('\n[DRY-RUN] 書き込みなし'); await close(); return; }
  if (!col) { console.log('--apply には MONGO_URI が必要です'); await close(); process.exit(1); }

  const dir = path.join(ROOT, 'mig', 'backup'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `pipeline-backup-${Date.now()}.json`), JSON.stringify(targets, null, 2));

  const ops = targets.map((c) => ({ updateOne: { filter: { id: c.id }, update: { $set: { recogFY: TARGET_FY } } } }));
  if (ops.length) { const r = await col.bulkWrite(ops); console.log(`更新: ${r.modifiedCount}件`); }

  const after = await col.find({}, { projection: { recogFY: 1, status: 1 } }).toArray();
  const dist = {}; after.forEach((c) => { dist[c.recogFY] = (dist[c.recogFY] || 0) + 1; });
  const leak = after.filter((c) => OPEN.includes(c.status) && Number(c.recogFY) !== TARGET_FY);
  const closedOutside = after.filter((c) => ['受注', '逸注'].includes(c.status) && Number(c.recogFY) === TARGET_FY).length;
  console.log('\n=== 検算 ===');
  console.log('年度別:', JSON.stringify(dist), '| 合計', after.length);
  console.log('進行中案件の漏れ:', leak.length, leak.length === 0 ? 'OK' : 'NG');
  console.log(`${TARGET_FY}年度の受注・逸注:`, closedOutside, closedOutside === 0 ? 'OK' : 'NG');
  await close();
  if (leak.length) process.exitCode = 1;
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
