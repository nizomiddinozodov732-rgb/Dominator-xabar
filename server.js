'use strict';
/* =====================================================================
 * Xabar — parol bilan kiriladigan xavfsiz umumiy chat
 * Bitta fayl, tartibli bo'limlarga ajratilgan:
 *   1. Sozlamalar (.env)          7. Chat API (xabarlar, fayl yuklash, stikerlar)
 *   2. Baza (node:sqlite)         8. Admin API (CRUD)
 *   3. Yordamchi funksiyalar      9. Socket.io (chat, presence, qo'ng'iroq signalizatsiyasi)
 *   4. Express + xavfsizlik      10. Ishga tushirish
 *   5. Autentifikatsiya
 *   6. Fayl yuklash (multer + magic bytes)
 * ===================================================================== */

require('dotenv').config();
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookie = require('cookie');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const { Server } = require('socket.io');

/* ---------------------------------------------------------------------
 * 1. SOZLAMALAR
 * ------------------------------------------------------------------- */
const PORT = parseInt(process.env.PORT || '3000', 10);
const IS_PROD = process.env.NODE_ENV === 'production';
const JWT_SECRET = process.env.JWT_SECRET || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_HOURS = 12;
// Test uchun: LOGIN_RATE_MAX ni oshirish mumkin. Ishlab chiqarishda 10 qoldiring.
const LOGIN_RATE_MAX = parseInt(process.env.LOGIN_RATE_MAX || '10', 10);
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data.db');

if (JWT_SECRET.length < 32) {
  console.error("XATO: .env faylida JWT_SECRET kamida 32 belgidan iborat bo'lishi kerak.");
  process.exit(1);
}

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const STICKER_DIR = path.join(UPLOAD_DIR, 'stickers');
fs.mkdirSync(STICKER_DIR, { recursive: true });

// Ruxsat etilgan fayl turlari (kengaytma -> MIME)
const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf', txt: 'text/plain', zip: 'application/zip',
  // Ofis va boshqa keng tarqalgan hujjatlar (har doim yuklab olish sifatida beriladi)
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
  rtf: 'application/rtf', csv: 'text/csv', json: 'application/json', xml: 'application/xml',
  '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar', gz: 'application/gzip', tar: 'application/x-tar',
};
const VOICE_EXTS = ['webm', 'ogg', 'm4a', 'mp4', 'wav', 'mp3'];
const STICKER_EXTS = ['png', 'webp', 'gif', 'jpg', 'jpeg'];
// MUHIM: istalgan turdagi fayl yuklanishi mumkin. Xavfsizlik shu yerda emas, BERISH tomonida:
// noma'lum turlar .bin bo'lib saqlanadi, hammasi attachment + nosniff + CSP sandbox bilan beriladi.

/* ---------------------------------------------------------------------
 * 2. BAZA (node:sqlite — kompilyatsiya talab qilmaydi)
 * ------------------------------------------------------------------- */
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
CREATE TABLE IF NOT EXISTS passwords (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','user')),
  hash TEXT NOT NULL,
  lookup TEXT NOT NULL UNIQUE,
  expires_at TEXT,
  blocked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  password_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  muted INTEGER NOT NULL DEFAULT 0,
  mute_reason TEXT,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stored_name TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  uploader_session_id INTEGER,
  uploader_name TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stickers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  file_id INTEGER,
  sticker_id INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  edited_at TEXT
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_pw ON sessions(password_id);
CREATE INDEX IF NOT EXISTS idx_messages_id ON messages(id);
`);

const nowIso = () => new Date().toISOString();

/* Sozlamalar (admin panelda ko'rish va o'zgartirish mumkin) */
const SETTING_DEFS = {
  max_file_mb: { def: '50', label: 'Fayl hajmi chegarasi (MB, 1–50)' },
  allowed_exts: { def: '*', label: "Ruxsat etilgan fayl turlari: * (hammasi) yoki vergul bilan, masalan: png,pdf,docx" },
  max_message_len: { def: '4000', label: 'Xabar uzunligi chegarasi (belgi, 100–10000)' },
};
for (const [k, v] of Object.entries(SETTING_DEFS)) {
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(k, v.def);
}
function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : SETTING_DEFS[key].def;
}
const maxFileBytes = () => Math.min(50, Math.max(1, parseInt(getSetting('max_file_mb'), 10) || 50)) * 1024 * 1024;
const maxMessageLen = () => Math.min(10000, Math.max(100, parseInt(getSetting('max_message_len'), 10) || 4000));
// ['*'] = hamma turga ruxsat; aks holda kengaytmalar ro'yxati
const allowedExts = () => {
  const list = getSetting('allowed_exts').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes('*') || !list.length ? ['*'] : list;
};
const extAllowed = (list, ext) => list.includes('*') || list.includes(ext);
// Eski bazadagi standart ro'yxatni yangi standartga (*) o'tkazish
db.prepare("UPDATE settings SET value = '*' WHERE key = 'allowed_exts' AND value LIKE 'jpg,jpeg,png,gif,webp,mp3,%'").run();

/* Audit jurnali: faqat qo'shiladi (INSERT). Tahrirlash/o'chirish endpointi ATAYIN yo'q —
 * jurnal xavfsizlik dalili bo'lgani uchun admin ham uni o'zgartira olmasligi kerak. */
function audit(actor, action, detail, ip) {
  try {
    db.prepare('INSERT INTO audit (ts, actor, action, detail, ip) VALUES (?, ?, ?, ?, ?)')
      .run(nowIso(), String(actor).slice(0, 80), action, detail ? String(detail).slice(0, 300) : null, ip || null);
  } catch (e) { console.error('audit xatosi'); }
}

/* ---------------------------------------------------------------------
 * 3. YORDAMCHI FUNKSIYALAR
 * ------------------------------------------------------------------- */
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Parolning HMAC-SHA256 kaliti: tezkor qidirish uchun (bcrypt hashlarni aylanib chiqmaslik uchun)
const lookupOf = (password) => crypto.createHmac('sha256', JWT_SECRET).update(password).digest('hex');
// Parol topilmasa ham bcrypt solishtiriladi — vaqt farqi orqali parol borligini bilib bo'lmasin
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim();
}
function validName(name) {
  return name.length >= 2 && name.length <= 32 && !/[<>\u0000-\u001f\u007f]/.test(name);
}
function cleanText(raw, max) {
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!t || t.length > max) return null;
  return t;
}
function sanitizeFilename(name) {
  const base = String(name || 'fayl').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim();
  return (base || 'fayl').slice(0, 100);
}
function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}
const randomName = (ext) => crypto.randomBytes(16).toString('hex') + (ext ? '.' + ext : '');
const STORED_RE = /^[a-f0-9]{32}\.[a-z0-9]{2,4}$/;
const safeUnlink = (p) => { try { fs.unlinkSync(p); } catch (e) { /* mavjud emas */ } };
const clientIp = (req) => req.ip || (req.socket && req.socket.remoteAddress) || '';
const intId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

/* ---------------------------------------------------------------------
 * 4. EXPRESS + XAVFSIZLIK
 * ------------------------------------------------------------------- */
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', 1); // Nginx orqasida ishlaganda

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      fontSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      ...(IS_PROD ? { upgradeInsecureRequests: [] } : {}),
    },
  },
  hsts: IS_PROD ? { maxAge: 15552000, includeSubDomains: true } : false,
  crossOriginResourcePolicy: { policy: 'same-origin' },
}));
// Kamera/mikrofon/ekran faqat o'z saytimizga ruxsat
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=()');
  next();
});
app.use(express.json({ limit: '64kb' }));

/* CSRF himoyasi: o'zgartiruvchi so'rovlarda Origin sarlavhasi Host bilan mos kelishi shart */
function originMatchesHost(origin, host) {
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch (e) { return false; }
}
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    if (!originMatchesHost(req.headers.origin, req.headers.host)) {
      return res.status(403).json({ error: "So'rov rad etildi" });
    }
  }
  next();
});
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: true, legacyHeaders: false }));

/* ---------------------------------------------------------------------
 * 5. AUTENTIFIKATSIYA
 * ------------------------------------------------------------------- */
const COOKIE_NAME = 'sid';
const cookieOpts = () => ({
  httpOnly: true, secure: IS_PROD, sameSite: 'strict', path: '/', maxAge: SESSION_HOURS * 3600 * 1000,
});

// Sessiya + parol holatini bazadan tekshiradi (har so'rovda va har socket hodisasida)
function loadAuthBySid(sid) {
  const r = db.prepare(`SELECT s.id AS sid, s.name, s.muted, s.mute_reason, s.revoked, s.created_at,
      p.id AS pid, p.role, p.blocked, p.expires_at, p.label
    FROM sessions s JOIN passwords p ON p.id = s.password_id WHERE s.id = ?`).get(sid);
  if (!r || r.revoked || r.blocked) return null;
  if (r.expires_at && Date.parse(r.expires_at) <= Date.now()) return null;
  if (Date.parse(r.created_at) + SESSION_HOURS * 3600 * 1000 <= Date.now()) return null;
  return { sid: r.sid, name: r.name, role: r.role, pid: r.pid, muted: !!r.muted, muteReason: r.mute_reason || '' };
}
function authFromToken(token) {
  if (!token) return null;
  try {
    const p = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    return loadAuthBySid(intId(p.sid));
  } catch (e) { return null; }
}
function authFromCookieHeader(header) {
  const c = cookie.parse(header || '');
  return authFromToken(c[COOKIE_NAME]);
}
function requireAuth(req, res, next) {
  const a = authFromCookieHeader(req.headers.cookie);
  if (!a) return res.status(401).json({ error: 'Avval tizimga kiring' });
  req.auth = a;
  next();
}
function requireAdmin(req, res, next) {
  if (!req.auth || req.auth.role !== 'admin') return res.status(403).json({ error: 'Ruxsat yo\'q' });
  next();
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: LOGIN_RATE_MAX, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => {
    audit('-', 'login_ratelimit', 'Urinishlar chegarasi oshdi', clientIp(req));
    res.status(429).json({ error: "Juda ko'p urinish. 15 daqiqadan keyin qayta urining" });
  },
});

app.post('/api/login', loginLimiter, wrap(async (req, res) => {
  const ip = clientIp(req);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const rawName = req.body.name;
  const GENERIC = 'Parol noto\'g\'ri yoki muddati tugagan';

  // 1) Avval parol tekshiriladi (rol shu orqali aniqlanadi)
  let row = null;
  if (password && password.length <= 128) {
    row = db.prepare('SELECT * FROM passwords WHERE lookup = ?').get(lookupOf(password));
  }
  const match = await bcrypt.compare(password.slice(0, 128), row ? row.hash : DUMMY_HASH);
  const expired = row && row.expires_at && Date.parse(row.expires_at) <= Date.now();
  if (!row || !match || row.blocked || expired) {
    audit('-', 'login_fail', row ? (row.blocked ? 'bloklangan parol' : expired ? 'muddati tugagan parol' : 'xato') : 'noma\'lum parol', ip);
    return res.status(401).json({ error: GENERIC });
  }

  // 2) Keyin rolga qarab ism talabi
  let name = cleanName(rawName);
  if (row.role === 'admin') {
    if (!name) name = 'Admin';
    else if (!validName(name)) {
      audit('-', 'login_fail', 'admin: yaroqsiz ism', ip);
      return res.status(400).json({ error: "Ism 2–32 belgidan iborat bo'lishi va < > belgilarisiz bo'lishi kerak" });
    }
  } else {
    if (!name) {
      audit('-', 'login_fail', `foydalanuvchi paroli (#${row.id}): ism bo'sh`, ip);
      return res.status(400).json({ error: 'Ismingizni kiriting' }); // sessiya YARATILMAYDI
    }
    if (!validName(name)) {
      audit('-', 'login_fail', `foydalanuvchi paroli (#${row.id}): yaroqsiz ism`, ip);
      return res.status(400).json({ error: "Ism 2–32 belgidan iborat bo'lishi va < > belgilarisiz bo'lishi kerak" });
    }
  }

  const info = db.prepare('INSERT INTO sessions (name, password_id, created_at) VALUES (?, ?, ?)').run(name, row.id, nowIso());
  const sid = Number(info.lastInsertRowid);
  const token = jwt.sign({ sid }, JWT_SECRET, { algorithm: 'HS256', expiresIn: `${SESSION_HOURS}h` });
  res.cookie(COOKIE_NAME, token, cookieOpts());
  audit(name, 'login_ok', `rol=${row.role}, parol #${row.id}, sessiya #${sid}`, ip);
  res.json({ ok: true, role: row.role, name, redirect: row.role === 'admin' ? '/admin' : '/' });
}));

app.post('/api/logout', requireAuth, (req, res) => {
  db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(req.auth.sid);
  audit(req.auth.name, 'logout', `sessiya #${req.auth.sid}`, clientIp(req));
  res.clearCookie(COOKIE_NAME, { ...cookieOpts(), maxAge: undefined });
  kickSessions([req.auth.sid], null);
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  const a = req.auth;
  res.json({ sid: a.sid, name: a.name, role: a.role, muted: a.muted, muteReason: a.muteReason });
});

<<<<<<< HEAD
app.get('/api/config', requireAuth, (req, res) => {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URL) {
    iceServers.push({ urls: process.env.TURN_URL, username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });
  }
  res.json({ iceServers, maxFileMb: maxFileBytes() / 1048576, maxMessageLen: maxMessageLen(), allowedExts: allowedExts() });
});
=======
/* ICE serverlar: STUN + TURN. TURN'ni uch yo'ldan biri bilan ulash mumkin:
 *  1) METERED_DOMAIN + METERED_API_KEY (metered.ca: har so'rovda vaqtinchalik login/parol olinadi)
 *  2) TURN_URL (vergul bilan bir nechta) + TURN_USER + TURN_PASS (o'zingizning coturn'ingiz yoki boshqa provayder)
 * Render kabi platformalarda UDP portlar yo'q, shuning uchun coturn'ni shu yerda emas, alohida joyda ishlating. */
let meteredCache = { at: 0, servers: [] };
async function getIceServers() {
  const ice = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  if (process.env.METERED_DOMAIN && process.env.METERED_API_KEY) {
    if (Date.now() - meteredCache.at > 30 * 60 * 1000) {
      try {
        const r = await fetch(`https://${process.env.METERED_DOMAIN}/api/v1/turn/credentials?apiKey=${encodeURIComponent(process.env.METERED_API_KEY)}`, { signal: AbortSignal.timeout(5000) });
        if (r.ok) { const list = await r.json(); if (Array.isArray(list) && list.length) meteredCache = { at: Date.now(), servers: list }; }
        else console.error('Metered TURN: javob', r.status);
      } catch (e) { console.error('Metered TURN olinmadi:', e.message); }
    }
    ice.push(...meteredCache.servers);
  }
  if (process.env.TURN_URL) {
    const urls = process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean);
    ice.push({ urls, username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });
  }
  return ice;
}

app.get('/api/config', requireAuth, wrap(async (req, res) => {
  const iceServers = await getIceServers();
  const hasTurn = iceServers.some((s) => [].concat(s.urls).some((u) => /^turns?:/i.test(u)));
  res.json({ iceServers, hasTurn, maxFileMb: maxFileBytes() / 1048576, maxMessageLen: maxMessageLen(), allowedExts: allowedExts() });
}));
>>>>>>> ba8bd78 (Xabar chat)

/* ---------------------------------------------------------------------
 * 6. FAYL YUKLASH (multer + magic bytes tekshiruvi)
 * ------------------------------------------------------------------- */
// Fayl ichidagi birinchi baytlar kengaytmaga mos kelishini tekshiradi
function magicOk(ext, buf) {
  const startsWith = (...b) => b.every((v, i) => buf[i] === v);
  const ascii = (off, s) => buf.length >= off + s.length && buf.toString('latin1', off, off + s.length) === s;
  switch (ext) {
    case 'jpg': case 'jpeg': return startsWith(0xff, 0xd8, 0xff);
    case 'png': return startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case 'gif': return ascii(0, 'GIF87a') || ascii(0, 'GIF89a');
    case 'webp': return ascii(0, 'RIFF') && ascii(8, 'WEBP');
    case 'wav': return ascii(0, 'RIFF') && ascii(8, 'WAVE');
    case 'mp3': return ascii(0, 'ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
    case 'ogg': return ascii(0, 'OggS');
    case 'm4a': case 'mp4': return ascii(4, 'ftyp');
    case 'webm': return startsWith(0x1a, 0x45, 0xdf, 0xa3);
    case 'pdf': return ascii(0, '%PDF-');
    case 'zip': return startsWith(0x50, 0x4b, 0x03, 0x04) || startsWith(0x50, 0x4b, 0x05, 0x06);
    case 'txt': return !buf.includes(0x00); // matn faylida NUL bayt bo'lmaydi
    default: return true; // noma'lum/ofis turlari: magic bytes tekshirilmaydi (faqat yuklab olish sifatida beriladi)
  }
}
function readHead(file, n = 4096) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const read = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, read);
  } finally { fs.closeSync(fd); }
}

/* Multer'ni bitta so'rov uchun ishga tushiradi. Vaqtinchalik nom tasodifiy; haqiqiy nom tekshiruvdan keyin beriladi. */
function runUpload(req, res, { field, maxBytes, exts, dir }) {
  const upload = multer({
    storage: multer.diskStorage({
      destination: (r, f, cb) => cb(null, dir),
      filename: (r, f, cb) => cb(null, randomName('tmp')),
    }),
    limits: { fileSize: maxBytes, files: 1, fields: 6, fieldSize: 4096, parts: 10 },
    fileFilter: (r, file, cb) => {
      const original = file.originalname || '';
      const ext = extOf(original);
      if (!extAllowed(exts, ext)) return cb(new HttpError(400, 'Bu fayl turiga ruxsat yo\'q'));
      cb(null, true);
    },
  }).single(field);
  return new Promise((resolve, reject) => {
    upload(req, res, (err) => {
      if (err) {
        if (req.file) safeUnlink(req.file.path);
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') return reject(new HttpError(413, `Fayl hajmi ${Math.round(maxBytes / 1048576 * 10) / 10} MB dan oshmasligi kerak`));
          return reject(new HttpError(400, 'Yuklashda xatolik'));
        }
        return reject(err instanceof HttpError ? err : new HttpError(400, 'Yuklashda xatolik'));
      }
      if (!req.file) return reject(new HttpError(400, 'Fayl tanlanmagan'));
      resolve(req.file);
    });
  });
}

/* Yuklangan vaqtinchalik faylni tekshirib, tasodifiy nom bilan yakuniy joyga ko'chiradi */
function finalizeUpload(file, dir, extsAllowed) {
  const ext = extOf(file.originalname);
  const known = !!MIME_BY_EXT[ext];
  // Ma'lum turlar (rasm, audio, pdf...) ichki baytlari bilan tekshiriladi; noma'lum turlar .bin bo'lib saqlanadi
  if (!extAllowed(extsAllowed, ext) || (known && !magicOk(ext, readHead(file.path)))) {
    safeUnlink(file.path);
    throw new HttpError(400, 'Fayl ichidagi ma\'lumot kengaytmaga mos kelmaydi. Fayl rad etildi');
  }
  const stored = randomName(known ? ext : 'bin');
  fs.renameSync(file.path, path.join(dir, stored));
  return { stored, ext, mime: known ? MIME_BY_EXT[ext] : 'application/octet-stream', size: file.size, original: sanitizeFilename(file.originalname) };
}

function insertFileRow(info, auth) {
  const r = db.prepare(`INSERT INTO files (stored_name, original_name, mime, size, uploader_session_id, uploader_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(info.stored, info.original, info.mime, info.size, auth.sid, auth.name, nowIso());
  return Number(r.lastInsertRowid);
}
function deleteFileById(id) {
  const f = db.prepare('SELECT * FROM files WHERE id = ?').get(id);
  if (!f) return false;
  safeUnlink(path.join(UPLOAD_DIR, f.stored_name));
  db.prepare('DELETE FROM files WHERE id = ?').run(id);
  return true;
}

/* Yuklangan fayllarni faqat kirgan foydalanuvchilarga berish */
function sendUpload(dir, req, res) {
  const name = req.params.name;
  if (!STORED_RE.test(name)) return res.status(404).end();
  const full = path.join(dir, name);
  if (!fs.existsSync(full)) return res.status(404).end();
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  const ext = extOf(name);
  const servedMime = MIME_BY_EXT[ext] || 'application/octet-stream';
  res.type(servedMime);
  // Rasm/audio/video bevosita ko'rsatiladi, qolganlari (pdf, txt, zip) yuklab olinadi
  if (!/^(image|audio|video)\//.test(servedMime)) {
    const orig = db.prepare('SELECT original_name FROM files WHERE stored_name = ?').get(name);
    const fname = sanitizeFilename(orig ? orig.original_name : name);
    res.setHeader('Content-Disposition', `attachment; filename="${fname.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(fname)}`);
  }
  res.sendFile(name, { root: dir, dotfiles: 'deny' }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
}
app.get('/uploads/stickers/:name', requireAuth, (req, res) => sendUpload(STICKER_DIR, req, res));
app.get('/uploads/:name', requireAuth, (req, res) => sendUpload(UPLOAD_DIR, req, res));

/* ---------------------------------------------------------------------
 * 7. CHAT API: xabarlar, fayl yuklash, stikerlar
 * ------------------------------------------------------------------- */
const MSG_SELECT = `SELECT m.id, m.session_id AS sid, m.name, m.kind, m.text, m.deleted, m.created_at, m.edited_at,
    m.file_id, m.sticker_id,
    f.id AS fid, f.stored_name AS fstored, f.original_name AS fname, f.mime AS fmime, f.size AS fsize,
    st.id AS stid, st.name AS stname, st.stored_name AS ststored
  FROM messages m LEFT JOIN files f ON f.id = m.file_id LEFT JOIN stickers st ON st.id = m.sticker_id`;

function serializeMessage(r) {
  if (r.deleted) {
    return { id: r.id, sid: r.sid, name: r.name, kind: r.kind, text: '', deleted: true, created_at: r.created_at, file: null, sticker: null };
  }
  let file = null;
  if (r.file_id) file = r.fid ? { id: r.fid, url: '/uploads/' + r.fstored, name: r.fname, mime: r.fmime, size: r.fsize } : { missing: true };
  let sticker = null;
  if (r.sticker_id) sticker = r.stid ? { id: r.stid, url: '/uploads/stickers/' + r.ststored, name: r.stname } : { missing: true };
  return { id: r.id, sid: r.sid, name: r.name, kind: r.kind, text: r.text, deleted: false, created_at: r.created_at, edited_at: r.edited_at, file, sticker };
}
const messageById = (id) => { const r = db.prepare(MSG_SELECT + ' WHERE m.id = ?').get(id); return r ? serializeMessage(r) : null; };

function assertCanWrite(auth) {
  if (auth.muted) throw new HttpError(403, 'Siz ovozsiz qilingansiz' + (auth.muteReason ? ': ' + auth.muteReason : ''));
}

/* Yangi xabar yaratish (socket, fayl yuklash va admin panel uchun umumiy) */
function createMessage(auth, { kind, text = '', fileId = null, stickerId = null }) {
  const r = db.prepare('INSERT INTO messages (session_id, name, kind, text, file_id, sticker_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(auth.sid, auth.name, kind, text, fileId, stickerId, nowIso());
  const msg = messageById(Number(r.lastInsertRowid));
  io.emit('message:new', msg);
  return msg;
}

/* Xabarni (va biriktirilgan faylni) o'chirish. Qatorda "o'chirilgan" belgisi qoladi. */
function removeMessage(id) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!m || m.deleted) return false;
  if (m.file_id) deleteFileById(m.file_id);
  db.prepare("UPDATE messages SET deleted = 1, text = '', file_id = NULL, sticker_id = NULL WHERE id = ?").run(id);
  io.emit('message:deleted', { id });
  return true;
}

app.get('/api/messages', requireAuth, (req, res) => {
  const limit = 50;
  const before = intId(req.query.before);
  const rows = before
    ? db.prepare(MSG_SELECT + ' WHERE m.id < ? ORDER BY m.id DESC LIMIT ?').all(before, limit + 1)
    : db.prepare(MSG_SELECT + ' ORDER BY m.id DESC LIMIT ?').all(limit + 1);
  const hasMore = rows.length > limit;
  res.json({ hasMore, messages: rows.slice(0, limit).reverse().map(serializeMessage) });
});

app.get('/api/stickers', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT id, name, stored_name FROM stickers ORDER BY id DESC').all();
  res.json({ stickers: rows.map((s) => ({ id: s.id, name: s.name, url: '/uploads/stickers/' + s.stored_name })) });
});

const uploadLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

app.post('/api/upload', requireAuth, uploadLimiter, wrap(async (req, res) => {
  assertCanWrite(req.auth);
  const voice = req.query.kind === 'voice';
  const exts = voice ? VOICE_EXTS.filter((e) => extAllowed(allowedExts(), e)) : allowedExts();
  const file = await runUpload(req, res, { field: 'file', maxBytes: maxFileBytes(), exts, dir: UPLOAD_DIR });
  const caption = voice ? '' : (cleanText(req.body && req.body.caption, 500) || '');
  const info = finalizeUpload(file, UPLOAD_DIR, exts);
  const fileId = insertFileRow(info, req.auth);
  const msg = createMessage(req.auth, { kind: voice ? 'voice' : 'file', text: caption, fileId });
  res.json({ ok: true, message: msg });
}));

/* ---------------------------------------------------------------------
 * 8. ADMIN API
 * ------------------------------------------------------------------- */
const admin = express.Router();
admin.use(requireAuth, requireAdmin);
app.use('/api/admin', admin);

/* --- Statistika --- */
admin.get('/stats', (req, res) => {
  const one = (sql) => db.prepare(sql).get();
  res.json({
    online: onlineSessions.size,
    messages: one('SELECT COUNT(*) AS n FROM messages WHERE deleted = 0').n,
    files: one('SELECT COUNT(*) AS n FROM files').n,
    filesBytes: one('SELECT COALESCE(SUM(size),0) AS n FROM files').n,
    stickers: one('SELECT COUNT(*) AS n FROM stickers').n,
    passwords: one('SELECT COUNT(*) AS n FROM passwords').n,
  });
});

/* --- Foydalanuvchilar (onlayn sessiyalar): FAQAT block/unblock, kick, mute/unmute.
 *     Yaratish, tahrirlash va o'chirish endpointlari ATAYIN yo'q. --- */
function sessionRow(id) {
  return db.prepare(`SELECT s.id, s.name, s.password_id AS pid, s.muted FROM sessions s WHERE s.id = ?`).get(id);
}
admin.get('/users', (req, res) => {
  const since = new Date(Date.now() - SESSION_HOURS * 3600 * 1000).toISOString();
  const rows = db.prepare(`SELECT s.id, s.name, s.muted, s.mute_reason, s.revoked, s.created_at,
      p.id AS pid, p.label, p.role, p.blocked
    FROM sessions s LEFT JOIN passwords p ON p.id = s.password_id
    WHERE s.created_at > ? AND (s.revoked = 0 OR p.blocked = 1) ORDER BY s.id DESC LIMIT 200`).all(since);
  res.json({
    users: rows.map((r) => ({
      sid: r.id, name: r.name, role: r.role, passwordLabel: r.label, passwordId: r.pid,
      online: onlineSessions.has(r.id), muted: !!r.muted, muteReason: r.mute_reason || '',
      blocked: !!r.blocked, createdAt: r.created_at, self: r.id === req.auth.sid,
    })),
  });
});
function targetSession(req) {
  const id = intId(req.params.sid);
  const s = id && sessionRow(id);
  if (!s) throw new HttpError(404, 'Foydalanuvchi topilmadi');
  return s;
}
admin.post('/users/:sid/block', (req, res) => {
  const s = targetSession(req);
  if (s.pid === req.auth.pid) throw new HttpError(400, "O'zingiz kirgan parolni bloklab bo'lmaydi");
  db.prepare('UPDATE passwords SET blocked = 1 WHERE id = ?').run(s.pid);
  killPasswordSessions(s.pid, 'Parolingiz bloklandi');
  audit(req.auth.name, 'user_block', `${s.name} (sessiya #${s.id}, parol #${s.pid})`, clientIp(req));
  res.json({ ok: true });
});
admin.post('/users/:sid/unblock', (req, res) => {
  const s = targetSession(req);
  db.prepare('UPDATE passwords SET blocked = 0 WHERE id = ?').run(s.pid);
  audit(req.auth.name, 'user_unblock', `${s.name} (parol #${s.pid})`, clientIp(req));
  res.json({ ok: true });
});
admin.post('/users/:sid/kick', (req, res) => {
  const s = targetSession(req);
  if (s.id === req.auth.sid) throw new HttpError(400, "O'zingizni chiqarib yubora olmaysiz");
  db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(s.id);
  kickSessions([s.id], 'Admin sizni chatdan chiqarib yubordi');
  audit(req.auth.name, 'user_kick', `${s.name} (sessiya #${s.id})`, clientIp(req));
  res.json({ ok: true });
});
admin.post('/users/:sid/mute', (req, res) => {
  const s = targetSession(req);
  if (s.id === req.auth.sid) throw new HttpError(400, "O'zingizni ovozsiz qila olmaysiz");
  const reason = cleanText(req.body && req.body.reason, 120) || '';
  db.prepare('UPDATE sessions SET muted = 1, mute_reason = ? WHERE id = ?').run(reason, s.id);
  io.in('s:' + s.id).emit('muted', { muted: true, reason });
  broadcastPresence();
  audit(req.auth.name, 'user_mute', `${s.name} (sessiya #${s.id})${reason ? ': ' + reason : ''}`, clientIp(req));
  res.json({ ok: true });
});
admin.post('/users/:sid/unmute', (req, res) => {
  const s = targetSession(req);
  db.prepare("UPDATE sessions SET muted = 0, mute_reason = '' WHERE id = ?").run(s.id);
  io.in('s:' + s.id).emit('muted', { muted: false, reason: '' });
  broadcastPresence();
  audit(req.auth.name, 'user_unmute', `${s.name} (sessiya #${s.id})`, clientIp(req));
  res.json({ ok: true });
});

/* --- Parollar: to'liq CRUD --- */
const activeAdminCount = (excludeId = 0) => db.prepare(
  "SELECT COUNT(*) AS n FROM passwords WHERE role = 'admin' AND blocked = 0 AND id != ? AND (expires_at IS NULL OR expires_at > ?)"
).get(excludeId, nowIso()).n;

function parseExpiry(v) {
  if (v === null || v === undefined || v === '') return null;
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new HttpError(400, "Amal qilish muddati noto'g'ri");
  return new Date(t).toISOString();
}
function validLabel(v) {
  const t = cleanName(v);
  if (!t || t.length > 80 || /[<>]/.test(t)) throw new HttpError(400, "Izoh 1–80 belgi bo'lishi va < > belgilarisiz bo'lishi kerak");
  return t;
}
function validPassword(pw, role) {
  const min = role === 'admin' ? 12 : 8;
  if (typeof pw !== 'string' || pw.length < min || pw.length > 128) {
    throw new HttpError(400, `Parol ${role === 'admin' ? 'admin uchun kamida 12' : 'kamida 8'} belgi bo'lishi kerak`);
  }
}
const validRole = (r) => { if (r !== 'admin' && r !== 'user') throw new HttpError(400, "Rol noto'g'ri"); return r; };

function passwordView(p) {
  const online = [];
  for (const [sid, o] of onlineSessions) if (o.pid === p.id) online.push({ sid, name: o.name });
  const expired = !!(p.expires_at && Date.parse(p.expires_at) <= Date.now());
  return {
    id: p.id, label: p.label, role: p.role, expiresAt: p.expires_at, blocked: !!p.blocked, expired,
    status: p.blocked ? 'bloklangan' : expired ? 'muddati tugagan' : 'faol', createdAt: p.created_at,
    online,
  };
}
admin.get('/passwords', (req, res) => {
  const rows = db.prepare('SELECT * FROM passwords ORDER BY id DESC').all();
  res.json({ passwords: rows.map((p) => ({ ...passwordView(p), self: p.id === req.auth.pid })) });
});
admin.post('/passwords', wrap(async (req, res) => {
  const b = req.body || {};
  const label = validLabel(b.label);
  const role = validRole(b.role);
  validPassword(b.password, role);
  const expires = parseExpiry(b.expiresAt);
  if (expires && Date.parse(expires) <= Date.now()) throw new HttpError(400, "Amal qilish muddati kelajakda bo'lishi kerak");
  const lookup = lookupOf(b.password);
  if (db.prepare('SELECT 1 FROM passwords WHERE lookup = ?').get(lookup)) throw new HttpError(409, 'Bu parol band');
  const hash = await bcrypt.hash(b.password, 10);
  const r = db.prepare('INSERT INTO passwords (label, role, hash, lookup, expires_at, blocked, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
    .run(label, role, hash, lookup, expires, nowIso());
  audit(req.auth.name, 'password_create', `#${r.lastInsertRowid} "${label}" rol=${role}`, clientIp(req));
  res.status(201).json({ ok: true, id: Number(r.lastInsertRowid) });
}));
admin.put('/passwords/:id', wrap(async (req, res) => {
  const id = intId(req.params.id);
  const p = id && db.prepare('SELECT * FROM passwords WHERE id = ?').get(id);
  if (!p) throw new HttpError(404, 'Parol topilmadi');
  const b = req.body || {};
  const isSelf = p.id === req.auth.pid;
  let { label, role, expires_at: expires, blocked, hash, lookup } = p;
  let revoke = false;

  if (b.label !== undefined) label = validLabel(b.label);
  if (b.expiresAt !== undefined) {
    expires = parseExpiry(b.expiresAt);
    if (isSelf && expires && Date.parse(expires) <= Date.now()) throw new HttpError(400, "O'zingiz kirgan parolni muddati o'tgan qilib bo'lmaydi");
  }
  if (b.role !== undefined && b.role !== p.role) {
    role = validRole(b.role);
    if (isSelf) throw new HttpError(400, "O'zingiz kirgan parolning rolini o'zgartirib bo'lmaydi");
    if (role === 'admin' && b.password === undefined) throw new HttpError(400, 'Admin roliga o\'tkazishda yangi parol bering (kamida 12 belgi)');
    revoke = true;
  }
  if (b.password !== undefined) {
    validPassword(b.password, role);
    const nl = lookupOf(b.password);
    const clash = db.prepare('SELECT id FROM passwords WHERE lookup = ? AND id != ?').get(nl, p.id);
    if (clash) throw new HttpError(409, 'Bu parol band');
    lookup = nl; hash = await bcrypt.hash(b.password, 10);
    revoke = true;
  }
  if (b.blocked !== undefined) {
    blocked = b.blocked ? 1 : 0;
    if (blocked && !p.blocked) { if (isSelf) throw new HttpError(400, "O'zingiz kirgan parolni bloklab bo'lmaydi"); revoke = true; }
  }
  // Oxirgi faol admin parolini yo'qotib bo'lmaydi (rol pasaytirish, bloklash, muddat tugatish)
  const staysAdmin = role === 'admin' && !blocked && (!expires || Date.parse(expires) > Date.now());
  if (p.role === 'admin' && !staysAdmin && activeAdminCount(p.id) === 0) throw new HttpError(400, "Oxirgi admin parolini o'zgartirib bo'lmaydi");

  db.prepare('UPDATE passwords SET label = ?, role = ?, expires_at = ?, blocked = ?, hash = ?, lookup = ? WHERE id = ?')
    .run(label, role, expires, blocked, hash, lookup, p.id);
  if (revoke) killPasswordSessions(p.id, "Parol o'zgartirildi. Qayta kiring");
  audit(req.auth.name, 'password_update', `#${p.id} "${label}"${b.password !== undefined ? ' (parol almashtirildi)' : ''}`, clientIp(req));
  res.json({ ok: true });
}));
admin.delete('/passwords/:id', (req, res) => {
  const id = intId(req.params.id);
  const p = id && db.prepare('SELECT * FROM passwords WHERE id = ?').get(id);
  if (!p) throw new HttpError(404, 'Parol topilmadi');
  if (p.id === req.auth.pid) throw new HttpError(400, "O'zingiz kirgan parolni o'chirib bo'lmaydi");
  if (p.role === 'admin' && activeAdminCount(p.id) === 0) throw new HttpError(400, "Oxirgi admin parolini o'chirib bo'lmaydi");
  killPasswordSessions(p.id, "Parolingiz o'chirildi");
  db.prepare('DELETE FROM passwords WHERE id = ?').run(p.id);
  audit(req.auth.name, 'password_delete', `#${p.id} "${p.label}"`, clientIp(req));
  res.json({ ok: true });
});

/* --- Rol parollari: admin o'z parolini almashtiradi va hamma oddiy foydalanuvchilar uchun BITTA umumiy parol belgilaydi.
 *     Umumiy parol oddiy parol qatori sifatida saqlanadi (Parollar bo'limida ham ko'rinadi); ID si settings jadvalida. --- */
const SHARED_KEY = 'shared_user_pw_id';
function sharedUserRow() {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(SHARED_KEY);
  return r ? db.prepare("SELECT * FROM passwords WHERE id = ? AND role = 'user'").get(Number(r.value)) : null;
}
admin.get('/role-passwords', (req, res) => {
  const a = db.prepare('SELECT * FROM passwords WHERE id = ?').get(req.auth.pid);
  const u = sharedUserRow();
  res.json({
    admin: { id: a.id, label: a.label },
    user: u ? { id: u.id, label: u.label, blocked: !!u.blocked, expiresAt: u.expires_at, createdAt: u.created_at } : null,
  });
});
admin.put('/role-passwords/:role', wrap(async (req, res) => {
  const role = req.params.role;
  if (role !== 'admin' && role !== 'user') throw new HttpError(404, 'Topilmadi');
  const pw = req.body && req.body.password;
  validPassword(pw, role);
  const lookup = lookupOf(pw);
  const target = role === 'admin' ? db.prepare('SELECT * FROM passwords WHERE id = ?').get(req.auth.pid) : sharedUserRow();
  const clash = db.prepare('SELECT id FROM passwords WHERE lookup = ? AND id != ?').get(lookup, target ? target.id : 0);
  if (clash) throw new HttpError(409, 'Bu parol band');
  const hash = await bcrypt.hash(pw, 10);
  if (role === 'admin') {
    db.prepare('UPDATE passwords SET hash = ?, lookup = ? WHERE id = ?').run(hash, lookup, target.id);
    audit(req.auth.name, 'role_password_admin', `admin paroli almashtirildi (#${target.id})`, clientIp(req));
    killPasswordSessions(target.id, "Admin paroli o'zgartirildi. Qayta kiring"); // o'zingiz ham chiqasiz
  } else if (target) {
    db.prepare('UPDATE passwords SET hash = ?, lookup = ?, blocked = 0, expires_at = NULL WHERE id = ?').run(hash, lookup, target.id);
    killPasswordSessions(target.id, "Umumiy parol o'zgartirildi. Yangi parol bilan qayta kiring");
    audit(req.auth.name, 'role_password_user', `umumiy parol almashtirildi (#${target.id})`, clientIp(req));
  } else {
    const r = db.prepare("INSERT INTO passwords (label, role, hash, lookup, expires_at, blocked, created_at) VALUES (?, 'user', ?, ?, NULL, 0, ?)")
      .run('Umumiy parol (barcha foydalanuvchilar)', hash, lookup, nowIso());
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(SHARED_KEY, String(r.lastInsertRowid));
    audit(req.auth.name, 'role_password_user', `umumiy parol yaratildi (#${r.lastInsertRowid})`, clientIp(req));
  }
  res.json({ ok: true, relogin: role === 'admin' });
}));

/* --- Xabarlar: to'liq CRUD --- */
admin.get('/messages', (req, res) => {
  const before = intId(req.query.before);
  const rows = before
    ? db.prepare(MSG_SELECT + ' WHERE m.id < ? ORDER BY m.id DESC LIMIT 50').all(before)
    : db.prepare(MSG_SELECT + ' ORDER BY m.id DESC LIMIT 50').all();
  res.json({ messages: rows.map((r) => ({ ...serializeMessage(r), text: r.deleted ? '' : r.text })) });
});
admin.post('/messages', (req, res) => {
  const text = cleanText(req.body && req.body.text, maxMessageLen());
  if (!text) throw new HttpError(400, `Xabar matni 1–${maxMessageLen()} belgi bo'lishi kerak`);
  const msg = createMessage(req.auth, { kind: 'text', text });
  audit(req.auth.name, 'message_create', `#${msg.id}`, clientIp(req));
  res.status(201).json({ ok: true, message: msg });
});
admin.put('/messages/:id', (req, res) => {
  const id = intId(req.params.id);
  const m = id && db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!m || m.deleted) throw new HttpError(404, 'Xabar topilmadi');
  const text = cleanText(req.body && req.body.text, maxMessageLen());
  if (!text) throw new HttpError(400, `Xabar matni 1–${maxMessageLen()} belgi bo'lishi kerak`);
  db.prepare('UPDATE messages SET text = ?, edited_at = ? WHERE id = ?').run(text, nowIso(), id);
  io.emit('message:updated', messageById(id));
  audit(req.auth.name, 'message_update', `#${id}`, clientIp(req));
  res.json({ ok: true });
});
admin.delete('/messages/:id', (req, res) => {
  const id = intId(req.params.id);
  if (!id || !removeMessage(id)) throw new HttpError(404, 'Xabar topilmadi');
  audit(req.auth.name, 'message_delete', `#${id}`, clientIp(req));
  res.json({ ok: true });
});

/* --- Stikerlar: to'liq CRUD (png/webp/gif/jpg, 1 MB gacha) --- */
const stickerUpload = (req, res) => runUpload(req, res, { field: 'image', maxBytes: 1024 * 1024, exts: STICKER_EXTS, dir: STICKER_DIR });
admin.get('/stickers', (req, res) => {
  const rows = db.prepare('SELECT * FROM stickers ORDER BY id DESC').all();
  res.json({ stickers: rows.map((s) => ({ id: s.id, name: s.name, url: '/uploads/stickers/' + s.stored_name, createdAt: s.created_at })) });
});
admin.post('/stickers', wrap(async (req, res) => {
  const file = await stickerUpload(req, res);
  let name;
  try { name = validLabel(req.body && req.body.name); } catch (e) { safeUnlink(file.path); throw e; }
  const info = finalizeUpload(file, STICKER_DIR, STICKER_EXTS);
  const r = db.prepare('INSERT INTO stickers (name, stored_name, created_at) VALUES (?, ?, ?)').run(name, info.stored, nowIso());
  audit(req.auth.name, 'sticker_create', `#${r.lastInsertRowid} "${name}"`, clientIp(req));
  res.status(201).json({ ok: true, id: Number(r.lastInsertRowid) });
}));
admin.put('/stickers/:id', (req, res) => {
  const id = intId(req.params.id);
  const s = id && db.prepare('SELECT * FROM stickers WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Stiker topilmadi');
  const name = validLabel(req.body && req.body.name);
  db.prepare('UPDATE stickers SET name = ? WHERE id = ?').run(name, id);
  audit(req.auth.name, 'sticker_update', `#${id} "${name}"`, clientIp(req));
  res.json({ ok: true });
});
admin.post('/stickers/:id/image', wrap(async (req, res) => {
  const id = intId(req.params.id);
  const s = id && db.prepare('SELECT * FROM stickers WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Stiker topilmadi');
  const file = await stickerUpload(req, res);
  const info = finalizeUpload(file, STICKER_DIR, STICKER_EXTS);
  safeUnlink(path.join(STICKER_DIR, s.stored_name));
  db.prepare('UPDATE stickers SET stored_name = ? WHERE id = ?').run(info.stored, id);
  audit(req.auth.name, 'sticker_image_replace', `#${id}`, clientIp(req));
  res.json({ ok: true });
}));
admin.delete('/stickers/:id', (req, res) => {
  const id = intId(req.params.id);
  const s = id && db.prepare('SELECT * FROM stickers WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Stiker topilmadi');
  safeUnlink(path.join(STICKER_DIR, s.stored_name));
  db.prepare('DELETE FROM stickers WHERE id = ?').run(id);
  audit(req.auth.name, 'sticker_delete', `#${id} "${s.name}"`, clientIp(req));
  res.json({ ok: true });
});

/* --- Yuklangan fayllar: to'liq CRUD --- */
admin.get('/files', (req, res) => {
  const rows = db.prepare(`SELECT f.*, (SELECT m.id FROM messages m WHERE m.file_id = f.id LIMIT 1) AS message_id
    FROM files f ORDER BY f.id DESC LIMIT 300`).all();
  res.json({ files: rows.map((f) => ({
    id: f.id, name: f.original_name, mime: f.mime, size: f.size, uploader: f.uploader_name,
    createdAt: f.created_at, url: '/uploads/' + f.stored_name, messageId: f.message_id || null,
  })) });
});
admin.post('/files', wrap(async (req, res) => {
  const exts = allowedExts();
  const file = await runUpload(req, res, { field: 'file', maxBytes: maxFileBytes(), exts, dir: UPLOAD_DIR });
  const info = finalizeUpload(file, UPLOAD_DIR, exts);
  const id = insertFileRow(info, req.auth);
  audit(req.auth.name, 'file_create', `#${id} "${info.original}"`, clientIp(req));
  res.status(201).json({ ok: true, id });
}));
admin.put('/files/:id', (req, res) => {
  const id = intId(req.params.id);
  const f = id && db.prepare('SELECT * FROM files WHERE id = ?').get(id);
  if (!f) throw new HttpError(404, 'Fayl topilmadi');
  const name = sanitizeFilename(req.body && req.body.name);
  if (!req.body || typeof req.body.name !== 'string' || !req.body.name.trim()) throw new HttpError(400, 'Fayl nomi kerak');
  // Kengaytma o'zgarmasligi kerak (turi magic bytes bilan tasdiqlangan)
  if (extOf(name) !== extOf(f.original_name)) throw new HttpError(400, "Fayl kengaytmasini o'zgartirib bo'lmaydi");
  db.prepare('UPDATE files SET original_name = ? WHERE id = ?').run(name, id);
  audit(req.auth.name, 'file_update', `#${id} "${name}"`, clientIp(req));
  res.json({ ok: true });
});
admin.post('/files/:id/replace', wrap(async (req, res) => {
  const id = intId(req.params.id);
  const f = id && db.prepare('SELECT * FROM files WHERE id = ?').get(id);
  if (!f) throw new HttpError(404, 'Fayl topilmadi');
  const exts = allowedExts();
  const file = await runUpload(req, res, { field: 'file', maxBytes: maxFileBytes(), exts, dir: UPLOAD_DIR });
  const info = finalizeUpload(file, UPLOAD_DIR, exts);
  safeUnlink(path.join(UPLOAD_DIR, f.stored_name));
  db.prepare('UPDATE files SET stored_name = ?, original_name = ?, mime = ?, size = ? WHERE id = ?')
    .run(info.stored, info.original, info.mime, info.size, id);
  const m = db.prepare('SELECT id FROM messages WHERE file_id = ?').get(id);
  if (m) io.emit('message:updated', messageById(m.id));
  audit(req.auth.name, 'file_replace', `#${id} "${info.original}"`, clientIp(req));
  res.json({ ok: true });
}));
admin.delete('/files/:id', (req, res) => {
  const id = intId(req.params.id);
  if (!id || !db.prepare('SELECT 1 FROM files WHERE id = ?').get(id)) throw new HttpError(404, 'Fayl topilmadi');
  const m = db.prepare('SELECT id FROM messages WHERE file_id = ?').get(id);
  deleteFileById(id);
  if (m) io.emit('message:updated', messageById(m.id));
  audit(req.auth.name, 'file_delete', `#${id}`, clientIp(req));
  res.json({ ok: true });
});

/* --- Sozlamalar: ko'rish va o'zgartirish --- */
admin.get('/settings', (req, res) => {
  res.json({ settings: Object.entries(SETTING_DEFS).map(([key, d]) => ({ key, label: d.label, value: getSetting(key),  })) });
});
admin.put('/settings/:key', (req, res) => {
  const key = req.params.key;
  if (!SETTING_DEFS[key]) throw new HttpError(404, 'Sozlama topilmadi');
  let v = req.body && req.body.value;
  if (key === 'max_file_mb') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 50) throw new HttpError(400, "Qiymat 1–50 oralig'ida bo'lishi kerak");
    v = String(n);
  } else if (key === 'max_message_len') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 100 || n > 10000) throw new HttpError(400, "Qiymat 100–10000 oralig'ida bo'lishi kerak");
    v = String(n);
  } else if (key === 'allowed_exts') {
    const list = (Array.isArray(v) ? v : String(v || '').split(',')).map((s) => String(s).trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
    if (!list.length || list.some((e) => e !== '*' && !/^[a-z0-9]{1,10}$/.test(e))) throw new HttpError(400, "Kengaytmalar noto'g'ri. * yoki vergul bilan: png,pdf,docx");
    v = list.includes('*') ? '*' : [...new Set(list)].join(',');
  }
  db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(v, key);
  audit(req.auth.name, 'setting_update', `${key}=${v}`, clientIp(req));
  res.json({ ok: true });
});

/* --- Audit jurnali: FAQAT o'qiladi (Read). Yagona istisno: tahrirlash/o'chirish yo'q,
 *     chunki jurnal xavfsizlik dalili — hujumchi admin bo'lib kirsa ham izini yo'qota olmasin. --- */
admin.get('/audit', (req, res) => {
  const before = intId(req.query.before);
  const rows = before
    ? db.prepare('SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT 100').all(before)
    : db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 100').all();
  res.json({ audit: rows });
});

/* ---------------------------------------------------------------------
 * Sahifalar va statik fayllar
 * ------------------------------------------------------------------- */
const sendPage = (file) => (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.sendFile(path.join(PUBLIC_DIR, file)); };
const adminPage = (req, res) => {
  const a = authFromCookieHeader(req.headers.cookie);
  if (!a || a.role !== 'admin') return res.redirect('/');
  sendPage('admin.html')(req, res);
};
app.get('/', sendPage('index.html'));
app.get(['/admin', '/admin.html'], adminPage);
app.use(express.static(PUBLIC_DIR, { index: false, maxAge: IS_PROD ? '1h' : 0, dotfiles: 'deny' }));

app.use('/api', (req, res) => res.status(404).json({ error: 'Topilmadi' }));
// Xatoliklar: ichki ma'lumot ko'rsatilmaydi
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: "So'rov noto'g'ri" });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: "So'rov juda katta" });
  console.error('Ichki xatolik:', err && err.message);
  res.status(500).json({ error: 'Ichki xatolik yuz berdi' });
});

/* ---------------------------------------------------------------------
 * 9. SOCKET.IO: chat, presence, qo'ng'iroq signalizatsiyasi
 * ------------------------------------------------------------------- */
const server = http.createServer(app);
const io = new Server(server, {
  transports: ['websocket'],          // WebSocket handshake'da Origin har doim yuboriladi
  maxHttpBufferSize: 64 * 1024,
  serveClient: true,
  allowRequest: (req, cb) => cb(null, originMatchesHost(req.headers.origin, req.headers.host)),
});

const onlineSessions = new Map(); // sid -> { name, role, pid, sockets:Set }
const calls = new Map();          // sid -> { peer, state:'ringing'|'active', caller:boolean, video }

function presenceList() {
  const list = [];
  for (const [sid, o] of onlineSessions) {
    const r = db.prepare('SELECT muted FROM sessions WHERE id = ?').get(sid);
    list.push({ sid, name: o.name, role: o.role, muted: !!(r && r.muted) });
  }
  return list;
}
function broadcastPresence() { io.emit('presence', presenceList()); }

/* Sessiyalarni darhol uzish (kick, bloklash, parol o'zgarishi) */
function kickSessions(sids, reason) {
  for (const sid of sids) {
    endCallFor(sid);
    if (reason) io.in('s:' + sid).emit('kicked', { reason });
  }
  setTimeout(() => {
    for (const sid of sids) io.in('s:' + sid).disconnectSockets(true);
  }, 120);
}
function killPasswordSessions(pid, reason) {
  const rows = db.prepare('SELECT id FROM sessions WHERE password_id = ? AND revoked = 0').all(pid);
  db.prepare('UPDATE sessions SET revoked = 1 WHERE password_id = ?').run(pid);
  kickSessions(rows.map((r) => r.id), reason);
}

/* Qo'ng'iroqni tugatish: ikkala tomonga xabar beradi */
function endCallFor(sid) {
  const c = calls.get(sid);
  if (!c) return;
  calls.delete(sid);
  const other = calls.get(c.peer);
  if (other && other.peer === sid) {
    calls.delete(c.peer);
    io.in('s:' + c.peer).emit('call:ended', { from: sid });
  }
}

// Handshake: cookie'dagi JWT -> sessiya (token bo'lmasa ulanmaydi)
io.use((socket, next) => {
  const a = authFromCookieHeader(socket.handshake.headers.cookie);
  if (!a) return next(new Error('unauthorized'));
  socket.data.sid = a.sid;
  socket.data.auth = a;
  next();
});

const EVENTS = new Set(['message:send', 'message:delete', 'typing', 'call:invite', 'call:accept', 'call:reject', 'call:end', 'call:signal']);

io.on('connection', (socket) => {
  const auth = socket.data.auth;
  socket.join('s:' + auth.sid);
  let entry = onlineSessions.get(auth.sid);
  if (!entry) { entry = { name: auth.name, role: auth.role, pid: auth.pid, sockets: new Set() }; onlineSessions.set(auth.sid, entry); }
  entry.sockets.add(socket.id);
  broadcastPresence();

  // Har hodisada: nom oq ro'yxatda, tezlik chegarasi (10 soniyada 30 ta), sessiya hali amalda
  const hits = [];
  socket.use(([event], next) => {
    if (!EVENTS.has(event)) return next(new Error('bad_event'));
    const now = Date.now();
    while (hits.length && now - hits[0] > 10000) hits.shift();
    if (hits.length >= 30) { socket.emit('rate_limited'); return next(new Error('rate_limited')); }
    hits.push(now);
    const fresh = loadAuthBySid(socket.data.sid);
    if (!fresh) { socket.emit('kicked', { reason: 'Sessiya tugadi' }); socket.disconnect(true); return next(new Error('unauthorized')); }
    socket.data.auth = fresh;
    next();
  });
  socket.on('error', () => { /* middleware xatolari jim o'tkaziladi */ });

  const me = () => socket.data.auth;
  const ack = (cb, payload) => { if (typeof cb === 'function') cb(payload); };

  socket.on('message:send', (data, cb) => {
    try {
      const a = me();
      assertCanWrite(a);
      if (data && data.stickerId !== undefined) {
        const id = intId(data.stickerId);
        if (!id || !db.prepare('SELECT 1 FROM stickers WHERE id = ?').get(id)) throw new HttpError(400, 'Stiker topilmadi');
        createMessage(a, { kind: 'sticker', stickerId: id });
      } else {
        const text = cleanText(data && data.text, maxMessageLen());
        if (!text) throw new HttpError(400, `Xabar 1–${maxMessageLen()} belgi bo'lishi kerak`);
        createMessage(a, { kind: 'text', text });
      }
      ack(cb, { ok: true });
    } catch (e) { ack(cb, { ok: false, error: e instanceof HttpError ? e.message : 'Xatolik' }); }
  });

  socket.on('message:delete', (data, cb) => {
    const id = intId(data && data.id);
    const m = id && db.prepare('SELECT session_id, deleted FROM messages WHERE id = ?').get(id);
    if (!m || m.session_id !== me().sid || m.deleted) return ack(cb, { ok: false, error: "O'chirib bo'lmaydi" });
    removeMessage(id);
    ack(cb, { ok: true });
  });

  socket.on('typing', () => {
    if (me().muted) return;
    socket.broadcast.emit('typing', { sid: me().sid, name: me().name });
  });

  /* --- Qo'ng'iroq signalizatsiyasi (faqat 1-ga-1) --- */
  socket.on('call:invite', (data) => {
    const to = intId(data && data.to);
    const from = me().sid;
    const video = !!(data && data.video);
    if (!to || to === from || !onlineSessions.has(to)) return socket.emit('call:unavailable', { to });
    if (calls.has(from) || calls.has(to)) return socket.emit('call:busy', { to });
    calls.set(from, { peer: to, state: 'ringing', caller: true, video });
    calls.set(to, { peer: from, state: 'ringing', caller: false, video });
    io.in('s:' + to).emit('call:incoming', { from, name: me().name, video });
    socket.emit('call:ringing', { to });
  });
  socket.on('call:accept', (data) => {
    const to = intId(data && data.to);
    const mine = calls.get(me().sid);
    if (!to || !mine || mine.peer !== to || mine.caller || mine.state !== 'ringing') return;
    mine.state = 'active';
    const theirs = calls.get(to);
    if (theirs) theirs.state = 'active';
    io.in('s:' + to).emit('call:accepted', { from: me().sid, name: me().name });
  });
  socket.on('call:reject', (data) => {
    const to = intId(data && data.to);
    const mine = calls.get(me().sid);
    if (!to || !mine || mine.peer !== to) return;
    calls.delete(me().sid); calls.delete(to);
    io.in('s:' + to).emit('call:rejected', { from: me().sid });
  });
  socket.on('call:end', (data) => {
    const to = intId(data && data.to);
    const mine = calls.get(me().sid);
    if (!to || !mine || mine.peer !== to) return;
    endCallFor(me().sid);
  });
  socket.on('call:signal', (data) => {
    const to = intId(data && data.to);
    const mine = calls.get(me().sid);
    // Faqat faol qo'ng'iroqdagi juftlik o'rtasida va faqat kutilgan shaklda
    if (!to || !mine || mine.peer !== to || mine.state !== 'active') return;
    const d = data.data;
    let out = null;
    if (d && d.description && (d.description.type === 'offer' || d.description.type === 'answer') && typeof d.description.sdp === 'string' && d.description.sdp.length < 60000) {
      out = { description: { type: d.description.type, sdp: d.description.sdp } };
    } else if (d && d.candidate && typeof d.candidate === 'object' && JSON.stringify(d.candidate).length < 4000) {
      out = { candidate: d.candidate };
    }
    if (out) io.in('s:' + to).emit('call:signal', { from: me().sid, data: out });
  });

  socket.on('disconnect', () => {
    entry.sockets.delete(socket.id);
    if (entry.sockets.size === 0) {
      onlineSessions.delete(auth.sid);
      endCallFor(auth.sid);
    }
    broadcastPresence();
  });
});

// Har 30 soniyada: muddati tugagan/bloklangan sessiyalarni uzish
setInterval(() => {
  for (const sid of [...onlineSessions.keys()]) {
    if (!loadAuthBySid(sid)) kickSessions([sid], 'Sessiya tugadi');
  }
}, 30000).unref();

/* ---------------------------------------------------------------------
 * 10. ISHGA TUSHIRISH
 * ------------------------------------------------------------------- */
async function bootstrapAdmin() {
  const has = db.prepare("SELECT 1 FROM passwords WHERE role = 'admin' LIMIT 1").get();
  if (has) return;
  if (ADMIN_PASSWORD.length < 12) {
    console.error("XATO: Bazada admin paroli yo'q. .env da ADMIN_PASSWORD (kamida 12 belgi) ni belgilang.");
    process.exit(1);
  }
  const hash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  db.prepare("INSERT INTO passwords (label, role, hash, lookup, expires_at, blocked, created_at) VALUES (?, 'admin', ?, ?, NULL, 0, ?)")
    .run('Asosiy admin', hash, lookupOf(ADMIN_PASSWORD), nowIso());
  audit('tizim', 'bootstrap_admin', "Birinchi admin paroli .env dan yaratildi", null);
  console.log("Birinchi admin paroli .env dagi ADMIN_PASSWORD dan yaratildi.");
}

bootstrapAdmin().then(() => {
  server.listen(PORT, () => console.log(`Xabar ishga tushdi: http://localhost:${PORT}`));
});
