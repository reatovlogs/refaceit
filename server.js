import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import Database from 'better-sqlite3';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const db = new Database('refaceit.db');

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_id TEXT UNIQUE, email TEXT UNIQUE,
  username TEXT, name TEXT, avatar TEXT, elo INTEGER DEFAULT 1000,
  role TEXT DEFAULT 'user', wins INTEGER DEFAULT 0, losses INTEGER DEFAULT 0,
  banned INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS matches(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created INTEGER, status TEXT DEFAULT 'pending',
  t1 TEXT, t2 TEXT, s1 INTEGER DEFAULT 0, s2 INTEGER DEFAULT 0,
  map TEXT, winner INTEGER, checker TEXT, note TEXT
);
`);

app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

const lvl = (e) => Math.min(10, Math.max(1, Math.floor(e / 150) + 1));

/* ---------- авторизация ---------- */
function sign(uid) {
  return crypto.createHmac('sha256', process.env.SESSION_SECRET).update(String(uid)).digest('hex');
}
function setSession(res, uid) {
  res.cookie('sid', uid + '.' + sign(uid), { httpOnly: true, sameSite: 'lax', secure: true, maxAge: 3e11 });
}
function auth(req, res, next) {
  const c = req.cookies.sid; if (!c) return res.status(401).json({ error: 'no_auth' });
  const [uid, s] = c.split('.');
  if (s !== sign(uid)) return res.status(401).json({ error: 'bad_sig' });
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(uid);
  if (!u || u.banned) return res.status(401).json({ error: 'banned' });
  req.user = u; next();
}
const need = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'no_rights' });

function upsert(field, val, data) {
  const u = db.prepare(`SELECT * FROM users WHERE ${field}=?`).get(val);
  if (u) return u.id;
  const r = db.prepare(`INSERT INTO users(${field},username,name,avatar,role,elo) VALUES(?,?,?,?,?,1000)`)
    .run(val, data.username || data.name, data.name, data.avatar || '',
      data.email === process.env.OWNER_EMAIL ? 'owner' : 'user');
  return r.lastInsertRowid;
}

/* ---------- Telegram Login Widget ---------- */
function tgValid(d) {
  const hash = d.hash; delete d.hash;
  const secret = crypto.createHash('sha256').update(process.env.BOT_TOKEN).digest();
  const check = Object.keys(d).sort().map(k => `${k}=${d[k]}`).join('\n');
  const calc = crypto.createHmac('sha256', secret).update(check).digest('hex');
  return calc === hash && (Date.now() / 1000 - +d.auth_date) < 86400;
}

app.get('/api/config', (req, res) => res.json({
  bot: process.env.BOT_USERNAME, url: process.env.SITE_URL, google: !!process.env.GOOGLE_CLIENT_ID
}));

app.post('/api/auth/telegram', (req, res) => {
  const d = { ...req.body };
  if (!tgValid(d)) return res.status(400).json({ error: 'bad_hash' });
  setSession(res, upsert('tg_id', String(d.id), d)); res.json({ ok: 1 });
});

/* ---------- Google OAuth ---------- */
app.get('/auth/google', (req, res) => res.redirect(
  `https://accounts.google.com/o/oauth2/v2/auth?client_id=${process.env.GOOGLE_CLIENT_ID}` +
  `&redirect_uri=${process.env.SITE_URL}/auth/google/cb&response_type=code&scope=openid email profile`));

app.get('/auth/google/cb', async (req, res) => {  const t = await (await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: new URLSearchParams({ code: req.query.code, client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: `${process.env.SITE_URL}/auth/google/cb`,
      grant_type: 'authorization_code' })
  })).json();
  const p = await (await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${t.access_token }` } })).json();
  setSession(res, upsert('email', p.email, p));
  res.redirect('/');
});

app.post('/api/logout', (req, res) => { res.clearCookie('sid'); res.json({ ok: 1 }); });

/* ---------- профиль / рейтинг ---------- */
app.get('/api/me', auth, (req, res) => res.json({ ...req.user, level: lvl(req.user.elo) }));
app.get('/api/leaderboard', (req, res) => res.json(
  db.prepare('SELECT username,name,avatar,elo,role,wins,losses FROM users WHERE banned=0 ORDER BY elo DESC LIMIT 100').all()));

/* ---------- матчи и модерация ---------- */
app.get('/api/matches', auth, (req, res) => res.json(db.prepare('SELECT * FROM matches ORDER BY id DESC LIMIT 200').all()));

app.post('/api/match/create', auth, (req, res) => {
  const { t1, t2, map } = req.body;
  const id = db.prepare('INSERT INTO matches(t1,t2,map,created) VALUES(?,?,?,?)')
    .run(t1, t2, map || 'de_dust2', Date.now()).lastInsertRowid;
  res.json({ id });
});

app.post('/api/match/:id/check', auth, need('owner', 'admin', 'mod'), (req, res) => {
  const { s1, s2, winner, note } = req.body;
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'not_found' });
  db.prepare('UPDATE matches SET status="checked",s1=?,s2=?,winner=?,checker=?,note=? WHERE id=?')
    .run(s1, s2, winner, req.user.username || req.user.name, note || '', m.id);

  if (winner) {
    const win = db.prepare('SELECT * FROM users WHERE username=? OR name=?').get(m.t1, m.t1);
    const los = db.prepare('SELECT * FROM users WHERE username=? OR name=?').get(m.t2, m.t2);
    if (win && los) {
      const diff = (los.elo - win.elo) / 20, k = 32;
      const nw = Math.round(win.elo + k * (1 - 1 / (1 + Math.pow(10, diff)))),
            nl = Math.round(los.elo + k * (0 - 1 / (1 + Math.pow(10, -diff))));
      db.prepare('UPDATE users SET elo=?,wins=wins+1 WHERE id=?').run(nw, win.id);
      db.prepare('UPDATE users SET elo=?,losses=losses+1 WHERE id=?').run(nl, los.id);
    }
  }
  res.json({ ok: 1 });
});

app.post('/api/match/:id/deny', auth, need('owner', 'admin', 'mod'), (req, res) => {
  db.prepare('UPDATE matches SET status="denied",note=? WHERE id=?').run(req.body.note || 'cheat', req.params.id);
  res.json({ ok: 1 });
});

/* ---------- управление ролями ---------- */
app.get('/api/users', auth, need('owner', 'admin'), (req, res) => res.json(db.prepare('SELECT * FROM users').all()));

app.post('/api/user/:id/role', auth, need('owner', 'admin'), (req, res) => {
  db.prepare('UPDATE users SET role=? WHERE id=?').run(req.body.role, req.params.id); res.json({ ok: 1 });
});
app.post('/api/user/:id/ban', auth, need('owner', 'admin'), (req, res) => {
  db.prepare('UPDATE users SET banned=1 WHERE id=?').run(req.params.id); res.json({ ok: 1 });
});

app.listen(process.env.PORT || 3000, () => console.log('re FACEIT запущен'));
