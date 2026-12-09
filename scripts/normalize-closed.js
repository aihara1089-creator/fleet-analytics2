#!/usr/bin/env node
/**
 * 決着済み案件（受注・逸注）の年度を「発生年度」に戻す
 *   recogFY > fiscalYear の 受注/逸注 を fiscalYear に戻す（将来年度への持ち越し禁止）
 *
 *   node scripts/normalize-closed.js --dry-run
 *   MONGO_URI='...' node scripts/normalize-closed.js --apply
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const MONGO_URI = process.env.MONGO_URI || '';
const CLOSED = ['受注', '逸注'];

async function load() {
  if (MONGO_URI) {
    const mongoose = require('mongoose');
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 15000 });
    const db = mongoose.connection.db;
    const rows = await db.collection('cases').find({}).toArray();
    return { rows, close: async () => mongoose.disconnect(), col: db.collection('cases') };
  }
  const res = await fetch('https://tsol.uk/api/cases');
  return { rows: await res.json(), close: async () => {}, col: null };
}

(async () => {
  const { rows, close, col } = await load();
  const targets = rows.filter((c) => CLOSED.includes(c.status) && Number(c.recogFY) > Number(c.fiscalYear || c.recogFY));
  console.log(`対象: ${targets.length}件 / 全${rows.length}件`);
  for (const c of targets) console.log(`  id${c.id} ${c.status} recogFY ${c.recogFY} -> ${c.fiscalYear}  ${c.customer} / ${c.projectName}`);
  if (!APPLY) { console.log('\n[DRY-RUN] 書き込みなし'); await close(); return; }
  if (!col) { console.log('--apply には MONGO_URI が必要です'); await close(); process.exit(1); }
  const dir = path.join(ROOT, 'mig', 'backup'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `closed-backup-${Date.now()}.json`), JSON.stringify(targets, null, 2));
  const ops = targets.map((c) => ({ updateOne: { filter: { id: c.id }, update: { $set: { recogFY: Number(c.fiscalYear) } } } }));
  if (ops.length) { const r = await col.bulkWrite(ops); console.log(`更新: ${r.modifiedCount}件`); }
  const after = await col.find({}).toArray();
  const bad = after.filter((c) => CLOSED.includes(c.status) && Number(c.recogFY) > Number(c.fiscalYear || c.recogFY));
  console.log('検算: 将来年度の受注・逸注 残存', bad.length, bad.length === 0 ? 'OK' : 'NG');
  await close();
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
