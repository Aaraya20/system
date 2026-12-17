require('dotenv').config();
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { initDb, closeDb, query, getOne, run, usePostgres } = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-village-secret-change-me-in-production';

const sseClients = new Set();

function uid() {
  return Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

function nowIso() {
  return new Date().toISOString();
}

function broadcastSync(actorName, action) {
  const payload = JSON.stringify({ type: 'sync', actor: actorName, action, ts: nowIso() });
  for (const res of sseClients) {
    try {
      res.write(`event: sync\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function seedDefaultAdmin() {
  const existing = await getOne('SELECT id FROM users LIMIT 1');
  if (existing) return;

  const email = (process.env.ADMIN_EMAIL || 'admin@village.local').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'admin1234';
  const name = (process.env.ADMIN_NAME || 'ผู้ดูแลระบบ').trim();
  const hash = await bcrypt.hash(password, 10);

  await run(
    'INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [uid(), name, email, hash, 'admin', nowIso()]
  );

  if (require.main === module) {
    console.log(`[Seed] Created default admin account: ${email} (password: ${password})`);
  }
}

function parseJsonSafe(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function mapTrialRow(r) {
  const out = {
    id: r.id,
    n: r.n,
    tb: r.tb || '',
    am: r.am || '',
    pv: r.pv || '',
    ph: r.ph || '',
    em: r.em || '',
    vs: parseJsonSafe(r.vs_json, []),
    a: r.a || '',
    c: r.c || '',
    start: r.start_date,
    p: r.p || '',
    stage: r.stage || 'trial',
    updated_by: r.updated_by || '',
    updated_at: r.updated_at || '',
  };
  if (r.edited) out.edited = r.edited;
  const qt = parseJsonSafe(r.qt_json, null);
  if (qt) out.qt = qt;
  if (r.rc) out.rc = r.rc;
  if (r.amt !== null && r.amt !== undefined) out.amt = Number(r.amt);
  if (r.rc_date) out.rcDate = r.rc_date;
  const voided = parseJsonSafe(r.voided_json, []);
  if (voided.length) out.voided = voided;
  return out;
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : (req.query.token || '');
  if (!token) {
    return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' });
  }
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({ error: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่' });
  }
}

function adminOnly(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบ (Admin) เท่านั้น' });
  }
  return next();
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, db: usePostgres ? 'postgres' : 'sqlite' });
  });

  // --- Auth ---
  app.post('/api/auth/login', async (req, res) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!email || !password) {
        return res.status(400).json({ error: 'กรุณากรอกอีเมลและรหัสผ่าน' });
      }
      const user = await getOne('SELECT * FROM users WHERE email = ?', [email]);
      if (!user) {
        return res.status(401).json({ error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' });
      }
      const ok = await bcrypt.compare(password, user.password_hash);
      if (!ok) {
        return res.status(401).json({ error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' });
      }
      const payload = { id: user.id, name: user.name, email: user.email, role: user.role };
      const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
      return res.json({ token, user: payload });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/auth/me', authMiddleware, async (req, res) => {
    const user = await getOne('SELECT id, name, email, role, created_at FROM users WHERE id = ?', [req.user.id]);
    if (!user) return res.status(401).json({ error: 'ไม่พบผู้ใช้งาน' });
    return res.json({ user });
  });

  app.post('/api/auth/change-password', authMiddleware, async (req, res) => {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร' });
    }
    const user = await getOne('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
      return res.status(400).json({ error: 'รหัสผ่านเดิมไม่ถูกต้อง' });
    }
    const hash = await bcrypt.hash(newPassword, 10);
    await run('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.user.id]);
    return res.json({ ok: true });
  });

  // --- Team / User Management (Admin only) ---
  app.get('/api/users', authMiddleware, adminOnly, async (_req, res) => {
    const users = await query('SELECT id, name, email, role, created_at FROM users ORDER BY created_at ASC');
    res.json({ users });
  });

  app.post('/api/users', authMiddleware, adminOnly, async (req, res) => {
    try {
      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const role = req.body?.role === 'admin' ? 'admin' : 'member';
      if (!name || !email || password.length < 6) {
        return res.status(400).json({ error: 'กรุณากรอกชื่อ อีเมล และรหัสผ่าน (อย่างน้อย 6 ตัวอักษร)' });
      }
      const dup = await getOne('SELECT id FROM users WHERE email = ?', [email]);
      if (dup) {
        return res.status(409).json({ error: 'อีเมลนี้มีอยู่ในระบบแล้ว' });
      }
      const id = uid();
      const hash = await bcrypt.hash(password, 10);
      const createdAt = nowIso();
      await run(
        'INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, name, email, hash, role, createdAt]
      );
      return res.status(201).json({ user: { id, name, email, role, created_at: createdAt } });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/users/:id', authMiddleware, adminOnly, async (req, res) => {
    if (req.params.id === req.user.id) {
      return res.status(400).json({ error: 'ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้' });
    }
    await run('DELETE FROM users WHERE id = ?', [req.params.id]);
    return res.json({ ok: true });
  });

  // --- SSE Realtime Sync ---
  app.get('/api/events', authMiddleware, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    sseClients.add(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // --- Full Data Fetch ---
  app.get('/api/data', authMiddleware, async (_req, res) => {
    const v = await query('SELECT * FROM villages ORDER BY updated_at ASC, id ASC');
    const visits = await query('SELECT * FROM visits ORDER BY date ASC, id ASC');
    const trialRows = await query('SELECT * FROM trials ORDER BY start_date DESC, id ASC');
    const sellerRow = await getOne('SELECT value FROM settings WHERE key = ?', ['seller']);
    res.json({
      v,
      visits,
      trials: trialRows.map(mapTrialRow),
      seller: sellerRow ? sellerRow.value : '',
    });
  });

  // --- Villages ---
  app.post('/api/villages', authMiddleware, async (req, res) => {
    const b = req.body || {};
    const n = String(b.n || '').trim();
    if (!n) return res.status(400).json({ error: 'กรุณากรอกชื่อเทศบาล' });

    const id = b.id || uid();
    const ts = nowIso();
    const tb = String(b.tb || '').trim();
    const am = String(b.am || '').trim();
    const pv = String(b.pv || '').trim();
    const em = String(b.em || '').trim();
    const ph = String(b.ph || '').trim();
    const md = String(b.md || '').trim();
    const s = String(b.s || 'ยังไม่ได้โทร').trim();
    const nt = String(b.nt || '').trim();
    const a = [tb, am, pv].filter(Boolean).join(' ');
    const c = [ph, em].filter(Boolean).join(', ');

    await run(
      'INSERT INTO villages (id, n, tb, am, pv, em, ph, md, s, nt, a, c, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, n, tb, am, pv, em, ph, md, s, nt, a, c, req.user.name, ts]
    );

    if (b.vd) {
      await run(
        'INSERT INTO visits (id, vid, date, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)',
        [uid(), id, String(b.vd).trim(), req.user.name, ts]
      );
    }

    broadcastSync(req.user.name, 'create_village');
    return res.status(201).json({ id });
  });

  app.put('/api/villages/:id', authMiddleware, async (req, res) => {
    const existing = await getOne('SELECT * FROM villages WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'ไม่พบข้อมูล' });

    const b = req.body || {};
    const n = b.n !== undefined ? String(b.n).trim() : existing.n;
    if (!n) return res.status(400).json({ error: 'กรุณากรอกชื่อเทศบาล' });

    const tb = b.tb !== undefined ? String(b.tb).trim() : existing.tb;
    const am = b.am !== undefined ? String(b.am).trim() : existing.am;
    const pv = b.pv !== undefined ? String(b.pv).trim() : existing.pv;
    const em = b.em !== undefined ? String(b.em).trim() : existing.em;
    const ph = b.ph !== undefined ? String(b.ph).trim() : existing.ph;
    const md = b.md !== undefined ? String(b.md).trim() : existing.md;
    const s = b.s !== undefined ? String(b.s).trim() : existing.s;
    const nt = b.nt !== undefined ? String(b.nt).trim() : existing.nt;
    const a = [tb, am, pv].filter(Boolean).join(' ') || existing.a;
    const c = [ph, em].filter(Boolean).join(', ') || existing.c;
    const ts = nowIso();

    await run(
      'UPDATE villages SET n=?, tb=?, am=?, pv=?, em=?, ph=?, md=?, s=?, nt=?, a=?, c=?, updated_by=?, updated_at=? WHERE id=?',
      [n, tb, am, pv, em, ph, md, s, nt, a, c, req.user.name, ts, req.params.id]
    );

    broadcastSync(req.user.name, 'update_village');
    return res.json({ ok: true });
  });

  app.delete('/api/villages/:id', authMiddleware, async (req, res) => {
    await run('DELETE FROM visits WHERE vid = ?', [req.params.id]);
    await run('DELETE FROM villages WHERE id = ?', [req.params.id]);
    broadcastSync(req.user.name, 'delete_village');
    return res.json({ ok: true });
  });

  // --- Visits ---
  app.put('/api/visits/:vid', authMiddleware, async (req, res) => {
    const vid = req.params.vid;
    const date = String(req.body?.date || '').trim();
    const ts = nowIso();

    await run('DELETE FROM visits WHERE vid = ?', [vid]);
    if (date) {
      await run(
        'INSERT INTO visits (id, vid, date, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)',
        [uid(), vid, date, req.user.name, ts]
      );
    }

    broadcastSync(req.user.name, 'set_visit');
    return res.json({ ok: true });
  });

  // --- Trials / Quotations / Receipts ---
  app.post('/api/trials', authMiddleware, async (req, res) => {
    const b = req.body || {};
    const n = String(b.n || '').trim();
    if (!n) return res.status(400).json({ error: 'กรุณากรอกชื่อเทศบาล' });

    const id = b.id || uid();
    const ts = nowIso();
    const vs = Array.isArray(b.vs) ? b.vs : [];
    const voided = Array.isArray(b.voided) ? b.voided : [];

    await run(
      `INSERT INTO trials (id, n, tb, am, pv, ph, em, vs_json, a, c, start_date, p, stage, edited, qt_json, rc, amt, rc_date, voided_json, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, n, String(b.tb || ''), String(b.am || ''), String(b.pv || ''),
        String(b.ph || ''), String(b.em || ''), JSON.stringify(vs),
        String(b.a || ''), String(b.c || ''), String(b.start || ts.slice(0, 10)),
        String(b.p || ''), String(b.stage || 'trial'), String(b.edited || ''),
        b.qt ? JSON.stringify(b.qt) : '', String(b.rc || ''),
        b.amt !== undefined && b.amt !== null ? Number(b.amt) : null,
        String(b.rcDate || ''), JSON.stringify(voided), req.user.name, ts,
      ]
    );

    broadcastSync(req.user.name, 'create_trial');
    return res.status(201).json({ id });
  });

  app.put('/api/trials/:id', authMiddleware, async (req, res) => {
    const existing = await getOne('SELECT * FROM trials WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'ไม่พบข้อมูล' });

    const cur = mapTrialRow(existing);
    const b = req.body || {};
    const merged = { ...cur, ...b };
    if (!String(merged.n || '').trim()) {
      return res.status(400).json({ error: 'กรุณากรอกชื่อเทศบาล' });
    }

    const ts = nowIso();
    await run(
      `UPDATE trials SET n=?, tb=?, am=?, pv=?, ph=?, em=?, vs_json=?, a=?, c=?, start_date=?, p=?, stage=?, edited=?, qt_json=?, rc=?, amt=?, rc_date=?, voided_json=?, updated_by=?, updated_at=? WHERE id=?`,
      [
        String(merged.n).trim(), String(merged.tb || ''), String(merged.am || ''), String(merged.pv || ''),
        String(merged.ph || ''), String(merged.em || ''), JSON.stringify(merged.vs || []),
        String(merged.a || ''), String(merged.c || ''), String(merged.start || cur.start),
        String(merged.p || ''), String(merged.stage || 'trial'), String(merged.edited || ''),
        merged.qt ? JSON.stringify(merged.qt) : '', String(merged.rc || ''),
        merged.amt !== undefined && merged.amt !== null ? Number(merged.amt) : null,
        String(merged.rcDate || ''), JSON.stringify(merged.voided || []), req.user.name, ts, req.params.id,
      ]
    );

    broadcastSync(req.user.name, 'update_trial');
    return res.json({ ok: true });
  });

  app.delete('/api/trials/:id', authMiddleware, async (req, res) => {
    await run('DELETE FROM trials WHERE id = ?', [req.params.id]);
    broadcastSync(req.user.name, 'delete_trial');
    return res.json({ ok: true });
  });

  // --- Settings ---
  app.put('/api/settings/seller', authMiddleware, async (req, res) => {
    const seller = String(req.body?.seller || '');
    const existing = await getOne('SELECT key FROM settings WHERE key = ?', ['seller']);
    if (existing) {
      await run('UPDATE settings SET value = ? WHERE key = ?', [seller, 'seller']);
    } else {
      await run('INSERT INTO settings (key, value) VALUES (?, ?)', ['seller', seller]);
    }
    broadcastSync(req.user.name, 'update_seller');
    return res.json({ ok: true });
  });

  // --- Import from old localStorage ---
  app.post('/api/import', authMiddleware, async (req, res) => {
    const data = req.body || {};
    const ts = nowIso();
    let count = 0;

    if (Array.isArray(data.v)) {
      for (const item of data.v) {
        if (!item?.id || !item?.n) continue;
        const exists = await getOne('SELECT id FROM villages WHERE id = ?', [item.id]);
        if (exists) continue;
        await run(
          'INSERT INTO villages (id, n, tb, am, pv, em, ph, md, s, nt, a, c, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [item.id, item.n, item.tb || '', item.am || '', item.pv || '', item.em || '', item.ph || '', item.md || '', item.s || 'ยังไม่ได้โทร', item.nt || '', item.a || '', item.c || '', req.user.name, ts]
        );
        count++;
      }
    }

    if (Array.isArray(data.visits)) {
      for (const item of data.visits) {
        if (!item?.id || !item?.vid || !item?.date) continue;
        const exists = await getOne('SELECT id FROM visits WHERE id = ?', [item.id]);
        if (exists) continue;
        await run(
          'INSERT INTO visits (id, vid, date, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)',
          [item.id, item.vid, item.date, req.user.name, ts]
        );
        count++;
      }
    }

    if (Array.isArray(data.trials)) {
      for (const item of data.trials) {
        if (!item?.id || !item?.n) continue;
        const exists = await getOne('SELECT id FROM trials WHERE id = ?', [item.id]);
        if (exists) continue;
        await run(
          `INSERT INTO trials (id, n, tb, am, pv, ph, em, vs_json, a, c, start_date, p, stage, edited, qt_json, rc, amt, rc_date, voided_json, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            item.id, item.n, item.tb || '', item.am || '', item.pv || '', item.ph || '', item.em || '',
            JSON.stringify(item.vs || []), item.a || '', item.c || '', item.start || ts.slice(0, 10),
            item.p || '', item.stage || 'trial', item.edited || '', item.qt ? JSON.stringify(item.qt) : '',
            item.rc || '', item.amt !== undefined && item.amt !== null ? Number(item.amt) : null,
            item.rcDate || '', JSON.stringify(item.voided || []), req.user.name, ts,
          ]
        );
        count++;
      }
    }

    if (data.seller) {
      const existing = await getOne('SELECT key FROM settings WHERE key = ?', ['seller']);
      if (!existing) {
        await run('INSERT INTO settings (key, value) VALUES (?, ?)', ['seller', String(data.seller)]);
      }
    }

    if (count > 0) broadcastSync(req.user.name, 'import');
    return res.json({ ok: true, imported: count });
  });

  app.get('*', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  return app;
}

async function start() {
  await initDb();
  await seedDefaultAdmin();
  const app = createApp();
  const server = app.listen(PORT, () => {
    console.log(`Village System running on http://localhost:${PORT} (${usePostgres ? 'PostgreSQL' : 'SQLite'})`);
  });
  return server;
}

if (require.main === module) {
  start().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { createApp, initDb, closeDb, seedDefaultAdmin };