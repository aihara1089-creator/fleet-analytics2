// ============================================================
// 引合管理システム / サーバー（マルチカンパニー・年度対応）
// - 会社ごとの設定: config/<COMPANY_CODE>.json
// - データ保存: MONGO_URI があれば MongoDB、無ければ JSON ファイル
// - 秘密情報はコードに書かない（環境変数のみ）
// ============================================================
const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const COMPANY = process.env.COMPANY_CODE || 'tsol';
const CONFIG_DIR = path.join(__dirname, 'config');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = process.env.DATA_FILE || path.join(DATA_DIR, `store-${COMPANY}.json`);
const SEED_FILE = process.env.SEED_FILE || path.join(__dirname, 'data', 'seed.json');
const MONGO_URI = process.env.MONGO_URI || '';
const CLOSED_STATUSES = ['受注', '逸注']; // 決着済み: 将来年度へ持ち越さない
const OPEN_STATUSES = ['引合', '見積提出（高）', '見積提出（低）']; // 進行中: 常に pipelineFY に集約
const PIPELINE_FY = () => Number(CONFIG.pipelineFY || CONFIG.fiscalYear || 2027);
function closeYearOf(c) {
  // 決着（受注・逸注）した西暦年。2026年中の決着は2026、2027/1/1以降はその年
  const raw = c.closedAt || c.updateTime || '';
  const m = /(20\d\d)/.exec(String(raw));
  let y = m ? Number(m[1]) : Number(fiscalYearOf(c));
  if (!y || y < 2026) y = 2026;
  return y;
}
function recogFyOf(c) { return CLOSED_STATUSES.includes(c.status) ? closeYearOf(c) : PIPELINE_FY(); }
const BASIC_USER = process.env.BASIC_AUTH_USER || '';
const BASIC_PASS = process.env.BASIC_AUTH_PASS || '';

// ─── 設定読み込み ────────────────────────────────────────────
function loadConfig() {
  const candidates = [path.join(CONFIG_DIR, `${COMPANY}.json`), path.join(CONFIG_DIR, 'default.json')];
  for (const f of candidates) {
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  }
  throw new Error(`設定ファイルが見つかりません: config/${COMPANY}.json`);
}
const CONFIG = loadConfig();

// ─── ミドルウェア ────────────────────────────────────────────
if (BASIC_USER && BASIC_PASS) {
  app.use((req, res, next) => {
    const hdr = req.headers.authorization || '';
    const [scheme, encoded] = hdr.split(' ');
    if (scheme === 'Basic' && encoded) {
      const [u, p] = Buffer.from(encoded, 'base64').toString().split(':');
      if (u === BASIC_USER && p === BASIC_PASS) return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="hikiai"');
    return res.status(401).send('Authentication required');
  });
}
app.use(express.json({ limit: '10mb' }));

// index.html に会社設定を注入して返す（ビルド不要で会社切替できる）
function renderIndex() {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const inject = `<script>window.CFG=${JSON.stringify(CONFIG).replace(/</g, '\\u003c')};</script>`;
  return html.replace('<!--APP_CONFIG-->', inject);
}
app.get('/', (req, res) => res.type('html').send(renderIndex()));
app.get('/index.html', (req, res) => res.type('html').send(renderIndex()));
app.use(express.static(__dirname, { index: false }));

// ─── ストア（Mongo または JSON ファイル） ────────────────────
function now() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
// 年度（4月始まり）を案件から算出
function fiscalYearOf(c) {
  if (c.fiscalYear) return Number(c.fiscalYear);
  let y = null;
  if (c.expectedDate) {
    const d = new Date(String(c.expectedDate).replace(/\//g, '-'));
    if (!isNaN(d.getTime())) y = d.getFullYear(); // 年度初めは1月＝西暦年そのもの
  }
  if (y === null) {
    const m = /(20\d\d)/.exec(c.caseNo || '');
    if (m) y = Number(m[1]);
  }
  return y === null ? (CONFIG.fiscalYear || null) : y;
}

const jsonStore = {
  _data: null,
  load() {
    if (this._data) return this._data;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    let cases = [];
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      cases = Array.isArray(raw) ? raw : raw.cases || [];
    } else if (fs.existsSync(SEED_FILE)) {
      const raw = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
      cases = (Array.isArray(raw) ? raw : raw.cases || []).map(c => ({ ...c }));
      cases.forEach((c, i) => { if (!c.id) c.id = i + 1; });
      this._data = cases; this.save(); return cases;
    }
    this._data = cases;
    return cases;
  },
  save() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(this._data || [], null, 2));
  },
  nextId() { return this.load().reduce((m, c) => Math.max(m, Number(c.id) || 0), 0) + 1; },
  async list() { return this.load().slice().sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0)); },
  async count() { return this.load().length; },
  async create(c) { const d = this.load(); d.push(c); this.save(); return c; },
  async update(id, body) {
    const d = this.load();
    const i = d.findIndex(x => Number(x.id) === Number(id));
    if (i < 0) return null;
    d[i] = { ...d[i], ...body, id: Number(id) };
    this.save();
    return d[i];
  },
  async remove(id) {
    const d = this.load();
    const i = d.findIndex(x => Number(x.id) === Number(id));
    if (i < 0) return null;
    const [removed] = d.splice(i, 1);
    this.save();
    return removed;
  },
  async removeMany(ids) {
    const set = new Set(ids.map(Number));
    this._data = this.load().filter(x => !set.has(Number(x.id)));
    this.save();
  },
  async updateMany(ids, patch) {
    const set = new Set(ids.map(Number));
    this.load().forEach(x => { if (set.has(Number(x.id))) Object.assign(x, patch); });
    this.save();
  },
};

const mongoStore = {
  _case: null, _counter: null,
  init(uri) {
    const mongoose = require('mongoose');
    const caseSchema = new mongoose.Schema({
      id: { type: Number, unique: true }, dept: String, deptName: String, sheetName: String,
      caseNo: String, customer: String, projectName: String, estimate: Number, estimateDisplay: String,
      status: String, priority: String, person: String, expectedDate: String, notes: String,
      updateTime: String, highlight: { type: String, default: '' }, fiscalYear: Number,
      daysUntilDue: Number, isOverdue: Boolean, isLocked: Boolean, lockedBy: String,
    }, { versionKey: false, strict: false });
    const counterSchema = new mongoose.Schema({ _id: String, nextId: { type: Number, default: 1 } });
    const conn = mongoose.createConnection(uri);
    this._case = conn.model('Case', caseSchema);
    this._counter = conn.model('Counter', counterSchema);
    this._conn = conn;
    return conn.asPromise();
  },
  async list() { return this._case.find({}, { _id: 0 }).sort({ id: 1 }).lean(); },
  async nextId() {
    const c = await this._counter.findByIdAndUpdate('cases', { $inc: { nextId: 1 } }, { upsert: true, new: true });
    return c.nextId - 1;
  },
  async create(c) { const doc = await this._case.create(c); const o = doc.toObject(); delete o._id; return o; },
  async update(id, body) { return this._case.findOneAndUpdate({ id }, body, { new: true }).lean(); },
  async remove(id) { return this._case.findOneAndDelete({ id }); },
  async removeMany(ids) { await this._case.deleteMany({ id: { $in: ids } }); },
  async updateMany(ids, set) { await this._case.updateMany({ id: { $in: ids } }, set); },
  async count() { return this._case.countDocuments(); },
  async seed(cases) { if (cases.length) await this._case.insertMany(cases, { ordered: false }); },
};

let store = jsonStore;

// ─── API ────────────────────────────────────────────────────
app.get('/api/config', (req, res) => res.json(CONFIG));
app.get('/api/health', (req, res) => res.json({ ok: true, company: CONFIG.company, store: store === mongoStore ? 'mongo' : 'json' }));

app.get('/api/cases', async (req, res) => {
  try { res.json(await store.list()); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/cases', async (req, res) => {
  try {
    const c = { ...req.body };
    c.id = await store.nextId();
    c.updateTime = now();
    c.fiscalYear = fiscalYearOf(c);
    if (CLOSED_STATUSES.includes(c.status)) c.closedAt = c.closedAt || now();
    c.recogFY = recogFyOf(c);
    res.json({ ok: true, case: await store.create(c) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.put('/api/cases/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const body = { ...req.body, id, updateTime: now() };
    body.fiscalYear = fiscalYearOf(body);
    if (body.status) {
      if (CLOSED_STATUSES.includes(body.status)) body.closedAt = body.closedAt || now();
      else body.closedAt = null;
      body.recogFY = recogFyOf(body);
    }
    const r = await store.update(id, body);
    if (!r) return res.status(404).json({ ok: false, error: '案件が見つかりません' });
    res.json({ ok: true, case: r });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.delete('/api/cases/:id', async (req, res) => {
  try {
    const r = await store.remove(parseInt(req.params.id, 10));
    if (!r) return res.status(404).json({ ok: false, error: '案件が見つかりません' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/cases/bulk', async (req, res) => {
  try {
    const { ids, action, value } = req.body;
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ ok: false, error: 'IDが必要です' });
    const numIds = ids.map(Number);
    if (action === 'delete') await store.removeMany(numIds);
    else if (action === 'status') {
      const all = await store.list();
      const byId = new Map(all.map((c) => [Number(c.id), c]));
      for (const id of numIds) {
        const c = byId.get(Number(id));
        if (!c) continue;
        const next = { ...c, status: value, updateTime: now() };
        if (CLOSED_STATUSES.includes(value)) next.closedAt = next.closedAt || now();
        else next.closedAt = null;
        next.recogFY = recogFyOf(next);
        await store.update(Number(id), next);
      }
    }
    else if (action === 'highlight') await store.updateMany(numIds, { highlight: value });
    else if (action === 'fiscal') {
      const fy = parseInt(value, 10);
      if (!fy || fy < 2000 || fy > 2100) return res.status(400).json({ ok: false, error: '年度が不正です' });
      // 受注・逸注（決着済み）は将来年度へ持ち越さない
      const all = await store.list();
      const byId = new Map(all.map((c) => [Number(c.id), c]));
      const movable = []; const skipped = [];
      for (const id of numIds) {
        const c = byId.get(Number(id));
        if (!c) continue;
        if (CLOSED_STATUSES.includes(c.status) && fy !== closeYearOf(c)) skipped.push(id);
        else movable.push(id);
      }
      if (movable.length) await store.updateMany(movable, { recogFY: fy, updateTime: now() });
      return res.json({ ok: true, count: movable.length, skipped: skipped.length, skippedIds: skipped });
    }
    else return res.status(400).json({ ok: false, error: '不明なアクション' });
    res.json({ ok: true, count: ids.length });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/customers/merge', async (req, res) => {
  try {
    const { names, to } = req.body || {};
    const toName = String(to || '').trim();
    if (!Array.isArray(names) || !names.length || !toName)
      return res.status(400).json({ ok: false, error: 'names と to が必要です' });
    const set = new Set(names.map((n) => String(n).trim()));
    const all = await store.list();
    // 末尾の空白などで完全一致しない表記も拾えるよう trim して比較
    const ids = all.filter((c) => set.has(String(c.customer || '').trim())).map((c) => c.id);
    if (!ids.length) return res.json({ ok: true, count: 0, to: toName });
    await store.updateMany(ids, { customer: toName });
    res.json({ ok: true, count: ids.length, to: toName });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/cases/import', async (req, res) => {
  try {
    const { cases: rows } = req.body;
    if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ ok: false, error: 'データが空です' });
    const results = { success: 0, skip: 0, errors: [] };
    for (const c of rows) {
      try {
        const row = { ...c, highlight: c.highlight || '', isOverdue: false, isLocked: false };
        row.id = await store.nextId();
        row.updateTime = now();
        row.fiscalYear = fiscalYearOf(row);
        if (row.estimate != null && row.estimate !== '') {
          const v = parseFloat(String(row.estimate).replace(/,/g, ''));
          row.estimate = isNaN(v) ? null : v;
          row.estimateDisplay = isNaN(v) ? '' : Math.round(v).toLocaleString();
        }
        await store.create(row);
        results.success++;
      } catch (err) {
        results.errors.push({ row: c.projectName || '?', error: err.message });
        results.skip++;
      }
    }
    res.json({ ok: true, ...results });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.patch('/api/cases/:id/highlight', async (req, res) => {
  try {
    const r = await store.update(parseInt(req.params.id, 10), { highlight: req.body.highlight || '' });
    if (!r) return res.status(404).json({ ok: false, error: '案件が見つかりません' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ─── 起動 ────────────────────────────────────────────────────
(async function boot() {
  if (MONGO_URI) {
    await mongoStore.init(MONGO_URI);
    store = mongoStore;
    console.log('✅ MongoDB 接続');
    if ((await store.count()) === 0 && fs.existsSync(SEED_FILE)) {
      const raw = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
      const cases = (Array.isArray(raw) ? raw : raw.cases || []).map((c, i) => ({ ...c, id: c.id || i + 1 }));
      cases.forEach(c => { c.fiscalYear = fiscalYearOf(c); });
      await store.seed(cases);
      console.log(`📦 初期データ ${cases.length}件 投入`);
    }
  } else {
    jsonStore.load();
    console.log(`✅ JSONストア: ${DATA_FILE}`);
  }
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 ${CONFIG.company} 引合管理サーバー → http://0.0.0.0:${PORT} (company=${COMPANY})`);
  });
})().catch(e => { console.error('❌ 起動失敗:', e.message); process.exit(1); });
