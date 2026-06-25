'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { URL } = require('node:url');
const { DatabaseSync, backup: backupDatabase } = require('node:sqlite');
const { Worker } = require('node:worker_threads');
const reports = require('./reports');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const UPLOAD_DIR = path.join(PUBLIC_DIR, 'uploads');
const APP_VERSION = '1.13.0';
const DATA_DIR = path.join(ROOT, 'data');
const BACKUP_DIR = process.env.ELECTION_BACKUP_DIR ? path.resolve(process.env.ELECTION_BACKUP_DIR) : path.join(ROOT, 'backups');
const CONFIG_PATH = process.env.ELECTION_CONFIG_PATH ? path.resolve(process.env.ELECTION_CONFIG_PATH) : path.join(ROOT, 'config.local.json');
const DB_PATH = process.env.ELECTION_DB_PATH ? path.resolve(process.env.ELECTION_DB_PATH) : path.join(DATA_DIR, 'election.db');
const CERT_DIR = path.join(ROOT, 'certs');
const TLS_KEY_PATH = path.join(CERT_DIR, 'server-key.pem');
const TLS_CERT_PATH = path.join(CERT_DIR, 'server-cert.pem');

if (!fs.existsSync(CONFIG_PATH)) {
  console.error('Missing config.local.json. Run: node setup.js');
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const PORT = Number(process.env.PORT || config.port || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || config.httpsPort || 3443);
const FORCE_HTTPS = ['1','true','yes'].includes(String(process.env.FORCE_HTTPS || config.forceHttps || '').toLowerCase());
const LIVE_VISUAL_TEST_ENABLED = ['1','true','yes'].includes(String(process.env.ELECTION_LIVE_VISUAL_TEST || '').toLowerCase());
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

let db = null;
let maintenanceMode = false;
let activeApiRequests = 0;
let lastApiDurationMs = 0;
let eventLoopLagMs = 0;
let eventLoopExpectedAt = Date.now() + 1000;
const eventLoopTimer = setInterval(() => {
  const now = Date.now();
  eventLoopLagMs = Math.max(0, now - eventLoopExpectedAt);
  eventLoopExpectedAt = now + 1000;
}, 1000);
eventLoopTimer.unref?.();

function openElectionDatabase(databasePath = DB_PATH) {
  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    PRAGMA temp_store=MEMORY;
    PRAGMA cache_size=-32768;
    PRAGMA wal_autocheckpoint=1000;
  `);
  return database;
}

db = openElectionDatabase();

const BOOTH_HEARTBEAT_PERSIST_MS = 20_000;
const BOOTH_DEGRADED_MS = 12_000;
const BOOTH_OFFLINE_MS = 25_000;
const DASHBOARD_CACHE_MS = 1_500;
const boothPresence = new Map();
let dashboardCache = { expiresAt: 0, value: null };
function invalidateDashboardCache() { dashboardCache.expiresAt = 0; dashboardCache.value = null; }
let reportJobActive = false;
function buildReportInWorker(task, payload) {
  if (reportJobActive) {
    const error = new Error('Another report is already being generated. Try again after it finishes.');
    error.code = 'REPORT_BUSY';
    return Promise.reject(error);
  }
  reportJobActive = true;
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(ROOT, 'report-worker.js'), { workerData: { task, payload } });
    const finish = () => { reportJobActive = false; };
    worker.once('message', message => {
      finish();
      if (!message?.ok) return reject(new Error(message?.error || 'Report generation failed.'));
      resolve(Buffer.isBuffer(message.output) ? message.output : Buffer.from(message.output));
    });
    worker.once('error', error => { finish(); reject(error); });
    worker.once('exit', code => {
      if (reportJobActive && code !== 0) { finish(); reject(new Error(`Report worker stopped with code ${code}.`)); }
    });
  });
}


const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ico': 'image/x-icon', '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.zip': 'application/zip'
};

const POSITIONS = [
  ['president', 'President', 1, 4],
  ['vice-president', 'Vice President', 2, 6],
  ['secretary', 'Secretary', 3, 6],
  ['joint-secretary', 'Joint Secretary', 4, 6],
  ['cultural-secretary', 'Cultural Secretary', 5, 6],
  ['joint-cultural-secretary', 'Joint Cultural Secretary', 6, 6],
  ['sports-secretary', 'Sports Secretary', 7, 6],
  ['joint-sports-secretary', 'Joint Sports Secretary', 8, 6]
];

const NAMES = [
  'Kiruthik C','Harani R','Madhan Prasanth A','Keerthana V',
  'Kalaiyarasan A','Janaka Nandini M','Bharathraj R','Abarna C','Naveen V','Arthi B',
  'Jithesh J','Dharaneesh P B','Kishore T','Abhinaya M','Gowri P','Karthikaa P',
  'Indhumathi N','Gokul Raj P','Illakiya R','Keshav Balaji K','Kaviyalakshmi M','Nandha Kumar C',
  'Ajay M','Maha Dharshini V','Kavyaa P','Dhanaseelan R M','Neha Sai S','Naveen K',
  'Meera S','Deepak V','Priyanka T','Rohit A','Akshaya P','Rithika N','Aarthi K','Kavin S',
  'Abinaya S','Rohan P','Dhivya L','Vinoth M','Yazhini B','Deepika R','Joel A','Saranya M',
  'Vishal T','Lokesh A'
];

const DEPARTMENTS = [
  'III B.Sc. CSDA','III B.Com. CA','III B.Sc. IT','III BBA','II B.Sc. CSDA','II BCA',
  'II B.Com.','II B.Sc. CS','I B.Sc. CSDA','I B.Com.','I BCA','III B.A. English'
];

function nowIso() { return new Date().toISOString(); }
function randomId(prefix = '') { return `${prefix}${crypto.randomBytes(12).toString('hex')}`; }
function safeJson(value) { try { return JSON.parse(value); } catch { return null; } }
function isTruthy(value) { return value === 1 || value === true || value === '1'; }
function verifySecret(secret, stored) {
  if (!stored || typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  const actual = crypto.scryptSync(String(secret), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function getIp(req) { return String(req.socket.remoteAddress || '').replace('::ffff:', ''); }
function clip(value, max = 500) { return String(value ?? '').trim().slice(0, max); }
function integer(value, fallback = 0) { const n = Number(value); return Number.isInteger(n) ? n : fallback; }
function removeUploadedPhoto(photo) {
  if (!String(photo || '').startsWith('/uploads/')) return;
  const file = path.resolve(PUBLIC_DIR, '.' + photo);
  if (file.startsWith(path.resolve(UPLOAD_DIR) + path.sep)) { try { fs.rmSync(file, { force:true }); } catch {} }
}
function saveCandidatePhoto(candidateId, value, previous = '') {
  const photo = String(value || '').trim();
  if (!photo) return previous || '/assets/photos/candidate-01.jpg';
  if (!photo.startsWith('data:image/')) return clip(photo, 2_000_000);
  const match = photo.match(/^data:image\/(jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw new Error('Candidate photo must be an optimized JPEG image.');
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > 900_000) throw new Error('Candidate photo must be below 900 KB.');
  const filename = `${String(candidateId).replace(/[^a-zA-Z0-9_-]/g,'-')}-${Date.now()}.jpg`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buffer, { flag:'wx' });
  removeUploadedPhoto(previous);
  return `/uploads/${filename}`;
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS positions (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, sort_order INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS candidates (
      id TEXT PRIMARY KEY,
      position_id TEXT NOT NULL REFERENCES positions(id),
      candidate_number INTEGER NOT NULL CHECK(candidate_number > 0),
      name TEXT NOT NULL,
      department TEXT NOT NULL,
      photo TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'enabled' CHECK(status IN ('enabled','disabled','draft','withdrawn','archived')),
      is_nota INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(position_id, candidate_number)
    );
    CREATE TABLE IF NOT EXISTS booths (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      device_key TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'LOCKED',
      current_session_id TEXT,
      audio_ready INTEGER NOT NULL DEFAULT 0,
      last_seen TEXT,
      app_version TEXT NOT NULL DEFAULT '1.13.0',
      operator_locked INTEGER NOT NULL DEFAULT 0,
      paused_from_state TEXT
    );
    CREATE TABLE IF NOT EXISTS booth_sessions (
      id TEXT PRIMARY KEY,
      booth_id TEXT NOT NULL REFERENCES booths(id),
      status TEXT NOT NULL CHECK(status IN ('ACTIVE','COMPLETED','CANCELLED','EXPIRED')),
      created_at TEXT NOT NULL,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      cancelled_at TEXT
    );
    CREATE TABLE IF NOT EXISTS session_choices (
      session_id TEXT NOT NULL REFERENCES booth_sessions(id) ON DELETE CASCADE,
      position_id TEXT NOT NULL REFERENCES positions(id),
      candidate_id TEXT NOT NULL REFERENCES candidates(id),
      created_at TEXT NOT NULL,
      PRIMARY KEY(session_id, position_id)
    );
    CREATE TABLE IF NOT EXISTS ballots (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL UNIQUE REFERENCES booth_sessions(id),
      booth_id TEXT NOT NULL REFERENCES booths(id),
      completed_at TEXT NOT NULL,
      integrity_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ballot_choices (
      ballot_id TEXT NOT NULL REFERENCES ballots(id) ON DELETE CASCADE,
      position_id TEXT NOT NULL REFERENCES positions(id),
      candidate_id TEXT NOT NULL REFERENCES candidates(id),
      PRIMARY KEY(ballot_id, position_id)
    );
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      actor TEXT NOT NULL,
      role TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT NOT NULL,
      ip TEXT NOT NULL,
      previous_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      severity TEXT NOT NULL,
      category TEXT NOT NULL,
      detail TEXT NOT NULL,
      booth_id TEXT,
      resolved INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS election_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      election_name TEXT NOT NULL,
      election_mode TEXT NOT NULL,
      election_status TEXT NOT NULL,
      starts_at TEXT,
      ends_at TEXT,
      archived_at TEXT NOT NULL,
      archived_by TEXT NOT NULL,
      reason TEXT NOT NULL,
      total_ballots INTEGER NOT NULL DEFAULT 0,
      expected_voters INTEGER NOT NULL DEFAULT 0,
      result_json TEXT NOT NULL,
      dashboard_json TEXT NOT NULL,
      audit_json TEXT NOT NULL,
      snapshot_hash TEXT NOT NULL UNIQUE
    );
    CREATE INDEX IF NOT EXISTS idx_candidates_position ON candidates(position_id, status, candidate_number);
    CREATE INDEX IF NOT EXISTS idx_sessions_booth_status ON booth_sessions(booth_id, status);
    CREATE INDEX IF NOT EXISTS idx_sessions_status_completed ON booth_sessions(status, completed_at);
    CREATE INDEX IF NOT EXISTS idx_ballots_completed ON ballots(completed_at);
    CREATE INDEX IF NOT EXISTS idx_ballots_booth_completed ON ballots(booth_id, completed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ballot_choices_position_candidate ON ballot_choices(position_id, candidate_id);
    CREATE INDEX IF NOT EXISTS idx_session_choices_session_created ON session_choices(session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_events(at DESC);
    CREATE INDEX IF NOT EXISTS idx_history_archived ON election_history(archived_at DESC);
  `);

  // Safe in-place migration for older reliable-recovery databases.
  const candidateColumns = new Set(db.prepare("PRAGMA table_info(candidates)").all().map(column => column.name));
  if (!candidateColumns.has('is_nota')) db.exec("ALTER TABLE candidates ADD COLUMN is_nota INTEGER NOT NULL DEFAULT 0");

  const boothColumns = new Set(db.prepare("PRAGMA table_info(booths)").all().map(column => column.name));
  if (!boothColumns.has('operator_locked')) {
    db.exec("ALTER TABLE booths ADD COLUMN operator_locked INTEGER NOT NULL DEFAULT 0");
  }
  if (!boothColumns.has('paused_from_state')) db.exec("ALTER TABLE booths ADD COLUMN paused_from_state TEXT");


  const sessionChoiceColumns = new Set(db.prepare("PRAGMA table_info(session_choices)").all().map(column => column.name));
  if (!sessionChoiceColumns.has('request_id')) {
    db.exec("ALTER TABLE session_choices ADD COLUMN request_id TEXT");
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_session_choices_request_id ON session_choices(request_id) WHERE request_id IS NOT NULL");

  const count = db.prepare('SELECT COUNT(*) AS n FROM positions').get().n;
  if (!count) {
    const insertPosition = db.prepare('INSERT INTO positions(id,title,sort_order,enabled) VALUES(?,?,?,1)');
    POSITIONS.forEach(([id, title, order]) => insertPosition.run(id, title, order));
  }

  const candidateCount = db.prepare('SELECT COUNT(*) AS n FROM candidates').get().n;
  if (!candidateCount) {
    let photo = 1, nameIndex = 0;
    const insertCandidate = db.prepare(`INSERT INTO candidates
      (id,position_id,candidate_number,name,department,photo,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    POSITIONS.forEach(([positionId, , , candidateLimit]) => {
      for (let number = 1; number <= candidateLimit; number++) {
        const name = NAMES[nameIndex++ % NAMES.length];
        const department = DEPARTMENTS[(nameIndex - 1) % DEPARTMENTS.length];
        const at = nowIso();
        insertCandidate.run(`${positionId}-${number}`, positionId, number, name, department,
          `/assets/photos/candidate-${String(photo++).padStart(2, '0')}.jpg`, 'enabled', at, at);
      }
    });
  }

  // One protected NOTA option is mandatory for every posting.
  const insertNota = db.prepare(`INSERT OR IGNORE INTO candidates
    (id,position_id,candidate_number,name,department,photo,status,is_nota,created_at,updated_at)
    VALUES(?,?,?,?,?,?,'enabled',1,?,?)`);
  for (const [positionId] of POSITIONS) {
    const at = nowIso();
    insertNota.run(`NOTA-${positionId}`, positionId, 999, 'None of the Above (NOTA)', 'NOTA', '/assets/nota-symbol.svg', at, at);
    db.prepare("UPDATE candidates SET status='enabled',is_nota=1,candidate_number=999,name='None of the Above (NOTA)',department='NOTA',photo='/assets/nota-symbol.svg',updated_at=? WHERE id=?")
      .run(at, `NOTA-${positionId}`);
  }

  const boothCount = db.prepare('SELECT COUNT(*) AS n FROM booths').get().n;
  if (!boothCount) {
    const insert = db.prepare('INSERT INTO booths(id,label,device_key,enabled,state) VALUES(?,?,?,?,?)');
    for (let i = 1; i <= 20; i++) {
      const id = `B${String(i).padStart(2, '0')}`;
      insert.run(id, `Booth ${String(i).padStart(2, '0')}`, crypto.randomBytes(18).toString('hex'), 1, 'LOCKED');
    }
  }

  const defaults = {
    college_name: 'SANKARA COLLEGE OF SCIENCE AND COMMERCE',
    election_name: 'College Council Election 2026 - 2027',
    election_mode: 'TEST',
    expected_voters: '1500',
    starts_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    ends_at: new Date(Date.now() + 28 * 60 * 60 * 1000).toISOString(),
    grace_seconds: '120',
    manual_status: '',
    candidate_frozen: '0',
    results_published: '0',
    completion_seconds: '8',
    automatic_booth_cycle: '1',
    app_version: APP_VERSION
  };
  const insertMeta = db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES(?,?)');
  Object.entries(defaults).forEach(([key, value]) => insertMeta.run(key, String(value)));
  setMeta('app_version', APP_VERSION);
  db.prepare('UPDATE booths SET app_version=? WHERE app_version IS NULL OR app_version<>?').run(APP_VERSION, APP_VERSION);
}


function meta(key, fallback = '') {
  const row = db.prepare('SELECT value FROM meta WHERE key=?').get(key);
  return row ? row.value : fallback;
}
function setMeta(key, value) {
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}
function getElectionStatus() {
  const manual = meta('manual_status', '');
  if (['PAUSED','CLOSED','VERIFICATION','PUBLISHED'].includes(manual)) return manual;
  const start = Date.parse(meta('starts_at'));
  const end = Date.parse(meta('ends_at'));
  const grace = Math.max(0, integer(meta('grace_seconds'), 120)) * 1000;
  const now = Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'DRAFT';
  if (now < start) return 'SCHEDULED';
  if (now < end) return 'LIVE';
  if (now < end + grace) return 'CLOSING';
  return isTruthy(meta('results_published')) ? 'PUBLISHED' : 'CLOSED';
}
function electionSummary() {
  return {
    collegeName: meta('college_name'), electionName: meta('election_name'), mode: meta('election_mode'),
    expectedVoters: integer(meta('expected_voters'), 1500), startsAt: meta('starts_at'), endsAt: meta('ends_at'),
    graceSeconds: integer(meta('grace_seconds'), 120), status: getElectionStatus(),
    candidateFrozen: isTruthy(meta('candidate_frozen')), resultsPublished: isTruthy(meta('results_published')),
    completionSeconds: Math.max(8, integer(meta('completion_seconds'), 8)),
    automaticBoothCycle: isTruthy(meta('automatic_booth_cycle', '1')), positionsCount:Number(db.prepare('SELECT COUNT(*) AS n FROM positions WHERE enabled=1').get().n||0), serverTime: nowIso()
  };
}

function audit(actor, role, action, detail, ip = 'server') {
  const previous = db.prepare('SELECT event_hash FROM audit_events ORDER BY id DESC LIMIT 1').get();
  const previousHash = previous?.event_hash || 'GENESIS';
  const at = nowIso();
  const eventHash = crypto.createHash('sha256').update(`${previousHash}|${at}|${actor}|${role}|${action}|${detail}`).digest('hex');
  db.prepare(`INSERT INTO audit_events(at,actor,role,action,detail,ip,previous_hash,event_hash)
              VALUES(?,?,?,?,?,?,?,?)`).run(at, actor, role, action, clip(detail, 2000), ip, previousHash, eventHash);
}
function incident(severity, category, detail, boothId = null) {
  db.prepare('INSERT INTO incidents(at,severity,category,detail,booth_id,resolved) VALUES(?,?,?,?,?,0)')
    .run(nowIso(), severity, category, clip(detail, 2000), boothId);
}

initDb();

const sessions = new Map();
const loginAttempts = new Map();
function parseCookies(req) {
  const cookies = {};
  String(req.headers.cookie || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) cookies[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return cookies;
}
function createLoginSession(role, username) {
  const token = randomId('s_');
  sessions.set(token, { role, username, csrf: randomId('c_'), expiresAt: Date.now() + 8 * 60 * 60 * 1000 });
  return { token, ...sessions.get(token) };
}
function getLoginSession(req) {
  const token = parseCookies(req).sid;
  const session = token ? sessions.get(token) : null;
  if (!session || session.expiresAt < Date.now()) {
    if (token) sessions.delete(token);
    return null;
  }
  session.expiresAt = Date.now() + 8 * 60 * 60 * 1000;
  return session;
}
function requireRole(req, res, roles) {
  const session = getLoginSession(req);
  if (!session || !roles.includes(session.role)) {
    json(res, 401, { error: 'Authentication required.' });
    return null;
  }
  if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
    const csrf = req.headers['x-csrf-token'];
    if (!csrf || csrf !== session.csrf) {
      json(res, 403, { error: 'Invalid security token. Refresh and sign in again.' });
      return null;
    }
  }
  return session;
}
function allowLogin(ip) {
  const record = loginAttempts.get(ip) || { count: 0, until: 0 };
  if (record.until > Date.now()) return false;
  if (record.until && record.until <= Date.now()) loginAttempts.delete(ip);
  return true;
}
function failedLogin(ip) {
  const record = loginAttempts.get(ip) || { count: 0, until: 0 };
  record.count++;
  if (record.count >= 5) { record.until = Date.now() + 5 * 60 * 1000; record.count = 0; }
  loginAttempts.set(ip, record);
}

function getLanAddresses() {
  const addresses = [];
  for (const values of Object.values(os.networkInterfaces())) {
    for (const item of values || []) {
      if (item.family === 'IPv4' && !item.internal && !String(item.address).startsWith('169.254.')) addresses.push(item.address);
    }
  }
  return [...new Set(addresses)];
}
function isSecureRequest(req) {
  return Boolean(req.socket.encrypted) || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
}
function publicOrigin(req, preferHttps = false) {
  const lan = clip(process.env.LAN_HOST || config.lanHost || getLanAddresses()[0] || '127.0.0.1', 255);
  const tlsAvailable = fs.existsSync(TLS_KEY_PATH) && fs.existsSync(TLS_CERT_PATH);
  const secure = preferHttps && tlsAvailable;
  return `${secure ? 'https' : 'http'}://${lan}:${secure ? HTTPS_PORT : PORT}`;
}
function localOrigin(preferHttps = false) {
  const tlsAvailable = fs.existsSync(TLS_KEY_PATH) && fs.existsSync(TLS_CERT_PATH);
  const secure = preferHttps && tlsAvailable;
  return `${secure ? 'https' : 'http'}://localhost:${secure ? HTTPS_PORT : PORT}`;
}
function tryAutomaticBoothStart(boothId, actor = 'system', ip = 'server') {
  let booth = db.prepare('SELECT * FROM booths WHERE id=?').get(boothId);
  if (!booth) return { booth:null, started:false, error:'Booth not found.' };
  const election = electionSummary();
  if (!election.automaticBoothCycle || election.status !== 'LIVE') return { booth, started:false };
  if (!booth.enabled || !booth.audio_ready || booth.operator_locked || booth.current_session_id || booth.state !== 'LOCKED') return { booth, started:false };
  const validation = validateCandidateList();
  if (validation) return { booth, started:false, error:validation };
  db.prepare("UPDATE booths SET state='READY',operator_locked=0,current_session_id=NULL,paused_from_state=NULL WHERE id=?").run(boothId);
  audit(actor, actor === boothId ? 'booth' : 'system', 'BOOTH_AUTO_READY', `${boothId} prepared the Start Voting screen`, ip);
  booth = db.prepare('SELECT * FROM booths WHERE id=?').get(boothId);
  return { booth, started:true, ready:true };
}

function normalizeCompletedBooth(booth) {
  if (!booth || booth.state !== 'COMPLETE' || !booth.current_session_id) return booth;
  const session = db.prepare("SELECT completed_at,status FROM booth_sessions WHERE id=?").get(booth.current_session_id);
  const completedAt = session?.completed_at ? Date.parse(session.completed_at) : NaN;
  if (session?.status === 'COMPLETED' && Number.isFinite(completedAt) && Date.now() - completedAt >= Math.max(4, integer(meta('completion_seconds'), 5)) * 1000) {
    db.prepare("UPDATE booths SET state='LOCKED',current_session_id=NULL,operator_locked=0,paused_from_state=NULL WHERE id=? AND state='COMPLETE' AND current_session_id=?")
      .run(booth.id, booth.current_session_id);
    const automatic = tryAutomaticBoothStart(booth.id, booth.id);
    return automatic.booth || db.prepare('SELECT * FROM booths WHERE id=?').get(booth.id);
  }
  return booth;
}

function securityHeaders(res, req = null) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', LIVE_VISUAL_TEST_ENABLED ? 'SAMEORIGIN' : 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  const framePolicy = LIVE_VISUAL_TEST_ENABLED ? "frame-src 'self'; frame-ancestors 'self'" : "frame-ancestors 'none'";
  res.setHeader('Content-Security-Policy', `default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; ${framePolicy}`);
  if (req && isSecureRequest(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}
function json(res, status, payload, extra = {}) {
  securityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(payload));
}
function text(res, status, payload, contentType = 'text/plain; charset=utf-8') {
  securityHeaders(res); res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' }); res.end(payload);
}
async function readBody(req, max = 2_500_000) {
  return await new Promise((resolve, reject) => {
    let size = 0, chunks = [];
    req.on('data', chunk => { size += chunk.length; if (size > max) { reject(new Error('Request too large')); req.destroy(); } else chunks.push(chunk); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
async function readRawBody(req, max = 512 * 1024 * 1024) {
  return await new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declared) && declared > max) return reject(new Error('Backup file is too large.'));
    let size = 0;
    const chunks = [];
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      reject(error);
      try { req.destroy(); } catch {}
    };
    req.on('data', chunk => {
      size += chunk.length;
      if (size > max) return fail(new Error('Backup file is too large.'));
      chunks.push(chunk);
    });
    req.on('end', () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', fail);
  });
}
function staticFile(reqPath, res) {
  let relative = reqPath === '/' ? 'booth.html' : reqPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, relative);
  if (!resolved.startsWith(path.resolve(PUBLIC_DIR))) return text(res, 403, 'Forbidden');
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) return text(res, 404, 'Not found');
  securityHeaders(res);
  const ext = path.extname(resolved).toLowerCase();
  const cache = ext === '.html' || ext === '.js' || ext === '.css' ? 'no-store, max-age=0' : 'public, max-age=86400, immutable';
  res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream', 'Cache-Control': cache });
  fs.createReadStream(resolved).pipe(res);
}

function getBoothAuth(req) {
  const id = clip(req.headers['x-booth-id'], 20);
  const key = clip(req.headers['x-booth-key'], 100);
  if (!id || !key) return null;
  return db.prepare('SELECT * FROM booths WHERE id=? AND device_key=? AND enabled=1').get(id, key) || null;
}
function touchBooth(boothId, forcePersist = false) {
  const now = Date.now();
  const previous = boothPresence.get(boothId);
  const lastPersistedAt = previous?.lastPersistedAt || 0;
  boothPresence.set(boothId, { seenAt: now, lastPersistedAt });
  if (forcePersist || now - lastPersistedAt >= BOOTH_HEARTBEAT_PERSIST_MS) {
    const stamp = new Date(now).toISOString();
    db.prepare('UPDATE booths SET last_seen=? WHERE id=?').run(stamp, boothId);
    boothPresence.set(boothId, { seenAt: now, lastPersistedAt: now });
  }
}
function effectiveLastSeenMs(booth) {
  const live = boothPresence.get(booth.id)?.seenAt;
  const persisted = booth.last_seen ? Date.parse(booth.last_seen) : NaN;
  if (Number.isFinite(live) && Number.isFinite(persisted)) return Math.max(live, persisted);
  if (Number.isFinite(live)) return live;
  return persisted;
}
function requireBooth(req, res) {
  const booth = getBoothAuth(req);
  if (!booth) { json(res, 401, { error: 'This booth is not registered.' }); return null; }
  touchBooth(booth.id);
  return booth;
}
function listPositionsWithCandidates() {
  const positions = db.prepare('SELECT * FROM positions WHERE enabled=1 ORDER BY sort_order,id').all();
  const candidateStmt = db.prepare(`SELECT id,position_id,candidate_number,name,department,photo,status,is_nota AS isNota
    FROM candidates WHERE position_id=? AND status='enabled' ORDER BY is_nota,candidate_number`);
  return positions.map(p => ({ id:p.id, title:p.title, order:p.sort_order, candidates:candidateStmt.all(p.id).map(c=>({...c,isNota:!!c.isNota})) }));
}
function listAllPositionsWithCandidates() {
  const positions = db.prepare('SELECT * FROM positions ORDER BY sort_order,id').all();
  const candidateStmt = db.prepare(`SELECT id,position_id,candidate_number,name,department,photo,status,is_nota AS isNota
    FROM candidates WHERE position_id=? ORDER BY is_nota,candidate_number`);
  return positions.map(p => ({ id:p.id, title:p.title, order:p.sort_order, enabled:!!p.enabled, candidates:candidateStmt.all(p.id).map(c=>({...c,isNota:!!c.isNota})) }));
}

function getSessionProgress(sessionId) {
  const session = db.prepare('SELECT * FROM booth_sessions WHERE id=?').get(sessionId);
  if (!session) return null;
  const choices = db.prepare('SELECT position_id,candidate_id,created_at FROM session_choices WHERE session_id=? ORDER BY created_at,position_id').all(sessionId);
  const positions = db.prepare('SELECT id,title,sort_order FROM positions WHERE enabled=1 ORDER BY sort_order,id').all();
  const chosen = new Set(choices.map(c => c.position_id));
  const next = positions.find(position => !chosen.has(position.id)) || null;
  const nextPosition = next ? {
    id: next.id,
    title: next.title,
    order: next.sort_order,
    candidates: db.prepare(`SELECT id,position_id,candidate_number,name,department,photo,status,is_nota AS isNota
      FROM candidates WHERE position_id=? AND status='enabled' ORDER BY is_nota,candidate_number`).all(next.id).map(c=>({...c,isNota:!!c.isNota}))
  } : null;
  return { session, choices, positionsCount: positions.length, nextPosition };
}
function getCompletionReview(sessionId) {
  const mode = String(meta('election_mode', 'TEST')).toUpperCase();
  const rows = db.prepare(`SELECT p.id AS positionId,p.title AS positionTitle,p.sort_order AS sortOrder,
      c.id AS candidateId,c.candidate_number AS candidateNumber,c.name AS candidateName,c.department
    FROM session_choices sc
    JOIN positions p ON p.id=sc.position_id
    JOIN candidates c ON c.id=sc.candidate_id
    WHERE sc.session_id=?
    ORDER BY p.sort_order`).all(sessionId);
  if (mode === 'LIVE') {
    return { mode: 'SECURE', items: rows.map(row => ({
      positionId: row.positionId,
      positionTitle: row.positionTitle,
      recorded: true
    })) };
  }
  return { mode: 'DETAIL', items: rows.map(row => ({
    positionId: row.positionId,
    positionTitle: row.positionTitle,
    candidateId: row.candidateId,
    candidateNumber: row.candidateNumber,
    candidateName: row.candidateName,
    department: row.department,
    recorded: true
  })) };
}
function createAnonymousBoothSession(boothId) {
  const sessionId = randomId('SES-');
  const at = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = db.prepare('SELECT state,current_session_id,operator_locked FROM booths WHERE id=? AND enabled=1').get(boothId);
    if (!current) throw new Error('Booth not found.');
    if (current.current_session_id || current.state === 'ACTIVE') throw new Error('This booth already has an active session.');
    if (current.operator_locked || current.state !== 'READY') throw new Error('Open this booth from Polling Officer operations before starting.');
    db.prepare("INSERT INTO booth_sessions(id,booth_id,status,created_at,started_at) VALUES(?,?,'ACTIVE',?,?)")
      .run(sessionId, boothId, at, at);
    db.prepare("UPDATE booths SET state='ACTIVE',current_session_id=?,paused_from_state=NULL WHERE id=?").run(sessionId, boothId);
    db.exec('COMMIT');
    return sessionId;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}
function validateCandidateList() {
  const positions = listPositionsWithCandidates();
  if (positions.length !== 8) return 'Exactly eight enabled postings are required.';
  for (const position of positions) {
    const real = position.candidates.filter(c => !c.isNota);
    const nota = position.candidates.filter(c => c.isNota);
    if (real.length < 1) return `${position.title} requires at least one enabled candidate.`;
    if (real.length > 6) return `${position.title} has ${real.length} enabled candidates. A maximum of six keeps the booth screen large and scroll-free.`;
    if (nota.length !== 1) return `${position.title} requires exactly one protected NOTA option.`;
    const numbers = new Set(real.map(c => c.candidate_number));
    if (numbers.size !== real.length) return `${position.title} contains duplicate candidate numbers.`;
  }
  return '';
}

function classifyAuditAction(action) {
  const value = String(action || '').toUpperCase();
  let category = 'System';
  if (/(LOGIN|LOGOUT|AUTH|SESSION_TOKEN)/.test(value)) category = 'Authentication';
  else if (/(BALLOT|VOTE|CHOICE)/.test(value)) category = 'Vote Processing';
  else if (/(BOOTH|DEVICE|AUDIO|HEARTBEAT)/.test(value)) category = 'Booth Operations';
  else if (/(CANDIDATE|POSITION)/.test(value)) category = 'Candidate Configuration';
  else if (/(ELECTION|SCHEDULE|SETTING|CONFIG)/.test(value)) category = 'Election Configuration';
  else if (/(RESET|BACKUP|RESULT|PUBLISH|EXPORT)/.test(value)) category = 'Governance & Recovery';
  else if (/(INCIDENT|SECURITY|INTEGRITY)/.test(value)) category = 'Security';

  let severity = 'info';
  if (/(FAILED|DENIED|ERROR|CRITICAL|TAMPER|INVALID)/.test(value)) severity = 'critical';
  else if (/(CANCEL|LOCK|PAUSE|DELETE|REMOVE|ARCHIV|RESET|UNFREEZE|OFFLINE|EXPIRED)/.test(value)) severity = 'warning';
  return { category, severity };
}

function analyticsBuckets(ballots, intervalMinutes = 15) {
  const map = new Map();
  const intervalMs = intervalMinutes * 60 * 1000;
  for (const row of ballots) {
    const at = Date.parse(row.completed_at);
    if (!Number.isFinite(at)) continue;
    const bucket = new Date(Math.floor(at / intervalMs) * intervalMs).toISOString();
    const item = map.get(bucket) || { at: bucket, count: 0 };
    item.count += 1;
    map.set(bucket, item);
  }
  return [...map.values()].sort((a, b) => a.at.localeCompare(b.at));
}

function dashboardData(options = {}) {
  const useCache = options.cache !== false;
  const now = Date.now();
  if (useCache && dashboardCache.value && dashboardCache.expiresAt > now) return dashboardCache.value;

  const election = electionSummary();
  const last15Iso = new Date(now - 15 * 60 * 1000).toISOString();
  const last30Iso = new Date(now - 30 * 60 * 1000).toISOString();
  const lastHourIso = new Date(now - 60 * 60 * 1000).toISOString();
  const summary = db.prepare(`SELECT
      (SELECT COUNT(*) FROM ballots) AS total_ballots,
      (SELECT COUNT(*) FROM booth_sessions) AS total_sessions,
      (SELECT COUNT(*) FROM ballot_choices) AS total_choices,
      (SELECT COUNT(*) FROM booth_sessions WHERE status IN ('CANCELLED','EXPIRED')) AS cancelled_sessions,
      (SELECT COUNT(DISTINCT session_id) FROM session_choices) AS sessions_with_choices,
      (SELECT AVG((julianday(completed_at)-julianday(started_at))*86400.0) FROM booth_sessions WHERE status='COMPLETED' AND completed_at IS NOT NULL) AS average_completion_seconds,
      (SELECT COUNT(*) FROM booths WHERE enabled=0) AS archived_booths,
      (SELECT COUNT(*) FROM ballots bl JOIN booths b ON b.id=bl.booth_id WHERE b.enabled=0) AS archived_booth_ballots,
      (SELECT COUNT(*) FROM ballots WHERE completed_at>=?) AS recent_15,
      (SELECT COUNT(*) FROM ballots WHERE completed_at>=?) AS recent_30,
      (SELECT COUNT(*) FROM ballots WHERE completed_at>=?) AS recent_60
    `).get(last15Iso, last30Iso, lastHourIso);

  const totalBallots = Number(summary.total_ballots || 0);
  const totalSessions = Number(summary.total_sessions || 0);
  const totalChoices = Number(summary.total_choices || 0);
  const cancelledSessions = Number(summary.cancelled_sessions || 0);
  const sessionsWithChoices = Number(summary.sessions_with_choices || 0);
  const averageCompletionSeconds = Number(summary.average_completion_seconds || 0);
  const archivedBooths = Number(summary.archived_booths || 0);
  const archivedBoothBallots = Number(summary.archived_booth_ballots || 0);
  const recent15 = Number(summary.recent_15 || 0);
  const recent30 = Number(summary.recent_30 || 0);
  const recent60 = Number(summary.recent_60 || 0);

  const boothRows = db.prepare(`SELECT
      b.id,b.label,b.enabled,b.state,b.current_session_id,b.audio_ready,b.last_seen,b.app_version,b.operator_locked,
      COALESCE(ba.ballot_count,0) AS ballot_count,
      COALESCE(ba.recent_count,0) AS recent_count,
      COALESCE(ba.recent_30_count,0) AS recent_30_count,
      COALESCE(ba.recent_15_count,0) AS recent_15_count,
      ba.last_ballot_at,
      COALESCE(sa.session_count,0) AS session_count,
      COALESCE(sa.cancelled_count,0) AS cancelled_count,
      COALESCE(sa.avg_duration_seconds,0) AS avg_duration_seconds,
      COALESCE(sc.choice_count,0) AS current_choice_count
    FROM booths b
    LEFT JOIN (
      SELECT booth_id,COUNT(*) AS ballot_count,MAX(completed_at) AS last_ballot_at,
        SUM(CASE WHEN completed_at>=? THEN 1 ELSE 0 END) AS recent_count,
        SUM(CASE WHEN completed_at>=? THEN 1 ELSE 0 END) AS recent_30_count,
        SUM(CASE WHEN completed_at>=? THEN 1 ELSE 0 END) AS recent_15_count
      FROM ballots GROUP BY booth_id
    ) ba ON ba.booth_id=b.id
    LEFT JOIN (
      SELECT booth_id,COUNT(*) AS session_count,
        SUM(CASE WHEN status IN ('CANCELLED','EXPIRED') THEN 1 ELSE 0 END) AS cancelled_count,
        AVG(CASE WHEN status='COMPLETED' AND completed_at IS NOT NULL THEN (julianday(completed_at)-julianday(started_at))*86400.0 END) AS avg_duration_seconds
      FROM booth_sessions GROUP BY booth_id
    ) sa ON sa.booth_id=b.id
    LEFT JOIN (
      SELECT session_id,COUNT(*) AS choice_count FROM session_choices GROUP BY session_id
    ) sc ON sc.session_id=b.current_session_id
    WHERE b.enabled=1
    ORDER BY CAST(substr(b.id,2) AS INTEGER),b.id`).all(lastHourIso,last30Iso,last15Iso);

  const booths = boothRows.map(row => ({ ...row, ...normalizeCompletedBooth(row) })).map(b => {
    const lastSeenMs = effectiveLastSeenMs(b);
    const heartbeatAgeMs = Number.isFinite(lastSeenMs) ? Math.max(0, now-lastSeenMs) : Infinity;
    const online = heartbeatAgeMs < BOOTH_OFFLINE_MS;
    const connectionState = !online ? 'offline' : heartbeatAgeMs >= BOOTH_DEGRADED_MS ? 'degraded' : 'online';
    const ballots = Number(b.ballot_count || 0);
    const cancelled = Number(b.cancelled_count || 0);
    const sessions = Number(b.session_count || 0);
    const efficiency = sessions > 0 ? Math.max(0, Math.min(100, (ballots / sessions) * 100)) : 0;
    return {
      id: b.id, label: b.label, enabled: true, state: b.state,
      currentSessionId: b.current_session_id, audioReady: !!b.audio_ready,
      operatorLocked: !!b.operator_locked, lastSeen: Number.isFinite(lastSeenMs) ? new Date(lastSeenMs).toISOString() : null, appVersion: b.app_version,
      online, connectionState, heartbeatAgeSeconds: Number.isFinite(lastSeenMs) ? Math.max(0, Math.round(heartbeatAgeMs/1000)) : null,
      ballots, sessions, cancelled,
      recentCount: Number(b.recent_count || 0),
      recent30Count: Number(b.recent_30_count || 0),
      recent15Count: Number(b.recent_15_count || 0),
      avgDurationSeconds: Number(b.avg_duration_seconds || 0),
      lastBallotAt: b.last_ballot_at,
      efficiency,
      choicesCount: ['ACTIVE','PAUSED'].includes(b.state) ? Number(b.current_choice_count || 0) : 0,
      positionsCount: election.positionsCount || 0
    };
  });

  const activeSessions = booths.filter(b => b.state === 'ACTIVE').length;
  const readySessions = booths.filter(b => b.state === 'READY').length;
  const hourRows = db.prepare(`SELECT substr(completed_at,1,13) || ':00:00Z' AS hour, COUNT(*) AS count
    FROM ballots GROUP BY substr(completed_at,1,13) ORDER BY hour`).all();
  const trend15 = db.prepare(`SELECT
      substr(completed_at,1,14) || printf('%02d:00Z',(CAST(substr(completed_at,15,2) AS INTEGER)/15)*15) AS at,
      COUNT(*) AS count
    FROM ballots
    GROUP BY substr(completed_at,1,14),(CAST(substr(completed_at,15,2) AS INTEGER)/15)
    ORDER BY at`).all().map(row => ({ at: row.at, count: Number(row.count || 0) }));
  const boothHourly = db.prepare(`SELECT bl.booth_id, substr(bl.completed_at,1,13) || ':00:00Z' AS hour, COUNT(*) AS count
    FROM ballots bl JOIN booths b ON b.id=bl.booth_id
    WHERE b.enabled=1
    GROUP BY bl.booth_id, substr(bl.completed_at,1,13) ORDER BY hour,bl.booth_id`).all();
  const boothSessionHourly = db.prepare(`SELECT bs.booth_id,
      substr(COALESCE(bs.completed_at,bs.cancelled_at,bs.started_at),1,13) || ':00:00Z' AS hour,
      COUNT(*) AS sessions,
      SUM(CASE WHEN bs.status='COMPLETED' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN bs.status IN ('CANCELLED','EXPIRED') THEN 1 ELSE 0 END) AS cancelled,
      AVG(CASE WHEN bs.status='COMPLETED' AND bs.completed_at IS NOT NULL THEN (julianday(bs.completed_at)-julianday(bs.started_at))*86400.0 END) AS avg_duration_seconds
    FROM booth_sessions bs JOIN booths b ON b.id=bs.booth_id
    WHERE b.enabled=1
    GROUP BY bs.booth_id, substr(COALESCE(bs.completed_at,bs.cancelled_at,bs.started_at),1,13)
    ORDER BY hour,bs.booth_id`).all().map(row => ({
      ...row, sessions: Number(row.sessions || 0), completed: Number(row.completed || 0),
      cancelled: Number(row.cancelled || 0), avgDurationSeconds: Number(row.avg_duration_seconds || 0)
    }));
  const alerts = db.prepare('SELECT * FROM incidents WHERE resolved=0 ORDER BY id DESC LIMIT 50').all();
  const recentEvents = db.prepare('SELECT * FROM audit_events ORDER BY id DESC LIMIT 24').all().map(row => ({ ...row, ...classifyAuditAction(row.action) }));
  const positionParticipation = db.prepare(`SELECT p.id,p.title,p.sort_order,COUNT(bc.ballot_id) AS completed
    FROM positions p LEFT JOIN ballot_choices bc ON bc.position_id=p.id
    WHERE p.enabled=1 GROUP BY p.id ORDER BY p.sort_order`).all().map(row => ({ ...row, completed: Number(row.completed || 0) }));
  const statusBreakdown = [
    { label: 'Completed', value: totalBallots, color: '#1AAB40' },
    { label: 'Voting now', value: activeSessions, color: '#118DFF' },
    { label: 'Ready', value: readySessions, color: '#744EC2' },
    { label: 'Cancelled / expired', value: cancelledSessions, color: '#E66C37' }
  ];

  const startedAtMs = Date.parse(election.startsAt);
  const endsAtMs = Date.parse(election.endsAt);
  const elapsedHours = Number.isFinite(startedAtMs) ? Math.max((now-startedAtMs)/3600000, 0.01) : 0;
  const timeRemainingSeconds = Number.isFinite(endsAtMs) ? Math.max(0, Math.round((endsAtMs-now)/1000)) : 0;
  const remainingVoters = Math.max(0, election.expectedVoters-totalBallots);
  const remainingHours = Math.max(timeRemainingSeconds/3600, 0);
  const overallRatePerHour = elapsedHours > 0 ? totalBallots/elapsedHours : 0;
  const recentRatePerHour = recent60 > 0 ? recent60 : (recent30 > 0 ? recent30*2 : recent15*4);
  const planningRatePerHour = recentRatePerHour > 0 ? recentRatePerHour : overallRatePerHour;
  const requiredRatePerHour = remainingHours > 0 ? remainingVoters/remainingHours : (remainingVoters > 0 ? remainingVoters : 0);
  const planningBallotSeconds = averageCompletionSeconds > 0 ? Math.max(25,averageCompletionSeconds) : 55;
  const capacityBooths = booths.filter(b => b.online && b.audioReady && !b.operatorLocked);
  const theoreticalCapacityPerHour = capacityBooths.reduce((sum,b)=>sum+(3600/Math.max(25,b.avgDurationSeconds||planningBallotSeconds))*0.72,0);
  const projectedHoursRemaining = planningRatePerHour > 0 ? remainingVoters/planningRatePerHour : null;
  const projectedFinishAt = projectedHoursRemaining === null ? null : new Date(now+projectedHoursRemaining*3600000).toISOString();
  const capacityMargin = requiredRatePerHour > 0 ? ((Math.max(planningRatePerHour,theoreticalCapacityPerHour)-requiredRatePerHour)/requiredRatePerHour)*100 : 100;
  const completionForecast = remainingVoters === 0 ? 'complete' : (capacityMargin >= 20 ? 'healthy' : capacityMargin >= 0 ? 'watch' : 'risk');

  const stateCounts = {
    total: booths.length,
    online: booths.filter(b=>b.online).length,
    degraded: booths.filter(b=>b.connectionState==='degraded').length,
    offline: booths.filter(b=>!b.online).length,
    ready: booths.filter(b=>b.online&&!b.operatorLocked&&b.state==='READY').length,
    voting: booths.filter(b=>b.online&&!b.operatorLocked&&b.state==='ACTIVE').length,
    completing: booths.filter(b=>b.online&&b.state==='COMPLETE').length,
    paused: booths.filter(b=>b.online&&b.state==='PAUSED').length,
    locked: booths.filter(b=>b.operatorLocked||b.state==='LOCKED').length,
    audioNotReady: booths.filter(b=>!b.audioReady).length
  };

  const operationalRisks = [];
  if (stateCounts.offline) operationalRisks.push({ severity:'critical', category:'Booth connectivity', boothId:null, detail:`${stateCounts.offline} active booth${stateCounts.offline===1?' is':'s are'} offline.` });
  if (stateCounts.degraded) operationalRisks.push({ severity:'warning', category:'Booth connectivity', boothId:null, detail:`${stateCounts.degraded} booth${stateCounts.degraded===1?' has':'s have'} a delayed heartbeat and may need a network check.` });
  if (stateCounts.audioNotReady) operationalRisks.push({ severity:'warning', category:'Audio readiness', boothId:null, detail:`${stateCounts.audioNotReady} booth${stateCounts.audioNotReady===1?' has':'s have'} not completed the sound test.` });
  if (stateCounts.locked) operationalRisks.push({ severity:'warning', category:'Officer lock', boothId:null, detail:`${stateCounts.locked} booth${stateCounts.locked===1?' is':'s are'} deliberately locked by a polling officer.` });
  if (completionForecast === 'risk') operationalRisks.push({ severity:'critical', category:'Completion forecast', boothId:null, detail:`Current capacity is below the required pace of ${requiredRatePerHour.toFixed(1)} voters per hour.` });
  else if (completionForecast === 'watch') operationalRisks.push({ severity:'warning', category:'Completion forecast', boothId:null, detail:`Capacity margin is narrow (${capacityMargin.toFixed(1)}%). Keep all available booths online.` });
  booths.filter(b=>b.avgDurationSeconds>90).sort((a,b)=>b.avgDurationSeconds-a.avgDurationSeconds).slice(0,3)
    .forEach(b=>operationalRisks.push({severity:'warning',category:'Slow ballot completion',boothId:b.id,detail:`${b.label} averages ${Math.round(b.avgDurationSeconds)} seconds per completed ballot.`}));
  booths.filter(b=>b.sessions>=5 && b.cancelled/b.sessions>0.1).sort((a,b)=>(b.cancelled/b.sessions)-(a.cancelled/a.sessions)).slice(0,3)
    .forEach(b=>operationalRisks.push({severity:'warning',category:'Cancellation rate',boothId:b.id,detail:`${b.label} has ${b.cancelled} cancelled or expired sessions out of ${b.sessions}.`}));

  const databaseBytes = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
  const value = {
    election, totalBallots, totalSessions, totalChoices, activeSessions, readySessions, cancelledSessions,
    sessionsWithChoices, averageCompletionSeconds, booths, alerts, recentEvents, positionParticipation,
    statusBreakdown, trend15, boothHourly, boothSessionHourly, operationalRisks, stateCounts,
    archivedBooths, archivedBoothBallots,
    capacity: {
      expectedVoters:election.expectedVoters, remainingVoters, recent15, recent30, recent60,
      recentRatePerHour, overallRatePerHour, planningRatePerHour, requiredRatePerHour,
      theoreticalCapacityPerHour, capacityMargin, capacityBooths:capacityBooths.length,
      timeRemainingSeconds, projectedFinishAt, completionForecast, planningBallotSeconds
    },
    expectedRemaining: remainingVoters,
    turnout: election.expectedVoters > 0 ? (totalBallots / election.expectedVoters) * 100 : 0,
    hourly: hourRows,
    system: {
      serverUptimeSeconds: Math.round(process.uptime()), databaseBytes,
      onlineBooths: stateCounts.online, degradedBooths: stateCounts.degraded,
      audioReadyBooths: booths.filter(b => b.audioReady).length,
      enabledBooths: booths.length, archivedBooths, lastUpdatedAt: nowIso(),
      dashboardCacheMs: DASHBOARD_CACHE_MS
    }
  };
  if (useCache) dashboardCache = { expiresAt: now + DASHBOARD_CACHE_MS, value };
  return value;
}

function auditData(options = {}) {
  const full = options.full === true;
  const eventsDesc = db.prepare(full ? 'SELECT * FROM audit_events ORDER BY id DESC' : 'SELECT * FROM audit_events ORDER BY id DESC LIMIT 5000').all();
  const events = (full ? eventsDesc : eventsDesc.slice(0, 500)).map(row => ({ ...row, ...classifyAuditAction(row.action) }));
  const allClassified = eventsDesc.map(row => ({ ...row, ...classifyAuditAction(row.action) }));
  const categoryMap = new Map();
  const actorMap = new Map();
  const hourlyMap = new Map();
  for (const row of allClassified) {
    categoryMap.set(row.category, (categoryMap.get(row.category) || 0) + 1);
    actorMap.set(row.actor, (actorMap.get(row.actor) || 0) + 1);
    const parsed = Date.parse(row.at);
    if (!Number.isFinite(parsed) || parsed < Date.now() - 24 * 60 * 60 * 1000) continue;
    const hour = new Date(Math.floor(parsed / 3600000) * 3600000).toISOString();
    const item = hourlyMap.get(hour) || { hour, info: 0, warning: 0, critical: 0 };
    item[row.severity] += 1;
    hourlyMap.set(hour, item);
  }

  const chainRows = db.prepare('SELECT * FROM audit_events ORDER BY id').all();
  let previousHash = 'GENESIS';
  let valid = true;
  let firstBrokenId = null;
  for (const row of chainRows) {
    const calculated = crypto.createHash('sha256').update(`${row.previous_hash}|${row.at}|${row.actor}|${row.role}|${row.action}|${row.detail}`).digest('hex');
    if (row.previous_hash !== previousHash || calculated !== row.event_hash) {
      valid = false; firstBrokenId = row.id; break;
    }
    previousHash = row.event_hash;
  }

  const incidents = db.prepare(full ? 'SELECT * FROM incidents ORDER BY id DESC' : 'SELECT * FROM incidents ORDER BY id DESC LIMIT 100').all();
  const unresolved = incidents.filter(row => !row.resolved);
  const configurationChanges = events.filter(row => ['Election Configuration','Candidate Configuration','Governance & Recovery'].includes(row.category)).slice(0, 12);
  return {
    events,
    incidents,
    configurationChanges,
    hourly: [...hourlyMap.values()].sort((a, b) => a.hour.localeCompare(b.hour)),
    categories: [...categoryMap.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value),
    actors: [...actorMap.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 8),
    summary: {
      total: allClassified.length,
      critical: allClassified.filter(row => row.severity === 'critical').length,
      warning: allClassified.filter(row => row.severity === 'warning').length,
      failed: allClassified.filter(row => /(FAILED|DENIED|ERROR|INVALID)/.test(String(row.action).toUpperCase())).length,
      cancellations: allClassified.filter(row => /CANCEL|EXPIRED/.test(String(row.action).toUpperCase())).length,
      configuration: allClassified.filter(row => /SETTING|CONFIG|ELECTION_|CANDIDATE_LIST/.test(String(row.action).toUpperCase())).length,
      boothEvents: allClassified.filter(row => row.category === 'Booth Operations').length,
      boothRemovals: allClassified.filter(row => /BOOTH_(ARCHIVED|DELETED|DISABLED)/.test(String(row.action).toUpperCase())).length,
      unresolvedIncidents: unresolved.length
    },
    chain: {
      valid,
      checked: chainRows.length,
      firstBrokenId,
      headHash: previousHash,
      algorithm: 'SHA-256'
    },
    generatedAt: nowIso()
  };
}
function resultData(force = false) {
  const election = electionSummary();
  const allowed = ['CLOSED','VERIFICATION','PUBLISHED'].includes(election.status);
  if (!force && !allowed) return { locked:true, status:election.status, message:'Candidate totals remain locked while voting is active.' };
  const positions = db.prepare('SELECT * FROM positions WHERE enabled=1 ORDER BY sort_order').all();
  const totalBallots = Number(db.prepare('SELECT COUNT(*) AS n FROM ballots').get().n || 0);
  const results = positions.map(position => {
    const raw = db.prepare(`SELECT c.id,c.candidate_number,c.name,c.department,c.photo,c.status,c.is_nota AS isNota,COUNT(bc.ballot_id) AS votes
      FROM candidates c LEFT JOIN ballot_choices bc ON bc.candidate_id=c.id
      WHERE c.position_id=? AND c.status<>'archived' GROUP BY c.id ORDER BY c.is_nota,c.candidate_number`).all(position.id);
    const candidates = raw.map(c => { const votes=Number(c.votes||0); return {...c,isNota:!!c.isNota,votes,share:totalBallots>0?votes*100/totalBallots:0}; });
    const nota = candidates.find(c=>c.isNota) || null;
    const real = candidates.filter(c=>!c.isNota);
    const realMax = real.length ? Math.max(...real.map(c=>c.votes)) : 0;
    const leaders = real.filter(c=>c.votes===realMax);
    const notaHighest = !!nota && totalBallots>0 && nota.votes >= realMax;
    const tie = totalBallots===0 || (!notaHighest && leaders.length!==1);
    const winner = (!tie && !notaHighest) ? leaders[0] : null;
    const recordedChoices = candidates.reduce((sum,c)=>sum+c.votes,0);
    const runnerUpVotes = real.filter(c=>!winner || c.id!==winner.id).reduce((m,c)=>Math.max(m,c.votes),0);
    return { id:position.id,title:position.title,totalBallots,candidates,nota,notaHighest,tie,noVotes:totalBallots===0,winner,
      winningMargin:winner?winner.votes-runnerUpVotes:0,reconciled:recordedChoices===totalBallots,recordedChoices };
  });
  const totalChoices=Number(db.prepare('SELECT COUNT(*) AS n FROM ballot_choices').get().n||0);
  const expectedChoices=totalBallots*positions.length;
  return { locked:false,status:election.status,totalBallots,totalChoices,expectedChoices,reconciled:totalChoices===expectedChoices&&results.every(p=>p.reconciled),positions:results };
}

function ballotRegisterData() {
  const expectedPostings = Number(db.prepare('SELECT COUNT(*) AS n FROM positions WHERE enabled=1').get().n || 0);
  return db.prepare(`SELECT b.id,b.booth_id AS boothId,COALESCE(bo.label,b.booth_id) AS boothLabel,b.completed_at AS completedAt,
      b.integrity_hash AS integrityHash,COUNT(bc.position_id) AS choiceCount
    FROM ballots b LEFT JOIN booths bo ON bo.id=b.booth_id LEFT JOIN ballot_choices bc ON bc.ballot_id=b.id
    GROUP BY b.id ORDER BY b.completed_at,b.id`).all().map(row => ({
      ...row,
      choiceCount:Number(row.choiceCount||0),
      expectedPostings,
      reconciled:Number(row.choiceCount||0)===expectedPostings
    }));
}

function currentElectionSnapshot(actor = 'system', reason = 'manual archive') {
  const election = electionSummary();
  const results = { ...resultData(true), ballotRegister:ballotRegisterData() };
  const dashboard = dashboardData();
  const audit = auditData({ full:true });
  const payload = { election, results, dashboard, audit };
  const snapshotHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const existing = db.prepare('SELECT id FROM election_history WHERE snapshot_hash=?').get(snapshotHash);
  if (existing) return { id:existing.id, snapshotHash, created:false };
  const saved = db.prepare(`INSERT INTO election_history
    (election_name,election_mode,election_status,starts_at,ends_at,archived_at,archived_by,reason,total_ballots,expected_voters,result_json,dashboard_json,audit_json,snapshot_hash)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      election.electionName,election.mode,election.status,election.startsAt,election.endsAt,nowIso(),actor,clip(reason,300),
      Number(results.totalBallots||0),Number(election.expectedVoters||0),JSON.stringify(results),JSON.stringify(dashboard),JSON.stringify(audit),snapshotHash
    );
  return { id:Number(saved.lastInsertRowid), snapshotHash, created:true };
}
function historyList() {
  return db.prepare(`SELECT id,election_name AS electionName,election_mode AS mode,election_status AS status,starts_at AS startsAt,ends_at AS endsAt,
    archived_at AS archivedAt,archived_by AS archivedBy,reason,total_ballots AS totalBallots,expected_voters AS expectedVoters,snapshot_hash AS snapshotHash
    FROM election_history ORDER BY id DESC`).all();
}
function historyRecord(id) {
  const row = db.prepare('SELECT * FROM election_history WHERE id=?').get(id);
  if (!row) return null;
  return { id:row.id, electionName:row.election_name, mode:row.election_mode, status:row.election_status, startsAt:row.starts_at, endsAt:row.ends_at,
    archivedAt:row.archived_at, archivedBy:row.archived_by, reason:row.reason, totalBallots:row.total_ballots, expectedVoters:row.expected_voters,
    results:safeJson(row.result_json), dashboard:safeJson(row.dashboard_json), audit:safeJson(row.audit_json), snapshotHash:row.snapshot_hash };
}
function sendDownload(res, filename, contentType, buffer) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${String(filename).replace(/["\r\n]/g,'-')}"`,
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(data);
}
function candidateReportImages(results) {
  const images = {};
  for (const position of results.positions || []) for (const candidate of position.candidates || []) {
    if (candidate.isNota || !candidate.photo) continue;
    const relative = String(candidate.photo).replace(/^\/+/, '');
    const filePath = path.resolve(PUBLIC_DIR, relative);
    if (!filePath.startsWith(path.resolve(PUBLIC_DIR) + path.sep) || !/\.jpe?g$/i.test(filePath) || !fs.existsSync(filePath)) continue;
    try { images[candidate.id] = fs.readFileSync(filePath); } catch {}
  }
  return images;
}
function reportContext(force = false) {
  const election = electionSummary();
  const results = resultData(force);
  if (results.locked) return { error:results.message || 'Results are locked.' };
  results.ballotRegister = ballotRegisterData();
  return { election, results, dashboard:dashboardData(), audit:auditData({ full:true }),
    logoJpeg:fs.readFileSync(path.join(PUBLIC_DIR,'assets','sankara-logo-report.jpg')), candidateImages:candidateReportImages(results) };
}
function buildPackageFromHistory(record) {
  const election = { electionName:record.electionName, mode:record.mode, status:record.status, startsAt:record.startsAt, endsAt:record.endsAt, expectedVoters:record.expectedVoters };
  return reports.buildElectionPackage({ election, results:record.results, dashboard:record.dashboard, audit:record.audit, logoJpeg:fs.readFileSync(path.join(PUBLIC_DIR,'assets','sankara-logo-report.jpg')) });
}

async function createBackup(reason = 'manual') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(BACKUP_DIR, `election-${stamp}-${reason}.db`);
  await backupDatabase(db, dest);
  return dest;
}

function safeBackupFilename(value) {
  const name = path.basename(String(value || '')).replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!name || !name.toLowerCase().endsWith('.db')) return null;
  return name.slice(0, 180);
}
function backupPathFromName(value) {
  const name = safeBackupFilename(value);
  if (!name) return null;
  const resolved = path.resolve(BACKUP_DIR, name);
  return resolved.startsWith(path.resolve(BACKUP_DIR) + path.sep) ? resolved : null;
}
function validateBackupFile(filePath) {
  let candidate = null;
  try {
    candidate = new DatabaseSync(filePath);
    candidate.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
    const quickCheck = candidate.prepare('PRAGMA quick_check').get()?.quick_check;
    if (quickCheck !== 'ok') throw new Error(`SQLite validation failed: ${quickCheck || 'unknown error'}`);
    const tables = new Set(candidate.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const required = ['meta','positions','candidates','booths','booth_sessions','session_choices','ballots','ballot_choices','audit_events'];
    const missing = required.filter(name => !tables.has(name));
    if (missing.length) throw new Error(`This is not a compatible Sankara election backup. Missing: ${missing.join(', ')}`);
    const foreignKeyErrors = candidate.prepare('PRAGMA foreign_key_check').all().length;
    if (foreignKeyErrors) throw new Error(`Backup contains ${foreignKeyErrors} foreign-key error(s).`);
    const counts = {
      ballots:Number(candidate.prepare('SELECT COUNT(*) AS n FROM ballots').get().n || 0),
      choices:Number(candidate.prepare('SELECT COUNT(*) AS n FROM ballot_choices').get().n || 0),
      booths:Number(candidate.prepare('SELECT COUNT(*) AS n FROM booths WHERE enabled=1').get().n || 0),
      positions:Number(candidate.prepare('SELECT COUNT(*) AS n FROM positions WHERE enabled=1').get().n || 0)
    };
    const version = candidate.prepare("SELECT value FROM meta WHERE key='app_version'").get()?.value || 'legacy';
    return { ok:true, quickCheck, foreignKeyErrors, counts, version };
  } finally { try { candidate?.close(); } catch {} }
}
function listBackupFiles() {
  return fs.readdirSync(BACKUP_DIR, { withFileTypes:true })
    .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.db'))
    .map(entry => {
      const filePath = path.join(BACKUP_DIR, entry.name);
      const stat = fs.statSync(filePath);
      return { name:entry.name, bytes:stat.size, modifiedAt:stat.mtime.toISOString() };
    })
    .sort((a,b) => b.modifiedAt.localeCompare(a.modifiedAt));
}
function removeSqliteSidecars(databasePath) {
  for (const suffix of ['-wal','-shm']) { try { fs.rmSync(`${databasePath}${suffix}`, { force:true }); } catch {} }
}
async function restoreDatabaseFromFile(sourcePath, auth, ip) {
  validateBackupFile(sourcePath);
  const currentStatus = getElectionStatus();
  if (['LIVE','CLOSING'].includes(currentStatus)) {
    const error = new Error('Pause or end the election before restoring a backup.');
    error.code = 'RESTORE_LIVE_BLOCKED';
    throw error;
  }
  maintenanceMode = true;
  let safetyBackup = null;
  let restored = false;
  let replacementPath = null;
  try {
    safetyBackup = await createBackup('pre-restore');
    replacementPath = `${DB_PATH}.restore-${process.pid}-${Date.now()}`;
    fs.copyFileSync(sourcePath, replacementPath);
    validateBackupFile(replacementPath);
    try { db?.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
    try { db?.close(); } catch {}
    db = null;
    removeSqliteSidecars(DB_PATH);
    fs.rmSync(DB_PATH, { force:true });
    fs.renameSync(replacementPath, DB_PATH);
    replacementPath = null;
    db = openElectionDatabase();
    initDb();
    const restoredValidation = validateBackupFile(DB_PATH);
    boothPresence.clear();
    invalidateDashboardCache();
    audit(auth.username, auth.role, 'BACKUP_RESTORED', `${path.basename(sourcePath)} restored; safety backup ${path.basename(safetyBackup)}`, ip);
    restored = true;
    return { ok:true, restored:path.basename(sourcePath), safetyBackup:path.basename(safetyBackup), validation:restoredValidation, signInAgain:true };
  } catch (error) {
    if (safetyBackup && fs.existsSync(safetyBackup)) {
      try {
        try { db?.close(); } catch {}
        db = null;
        removeSqliteSidecars(DB_PATH);
        fs.rmSync(DB_PATH, { force:true });
        fs.copyFileSync(safetyBackup, DB_PATH);
        db = openElectionDatabase();
        initDb();
        boothPresence.clear();
      } catch (rollbackError) {
        console.error('Backup restore rollback failed:', rollbackError);
      }
    }
    throw error;
  } finally {
    if (replacementPath) { try { fs.rmSync(replacementPath, { force:true }); } catch {} }
    maintenanceMode = false;
    if (!restored) invalidateDashboardCache();
  }
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const ip = getIp(req);

  if (pathname === '/api/public/health' && req.method === 'GET') {
    const databaseBytes = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    const walBytes = fs.existsSync(`${DB_PATH}-wal`) ? fs.statSync(`${DB_PATH}-wal`).size : 0;
    return json(res, maintenanceMode ? 503 : 200, {
      ok:!maintenanceMode, appVersion:APP_VERSION, maintenance:maintenanceMode, serverTime:nowIso(), uptimeSeconds:Math.round(process.uptime()),
      eventLoopLagMs:Math.round(eventLoopLagMs), activeApiRequests, lastApiDurationMs:Math.round(lastApiDurationMs), databaseBytes, walBytes
    });
  }

  if (pathname === '/api/public/election' && req.method === 'GET') {
    return json(res, 200, { election: electionSummary(), positions: listPositionsWithCandidates().map(p => ({ id: p.id, title: p.title, order: p.order, candidateCount: p.candidates.length })) });
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    if (!allowLogin(ip)) return json(res, 429, { error: 'Too many failed attempts. Try again in five minutes.' });
    const body = await readBody(req);
    const username = clip(body.username, 80);
    const password = String(body.password || '');
    let role = null;
    if (username === config.adminUser && verifySecret(password, config.adminPasswordHash)) role = 'admin';
    if (username === config.officerUser && verifySecret(password, config.officerPinHash)) role = 'officer';
    if (!role) {
      failedLogin(ip); audit(username || 'unknown', 'anonymous', 'LOGIN_FAILED', 'Invalid credentials', ip);
      return json(res, 401, { error: 'Invalid username or password.' });
    }
    loginAttempts.delete(ip);
    const session = createLoginSession(role, username);
    audit(username, role, 'LOGIN_SUCCESS', 'Signed in', ip);
    return json(res, 200, { role, username, csrf: session.csrf }, {
      'Set-Cookie': `sid=${encodeURIComponent(session.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${isSecureRequest(req) ? '; Secure' : ''}`
    });
  }
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const auth = getLoginSession(req);
    const token = parseCookies(req).sid;
    if (token) sessions.delete(token);
    if (auth) audit(auth.username, auth.role, 'LOGOUT', 'Signed out', ip);
    return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const auth = getLoginSession(req);
    return json(res, 200, auth ? { authenticated: true, role: auth.role, username: auth.username, csrf: auth.csrf } : { authenticated: false });
  }

  if (pathname === '/api/booth/heartbeat' && req.method === 'POST') {
    const booth = requireBooth(req, res); if (!booth) return;
    return json(res, 200, { ok: true, serverTime: nowIso() });
  }

  if (pathname === '/api/booth/state' && req.method === 'GET') {
    let booth = requireBooth(req, res); if (!booth) return;
    booth = normalizeCompletedBooth(booth);
    let automaticStartError = '';
    if (booth && booth.state === 'LOCKED' && !booth.operator_locked) {
      const automatic = tryAutomaticBoothStart(booth.id, booth.id, ip);
      booth = automatic.booth || booth;
      automaticStartError = automatic.error || '';
    }
    const election = electionSummary();
    let active = null;
    if (booth.current_session_id) active = getSessionProgress(booth.current_session_id);
    if (active && active.session.status !== 'ACTIVE') active = null;
    const completionReview = booth.state === 'COMPLETE' && booth.current_session_id
      ? getCompletionReview(booth.current_session_id)
      : null;
    return json(res, 200, {
      booth: { id: booth.id, label: booth.label, state: booth.state, currentSessionId: booth.current_session_id,
        audioReady: !!booth.audio_ready, appVersion: booth.app_version, operatorLocked: !!booth.operator_locked },
      election,
      automaticStartError,
      session: active ? {
        id: active.session.id, status: active.session.status, choicesCount: active.choices.length,
        positionsCount: active.positionsCount, nextPosition: active.nextPosition
      } : null,
      completionReview
    });
  }
  if (pathname === '/api/booth/audio-ready' && req.method === 'POST') {
    const booth = requireBooth(req, res); if (!booth) return;
    db.prepare('UPDATE booths SET audio_ready=1 WHERE id=?').run(booth.id);
    touchBooth(booth.id, true);
    audit(booth.id, 'booth', 'AUDIO_READY', 'Booth audio test passed', ip);
    const automatic = tryAutomaticBoothStart(booth.id, booth.id, ip);
    return json(res, 200, { ok: true, autoStarted: automatic.started, sessionId: automatic.sessionId || null });
  }
  if (pathname === '/api/booth/start' && req.method === 'POST') {
    let booth = requireBooth(req, res); if (!booth) return;
    booth = normalizeCompletedBooth(booth);
    const election = electionSummary();
    if (election.status !== 'LIVE') return json(res, 409, { error: 'A new voting session can start only while the election is Live.' });
    if (!booth.enabled) return json(res, 403, { error: 'This booth is disabled.' });
    if (!booth.audio_ready) return json(res, 409, { error: 'Run the audio test before starting voting.' });
    if (booth.operator_locked || booth.state !== 'READY' || booth.current_session_id) return json(res, 409, { error: 'Open this booth from Polling Officer operations before voting starts.' });
    const validation = validateCandidateList();
    if (validation) return json(res, 409, { error: validation });
    try {
      const sessionId = createAnonymousBoothSession(booth.id);
      audit(booth.id, 'booth', 'VOTING_STARTED', `${booth.id} student pressed Start Voting`, ip);
      return json(res, 200, { ok: true, sessionId });
    } catch (error) {
      return json(res, 409, { error: error.message });
    }
  }
  const selectMatch = pathname.match(/^\/api\/booth\/sessions\/([^/]+)\/select$/);
  if (selectMatch && req.method === 'POST') {
    const booth = requireBooth(req, res); if (!booth) return;
    const sessionId = selectMatch[1];
    const body = await readBody(req);
    const positionId = clip(body.positionId, 80);
    const candidateId = clip(body.candidateId, 120);
    const requestId = clip(body.requestId, 120) || null;
    if (requestId) {
      const repeatedRequest = db.prepare(`SELECT sc.session_id,sc.position_id,sc.candidate_id,bs.booth_id
        FROM session_choices sc JOIN booth_sessions bs ON bs.id=sc.session_id WHERE sc.request_id=?`).get(requestId);
      if (repeatedRequest) {
        if (repeatedRequest.booth_id === booth.id && repeatedRequest.session_id === sessionId && repeatedRequest.position_id === positionId && repeatedRequest.candidate_id === candidateId) {
          return json(res, 200, { accepted: true, repeated: true, ...getSelectionResponse(sessionId) });
        }
        return json(res, 409, { error: 'This request identifier has already been used.' });
      }
    }
    const election = electionSummary();
    if (!['LIVE','CLOSING'].includes(election.status)) return json(res, 409, { error: 'Voting is not open.' });
    const graceEnd = Date.parse(election.endsAt) + election.graceSeconds * 1000;
    if (Date.now() > graceEnd) return json(res, 409, { error: 'The two-minute grace period has ended.' });
    const session = db.prepare("SELECT * FROM booth_sessions WHERE id=? AND booth_id=? AND status='ACTIVE'").get(sessionId, booth.id);
    if (booth.state !== 'ACTIVE') return json(res, 409, { error: booth.state === 'PAUSED' ? 'This voting session is paused by the polling officer.' : 'This booth is not accepting a selection.' });
    if (!session || booth.current_session_id !== sessionId) return json(res, 409, { error: 'No active voting session.' });
    const candidate = db.prepare("SELECT * FROM candidates WHERE id=? AND position_id=? AND status='enabled'").get(candidateId, positionId);
    if (!candidate) return json(res, 400, { error: 'Invalid candidate selection.' });
    try {
      db.exec('BEGIN IMMEDIATE');
      const existing = db.prepare('SELECT candidate_id FROM session_choices WHERE session_id=? AND position_id=?').get(sessionId, positionId);
      if (existing) {
        db.exec('ROLLBACK');
        if (existing.candidate_id === candidateId) return json(res, 200, { accepted: true, repeated: true, ...getSelectionResponse(sessionId) });
        return json(res, 409, { error: 'A selection has already been recorded for this position.' });
      }
      const expectedPosition = db.prepare(`SELECT p.id FROM positions p
        WHERE p.enabled=1 AND NOT EXISTS (
          SELECT 1 FROM session_choices sc WHERE sc.session_id=? AND sc.position_id=p.id
        ) ORDER BY p.sort_order,p.id LIMIT 1`).get(sessionId);
      if (!expectedPosition || expectedPosition.id !== positionId) {
        db.exec('ROLLBACK');
        return json(res, 409, { error: 'This position is not currently active.' });
      }
      db.prepare('INSERT INTO session_choices(session_id,position_id,candidate_id,created_at,request_id) VALUES(?,?,?,?,?)')
        .run(sessionId, positionId, candidateId, nowIso(), requestId);
      const after = getSessionProgress(sessionId);
      let completed = false, ballotId = null;
      if (!after.nextPosition && after.choices.length === after.positionsCount) {
        ballotId = randomId('BLT-');
        const choiceSignature = after.choices.slice().sort((a,b)=>a.position_id.localeCompare(b.position_id))
          .map(c => `${c.position_id}:${c.candidate_id}`).join('|');
        const integrity = crypto.createHash('sha256').update(`${ballotId}|${sessionId}|${booth.id}|${choiceSignature}`).digest('hex');
        const completedAt = nowIso();
        db.prepare('INSERT INTO ballots(id,session_id,booth_id,completed_at,integrity_hash) VALUES(?,?,?,?,?)')
          .run(ballotId, sessionId, booth.id, completedAt, integrity);
        const insertChoice = db.prepare('INSERT INTO ballot_choices(ballot_id,position_id,candidate_id) VALUES(?,?,?)');
        after.choices.forEach(c => insertChoice.run(ballotId, c.position_id, c.candidate_id));
        db.prepare("UPDATE booth_sessions SET status='COMPLETED',completed_at=? WHERE id=?").run(completedAt, sessionId);
        db.prepare("UPDATE booths SET state='COMPLETE' WHERE id=?").run(booth.id);
        completed = true;
        audit(booth.id, 'booth', 'BALLOT_COMPLETED', `Anonymous ballot ${ballotId} completed`, ip);
      }
      db.exec('COMMIT');
      invalidateDashboardCache();
      return json(res, 200, {
        accepted: true, completed, ballotId,
        choicesCount: after.choices.length,
        positionsCount: after.positionsCount,
        nextPosition: after.nextPosition,
        completionReview: completed ? getCompletionReview(sessionId) : null
      });
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      incident('critical', 'BALLOT_WRITE_FAILED', error.message, booth.id);
      return json(res, 500, { error: 'The selection could not be confirmed. Please call the polling officer.' });
    }
  }
  const finishMatch = pathname.match(/^\/api\/booth\/sessions\/([^/]+)\/finish-display$/);
  if (finishMatch && req.method === 'POST') {
    const booth = requireBooth(req, res); if (!booth) return;
    const session = db.prepare("SELECT * FROM booth_sessions WHERE id=? AND booth_id=? AND status='COMPLETED'").get(finishMatch[1], booth.id);
    if (!session) {
      const current = db.prepare('SELECT state,current_session_id FROM booths WHERE id=?').get(booth.id);
      if (current?.state === 'LOCKED' && !current.current_session_id) return json(res, 200, { ok: true, alreadyReady: true });
      return json(res, 409, { error: 'Completed session not found.' });
    }
    const current = db.prepare('SELECT state,current_session_id,operator_locked FROM booths WHERE id=?').get(booth.id);
    if (current?.current_session_id === session.id) {
      db.prepare("UPDATE booths SET state='LOCKED',current_session_id=NULL,operator_locked=0,paused_from_state=NULL WHERE id=? AND current_session_id=?")
        .run(booth.id, session.id);
    }
    const automatic = tryAutomaticBoothStart(booth.id, booth.id, ip);
    return json(res, 200, { ok:true, autoReady:automatic.started, operatorLocked:!!automatic.booth?.operator_locked, error:automatic.error||'' });
  }

  if (pathname === '/api/officer/overview' && req.method === 'GET') {
    const auth = requireRole(req, res, ['officer','admin']); if (!auth) return;
    return json(res, 200, dashboardData());
  }
  const activateMatch = pathname.match(/^\/api\/officer\/booths\/([^/]+)\/(activate|authorize|pause|resume)$/);
  if (activateMatch && req.method === 'POST') {
    const auth = requireRole(req, res, ['officer','admin']); if (!auth) return;
    const boothId = activateMatch[1]; const action = activateMatch[2];
    const election = electionSummary();
    let booth = db.prepare('SELECT * FROM booths WHERE id=? AND enabled=1').get(boothId);
    booth = normalizeCompletedBooth(booth);
    if (!booth) return json(res, 404, { error:'Booth not found.' });
    if (action === 'activate' || action === 'authorize') {
      if (election.status !== 'LIVE') return json(res, 409, { error:'Booths can be opened only while the election is Live.' });
      if (!booth.audio_ready) return json(res, 409, { error:'Run the sound test on this booth before opening it.' });
      if (booth.current_session_id || booth.state === 'ACTIVE') return json(res, 409, { error:'This booth already has an active voter.' });
      const validation = validateCandidateList(); if (validation) return json(res,409,{error:validation});
      db.prepare("UPDATE booths SET operator_locked=0,state='READY',current_session_id=NULL,paused_from_state=NULL WHERE id=?").run(boothId);
      audit(auth.username, auth.role, 'BOOTH_OPENED', `${boothId} opened after manual attendance verification`, ip);
      return json(res, 200, { ok:true, state:'READY' });
    }
    if (action === 'pause') {
      if (!['READY','ACTIVE'].includes(booth.state)) return json(res,409,{error:'Only a ready or active booth can be paused.'});
      db.prepare("UPDATE booths SET paused_from_state=?,state='PAUSED' WHERE id=?").run(booth.state,boothId);
      audit(auth.username,auth.role,'BOOTH_PAUSED',`${boothId} paused`,ip);return json(res,200,{ok:true,state:'PAUSED'});
    }
    if (action === 'resume') {
      if (booth.state!=='PAUSED') return json(res,409,{error:'This booth is not paused.'});
      const restore=booth.current_session_id?'ACTIVE':(booth.paused_from_state==='READY'?'READY':'LOCKED');
      db.prepare("UPDATE booths SET state=?,paused_from_state=NULL WHERE id=?").run(restore,boothId);
      audit(auth.username,auth.role,'BOOTH_RESUMED',`${boothId} resumed as ${restore}`,ip);return json(res,200,{ok:true,state:restore});
    }
  }

  const lockMatch = pathname.match(/^\/api\/officer\/booths\/([^/]+)\/(lock|cancel)$/);
  if (lockMatch && req.method === 'POST') {
    const auth = requireRole(req, res, ['officer','admin']); if (!auth) return;
    const [ , boothId, action ] = lockMatch;
    const booth = db.prepare('SELECT * FROM booths WHERE id=?').get(boothId);
    if (!booth) return json(res, 404, { error: 'Booth not found.' });
    if (booth.current_session_id) {
      db.prepare("UPDATE booth_sessions SET status='CANCELLED',cancelled_at=? WHERE id=? AND status='ACTIVE'").run(nowIso(), booth.current_session_id);
    }
    db.prepare("UPDATE booths SET state='LOCKED',current_session_id=NULL,operator_locked=1 WHERE id=?").run(boothId);
    audit(auth.username, auth.role, action === 'cancel' ? 'SESSION_CANCELLED' : 'BOOTH_LOCKED', `${boothId} ${action}`, ip);
    return json(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/dashboard' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    return json(res, 200, dashboardData());
  }
  if (pathname === '/api/admin/booths' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const httpOrigin = publicOrigin(req, false);
    const httpsAvailable = fs.existsSync(TLS_KEY_PATH) && fs.existsSync(TLS_CERT_PATH);
    const httpsOrigin = httpsAvailable ? publicOrigin(req, true) : null;
    const booths = db.prepare("SELECT * FROM booths WHERE enabled=1 ORDER BY CAST(substr(id,2) AS INTEGER),id").all().map(normalizeCompletedBooth).map(b => {
      const query = `booth=${encodeURIComponent(b.id)}&key=${encodeURIComponent(b.device_key)}`;
      return {
        id: b.id, label: b.label, enabled: !!b.enabled, state: b.state, audioReady: !!b.audio_ready,
        operatorLocked: !!b.operator_locked, choicesCount: b.current_session_id ? (getSessionProgress(b.current_session_id)?.choices.length || 0) : 0,
        lastSeen: b.last_seen, appVersion: b.app_version,
        url: `${httpOrigin}/booth.html?${query}`,
        secureUrl: httpsOrigin ? `${httpsOrigin}/booth.html?${query}` : null,
        displayUrl: `${httpsOrigin || httpOrigin}/booth.html?booth=${encodeURIComponent(b.id)}&key=••••••••`
      };
    });
    return json(res, 200, {
      booths,
      archivedCount: Number(db.prepare('SELECT COUNT(*) AS n FROM booths WHERE enabled=0').get().n || 0),
      server: {
        lanIp: clip(process.env.LAN_HOST || config.lanHost || getLanAddresses()[0] || '127.0.0.1', 255),
        httpOrigin,
        httpsOrigin,
        httpsAvailable
      }
    });
  }
  if (pathname === '/api/admin/booths' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const body = await readBody(req);
    const requestedLabel = clip(body.label, 80);
    const rows = db.prepare('SELECT id FROM booths ORDER BY id').all();
    const used = new Set(rows.map(r => Number(String(r.id).replace(/\D/g, '')) || 0));
    let number = 1; while (used.has(number)) number++;
    const id = `B${String(number).padStart(2, '0')}`;
    const label = requestedLabel || `Booth ${String(number).padStart(2, '0')}`;
    const key = crypto.randomBytes(18).toString('hex');
    db.prepare("INSERT INTO booths(id,label,device_key,enabled,state,operator_locked) VALUES(?,?,?,1,'LOCKED',0)").run(id, label, key);
    audit(auth.username, auth.role, 'BOOTH_ADDED', `${id} added as ${label}`, ip);
    return json(res, 201, { ok: true, id });
  }
  const adminBoothMatch = pathname.match(/^\/api\/admin\/booths\/([^/]+)$/);
  if (adminBoothMatch && req.method === 'PUT') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const id = adminBoothMatch[1];
    const booth = db.prepare('SELECT * FROM booths WHERE id=?').get(id);
    if (!booth) return json(res, 404, { error: 'Booth not found.' });
    const body = await readBody(req);
    const label = clip(body.label, 60);
    if (label.length < 2) return json(res, 400, { error: 'Booth name must contain at least two characters.' });
    const duplicate = db.prepare('SELECT id FROM booths WHERE lower(label)=lower(?) AND id<>?').get(label, id);
    if (duplicate) return json(res, 409, { error: 'Another booth already uses this name.' });
    db.prepare('UPDATE booths SET label=? WHERE id=?').run(label, id);
    audit(auth.username, auth.role, 'BOOTH_RENAMED', `${id} renamed from ${booth.label} to ${label}`, ip);
    return json(res, 200, { ok: true, id, label });
  }
  if (adminBoothMatch && req.method === 'DELETE') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const id = adminBoothMatch[1];
    const booth = db.prepare('SELECT * FROM booths WHERE id=? AND enabled=1').get(id);
    if (!booth) return json(res, 404, { error: 'Active booth not found.' });
    let cancelledSession = false;
    let hasHistory = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      if (booth.current_session_id) {
        const changed = db.prepare("UPDATE booth_sessions SET status='CANCELLED',cancelled_at=? WHERE id=? AND status='ACTIVE'")
          .run(nowIso(), booth.current_session_id);
        cancelledSession = Number(changed.changes || 0) > 0;
      }
      hasHistory = Number(db.prepare('SELECT COUNT(*) AS n FROM booth_sessions WHERE booth_id=?').get(id).n || 0) > 0;
      if (hasHistory) {
        db.prepare("UPDATE booths SET enabled=0,state='LOCKED',current_session_id=NULL,audio_ready=0,last_seen=NULL,operator_locked=1,device_key=? WHERE id=?")
          .run(crypto.randomBytes(18).toString('hex'), id);
      } else {
        db.prepare('DELETE FROM booths WHERE id=?').run(id);
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      return json(res, 500, { error: 'The booth could not be removed safely.' });
    }
    const action = hasHistory ? 'BOOTH_ARCHIVED' : 'BOOTH_DELETED';
    const sessionNote = cancelledSession ? '; active anonymous session cancelled' : '';
    audit(auth.username, auth.role, action, `${id} removed from active operation${sessionNote}; all live views refreshed and device access revoked`, ip);
    return json(res, 200, { ok: true, archived: hasHistory, cancelledSession });
  }
  if (pathname === '/api/admin/positions' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    return json(res, 200, { positions:listAllPositionsWithCandidates(), frozen:isTruthy(meta('candidate_frozen')), electionStatus:getElectionStatus() });
  }
  if (pathname === '/api/admin/positions' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    if (isTruthy(meta('candidate_frozen')) || ['LIVE','CLOSING'].includes(getElectionStatus())) return json(res,409,{error:'Posting structure is frozen.'});
    const body=await readBody(req); const title=clip(body.title,120); const order=Math.max(1,integer(body.sortOrder,1));
    if(title.length<2)return json(res,400,{error:'Posting title must contain at least two characters.'});
    const base=title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,55)||'posting'; let id=base,n=2;
    while(db.prepare('SELECT 1 FROM positions WHERE id=?').get(id))id=`${base}-${n++}`;
    db.prepare('INSERT INTO positions(id,title,sort_order,enabled) VALUES(?,?,?,1)').run(id,title,order);
    const at=nowIso();
    db.prepare(`INSERT INTO candidates(id,position_id,candidate_number,name,department,photo,status,is_nota,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'enabled',1,?,?)`).run(`NOTA-${id}`,id,999,'None of the Above (NOTA)','NOTA','/assets/nota-symbol.svg',at,at);
    audit(auth.username,auth.role,'POSITION_ADDED',`${title} added as posting ${id} with protected NOTA`,ip);
    return json(res,201,{ok:true,id});
  }
  const positionMatch=pathname.match(/^\/api\/admin\/positions\/([^/]+)$/);
  if(positionMatch && req.method==='PUT'){
    const auth=requireRole(req,res,['admin']);if(!auth)return;
    if(isTruthy(meta('candidate_frozen')) || ['LIVE','CLOSING'].includes(getElectionStatus()))return json(res,409,{error:'Posting structure is frozen.'});
    const id=positionMatch[1],current=db.prepare('SELECT * FROM positions WHERE id=?').get(id);if(!current)return json(res,404,{error:'Posting not found.'});
    const body=await readBody(req),title=clip(body.title??current.title,120),order=Math.max(1,integer(body.sortOrder??current.sort_order,current.sort_order)),enabled=body.enabled===undefined?current.enabled:(body.enabled?1:0);
    if(title.length<2)return json(res,400,{error:'Posting title must contain at least two characters.'});
    if(!enabled){const votes=Number(db.prepare('SELECT COUNT(*) AS n FROM ballot_choices WHERE position_id=?').get(id).n||0);if(votes)return json(res,409,{error:'This posting has recorded votes. Preserve it in the current result; archive/reset the election before disabling it.'});}
    db.prepare('UPDATE positions SET title=?,sort_order=?,enabled=? WHERE id=?').run(title,order,enabled,id);
    audit(auth.username,auth.role,'POSITION_UPDATED',`${current.title} changed to ${title}; order ${order}; ${enabled?'enabled':'disabled'}`,ip);
    return json(res,200,{ok:true});
  }
  if(positionMatch && req.method==='DELETE'){
    const auth=requireRole(req,res,['admin']);if(!auth)return;
    if(isTruthy(meta('candidate_frozen')) || ['LIVE','CLOSING'].includes(getElectionStatus()))return json(res,409,{error:'Posting structure is frozen.'});
    const id=positionMatch[1],current=db.prepare('SELECT * FROM positions WHERE id=?').get(id);if(!current)return json(res,404,{error:'Posting not found.'});
    const votes=Number(db.prepare('SELECT COUNT(*) AS n FROM ballot_choices WHERE position_id=?').get(id).n||0);if(votes)return json(res,409,{error:'This posting has recorded votes and cannot be removed from the current election.'});
    const candidates=Number(db.prepare('SELECT COUNT(*) AS n FROM candidates WHERE position_id=?').get(id).n||0);
    if(candidates){db.prepare('UPDATE positions SET enabled=0 WHERE id=?').run(id);db.prepare("UPDATE candidates SET status='archived',updated_at=? WHERE position_id=?").run(nowIso(),id);audit(auth.username,auth.role,'POSITION_ARCHIVED',`${current.title} archived with ${candidates} candidate records`,ip);return json(res,200,{ok:true,archived:true});}
    db.prepare('DELETE FROM positions WHERE id=?').run(id);audit(auth.username,auth.role,'POSITION_DELETED',`${current.title} deleted`,ip);return json(res,200,{ok:true,deleted:true});
  }

  if(pathname==='/api/admin/history' && req.method==='GET'){
    const auth=requireRole(req,res,['admin']);if(!auth)return;return json(res,200,{history:historyList(),current:{election:electionSummary(),ballots:Number(db.prepare('SELECT COUNT(*) AS n FROM ballots').get().n||0)}});
  }
  if(pathname==='/api/admin/history/archive' && req.method==='POST'){
    const auth=requireRole(req,res,['admin']);if(!auth)return;const body=await readBody(req);const reason=clip(body.reason||'Manual election snapshot',300);const snapshot=currentElectionSnapshot(auth.username,reason);audit(auth.username,auth.role,'ELECTION_SNAPSHOT_ARCHIVED',`History snapshot ${snapshot.id}: ${reason}`,ip);return json(res,201,{ok:true,...snapshot});
  }
  const historyMatch=pathname.match(/^\/api\/admin\/history\/(\d+)$/);
  if(historyMatch && req.method==='GET'){
    const auth=requireRole(req,res,['admin']);if(!auth)return;const record=historyRecord(Number(historyMatch[1]));if(!record)return json(res,404,{error:'History snapshot not found.'});return json(res,200,{record});
  }
  const historyPackageMatch=pathname.match(/^\/api\/admin\/history\/(\d+)\/package\.zip$/);
  if(historyPackageMatch && req.method==='GET'){
    const auth=requireRole(req,res,['admin']);if(!auth)return;const record=historyRecord(Number(historyPackageMatch[1]));if(!record)return json(res,404,{error:'History snapshot not found.'});
    try {
      const election={electionName:record.electionName,mode:record.mode,status:record.status,startsAt:record.startsAt,endsAt:record.endsAt,expectedVoters:record.expectedVoters};
      const context={election,results:record.results,dashboard:record.dashboard,audit:record.audit,logoJpeg:fs.readFileSync(path.join(PUBLIC_DIR,'assets','sankara-logo-report.jpg')),candidateImages:candidateReportImages(record.results)};
      const output=await buildReportInWorker('electionPackage',{context});audit(auth.username,auth.role,'HISTORY_PACKAGE_EXPORTED',`History snapshot ${record.id} package exported`,ip);return sendDownload(res,`Sankara-Election-History-${record.id}.zip`,'application/zip',output);
    } catch(error) { return json(res,error.code==='REPORT_BUSY'?429:500,{error:error.message}); }
  }

  if(pathname.startsWith('/api/admin/reports/') && req.method==='GET'){
    const auth=requireRole(req,res,['admin']);if(!auth)return;
    try {
      if(pathname==='/api/admin/reports/audit.csv'){
        const output=await buildReportInWorker('auditCsv',{audit:auditData({full:true})});audit(auth.username,auth.role,'AUDIT_CSV_EXPORTED','Sankara-Audit-Log.csv',ip);return sendDownload(res,'Sankara-Audit-Log.csv','text/csv; charset=utf-8',output);
      }
      if(pathname==='/api/admin/reports/booths.csv'){
        const output=await buildReportInWorker('boothCsv',{booths:dashboardData().booths});audit(auth.username,auth.role,'BOOTH_REPORT_EXPORTED','Sankara-Booth-Performance.csv',ip);return sendDownload(res,'Sankara-Booth-Performance.csv','text/csv; charset=utf-8',output);
      }
      if(pathname==='/api/admin/reports/operations.xlsx'){
        const election=electionSummary(),dashboard=dashboardData(),auditReport=auditData({full:true}),results={totalBallots:dashboard.totalBallots,positions:[]};
        const output=await buildReportInWorker('xlsx',{election,results,dashboard,audit:auditReport});audit(auth.username,auth.role,'OPERATIONS_XLSX_EXPORTED','Sankara-Live-Operations.xlsx',ip);return sendDownload(res,'Sankara-Live-Operations.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',output);
      }
      const context=reportContext(false);if(context.error)return json(res,409,{error:context.error});
      const base=reports.safeName(context.election.electionName||'Sankara-Election');let output,filename,type,action,task,payload;
      if(pathname==='/api/admin/reports/results.csv'){task='resultsCsv';payload={election:context.election,results:context.results};filename=`${base}-Results.csv`;type='text/csv; charset=utf-8';action='RESULTS_CSV_EXPORTED';}
      else if(pathname==='/api/admin/reports/ballot-register.csv'){task='ballotCsv';payload={ballotRegister:context.results.ballotRegister};filename=`${base}-Anonymous-Ballot-Register.csv`;type='text/csv; charset=utf-8';action='BALLOT_REGISTER_EXPORTED';}
      else if(pathname==='/api/admin/reports/results.xlsx'){task='xlsx';payload={election:context.election,results:context.results,dashboard:context.dashboard,audit:context.audit,candidateImages:context.candidateImages};filename=`${base}-Election-Workbook.xlsx`;type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';action='RESULTS_XLSX_EXPORTED';}
      else if(pathname==='/api/admin/reports/results.pdf'){task='resultsPdf';payload={election:context.election,results:context.results,dashboard:context.dashboard,audit:context.audit,logoJpeg:context.logoJpeg,candidateImages:context.candidateImages};filename=`${base}-Official-Results.pdf`;type='application/pdf';action='RESULTS_PDF_EXPORTED';}
      else if(pathname==='/api/admin/reports/publication-sheets.pdf'){task='publicationPdf';payload={election:context.election,results:context.results,logoJpeg:context.logoJpeg,candidateImages:context.candidateImages};filename=`${base}-Publication-Sheets.pdf`;type='application/pdf';action='PUBLICATION_PDF_EXPORTED';}
      else if(pathname==='/api/admin/reports/position-results.zip'){task='positionReportsZip';payload={election:context.election,results:context.results,logoJpeg:context.logoJpeg,candidateImages:context.candidateImages};filename=`${base}-Position-Results.zip`;type='application/zip';action='POSITION_REPORTS_EXPORTED';}
      else if(pathname==='/api/admin/reports/winner-certificates.zip'){task='certificatesZip';payload={election:context.election,results:context.results,logoJpeg:context.logoJpeg,auditHash:context.audit.chain?.headHash||'',candidateImages:context.candidateImages};filename=`${base}-Winner-Certificates.zip`;type='application/zip';action='WINNER_CERTIFICATES_EXPORTED';}
      else if(pathname==='/api/admin/reports/election-package.zip'){task='electionPackage';payload={context};filename=`${base}-Complete-Election-Package.zip`;type='application/zip';action='ELECTION_PACKAGE_EXPORTED';}
      else return json(res,404,{error:'Report format not found.'});
      output=await buildReportInWorker(task,payload);audit(auth.username,auth.role,action,filename,ip);return sendDownload(res,filename,type,output);
    } catch(error) {
      incident('warning','REPORT_GENERATION_FAILED',error.message,null);
      return json(res,error.code==='REPORT_BUSY'?429:500,{error:error.message});
    }
  }

  if (pathname === '/api/admin/candidates' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    return json(res, 200, { positions: listPositionsWithCandidates(), frozen: isTruthy(meta('candidate_frozen')), electionStatus: getElectionStatus() });
  }
  if (pathname === '/api/admin/candidates' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    if (isTruthy(meta('candidate_frozen')) || ['LIVE','CLOSING'].includes(getElectionStatus())) return json(res, 409, { error: 'Candidate list is frozen.' });
    const body = await readBody(req);
    const positionId = clip(body.positionId, 80); const number = integer(body.candidateNumber); const name = clip(body.name, 140);
    const department = clip(body.department, 160);
    if (!positionId || number < 1 || number >= 999 || !name || !department) return json(res, 400, { error: 'Position, candidate number (1-998), name and department are required.' });
    if (!db.prepare('SELECT 1 FROM positions WHERE id=? AND enabled=1').get(positionId)) return json(res, 400, { error: 'Select an enabled posting.' });
    const enabledReal = Number(db.prepare("SELECT COUNT(*) AS n FROM candidates WHERE position_id=? AND is_nota=0 AND status='enabled'").get(positionId).n||0);
    if (enabledReal >= 6) return json(res,409,{error:'This posting already has six enabled candidates, the maximum for the no-scroll ballot.'});
    const id = randomId('CAN-'); let photo='';
    try {
      photo=saveCandidatePhoto(id,body.photo||'/assets/photos/candidate-01.jpg'); const at=nowIso();
      db.prepare(`INSERT INTO candidates(id,position_id,candidate_number,name,department,photo,status,is_nota,created_at,updated_at)
        VALUES(?,?,?,?,?,?,'enabled',0,?,?)`).run(id, positionId, number, name, department, photo, at, at);
      audit(auth.username, auth.role, 'CANDIDATE_ADDED', `${name} added to ${positionId} as number ${number}`, ip);
      return json(res, 201, { ok: true, id });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) return json(res, 409, { error: `Candidate number ${number} is already used in this posting.` });
      return json(res, 500, { error: error.message });
    }
  }
  if (pathname === '/api/admin/candidates/remove-all' && req.method === 'POST') {
    const auth = requireRole(req,res,['admin']); if(!auth)return;
    if (isTruthy(meta('candidate_frozen')) || ['LIVE','CLOSING'].includes(getElectionStatus())) return json(res,409,{error:'Candidate list is frozen.'});
    const body=await readBody(req);
    if (!verifySecret(String(body.pin||''),config.resetPinHash)) return json(res,403,{error:'Protected reset PIN is incorrect.'});
    if (String(body.phrase||'').trim()!=='REMOVE ALL CANDIDATES') return json(res,400,{error:'Type REMOVE ALL CANDIDATES exactly.'});
    const voted=Number(db.prepare('SELECT COUNT(*) AS n FROM ballot_choices').get().n||0);
    if(voted) return json(res,409,{error:'Votes already exist. Reset/archive the election before removing candidates.'});
    const photos=db.prepare('SELECT photo FROM candidates WHERE is_nota=0').all();
    db.prepare('DELETE FROM candidates WHERE is_nota=0').run();
    photos.forEach(x=>removeUploadedPhoto(x.photo));
    audit(auth.username,auth.role,'ALL_CANDIDATES_REMOVED','All real candidates removed; eight protected NOTA options retained',ip);
    return json(res,200,{ok:true});
  }
  const candidateMatch = pathname.match(/^\/api\/admin\/candidates\/([^/]+)$/);
  if (candidateMatch && req.method === 'PUT') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    if (isTruthy(meta('candidate_frozen')) || ['LIVE','CLOSING'].includes(getElectionStatus())) return json(res, 409, { error: 'Candidate list is frozen.' });
    const body = await readBody(req); const id = candidateMatch[1];
    const current = db.prepare('SELECT * FROM candidates WHERE id=?').get(id);
    if (!current) return json(res, 404, { error: 'Candidate not found.' });
    if (current.is_nota) return json(res,403,{error:'NOTA is protected and cannot be edited.'});
    const positionId = clip(body.positionId ?? current.position_id, 80);
    const number = integer(body.candidateNumber ?? current.candidate_number);
    const name = clip(body.name ?? current.name, 140);
    const department = clip(body.department ?? current.department, 160);
    let photo=current.photo;
    try { if(body.photo!==undefined && body.photo!==current.photo) photo=saveCandidatePhoto(id,body.photo,current.photo); } catch(error){ return json(res,400,{error:error.message}); }
    const status = ['enabled','disabled','draft','withdrawn','archived'].includes(body.status) ? body.status : current.status;
    if (!db.prepare('SELECT 1 FROM positions WHERE id=? AND enabled=1').get(positionId)) return json(res, 400, { error: 'Select an enabled posting.' });
    if (number < 1 || number >= 999 || !name || !department) return json(res, 400, { error: 'Candidate number (1-998), name and department are required.' });
    if(status==='enabled'){
      const enabledReal=Number(db.prepare("SELECT COUNT(*) AS n FROM candidates WHERE position_id=? AND is_nota=0 AND status='enabled' AND id<>?").get(positionId,id).n||0);
      if(enabledReal>=6)return json(res,409,{error:'This posting already has six enabled candidates, the maximum for the no-scroll ballot.'});
    }
    try {
      db.prepare(`UPDATE candidates SET position_id=?,candidate_number=?,name=?,department=?,photo=?,status=?,updated_at=? WHERE id=?`)
        .run(positionId, number, name, department, photo, status, nowIso(), id);
      audit(auth.username, auth.role, 'CANDIDATE_EDITED', `${name} updated in ${positionId} as number ${number}`, ip);
      return json(res, 200, { ok: true });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) return json(res, 409, { error: `Candidate number ${number} is already used in this posting.` });
      return json(res, 500, { error: error.message });
    }
  }
  if (candidateMatch && req.method === 'DELETE') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    if (isTruthy(meta('candidate_frozen')) || ['LIVE','CLOSING'].includes(getElectionStatus())) return json(res, 409, { error: 'Candidate list is frozen.' });
    const id = candidateMatch[1];
    const candidate = db.prepare('SELECT * FROM candidates WHERE id=?').get(id);
    if (!candidate) return json(res, 404, { error: 'Candidate not found.' });
    if (candidate.is_nota) return json(res,403,{error:'NOTA is mandatory and cannot be deleted.'});
    const votes = db.prepare('SELECT COUNT(*) AS n FROM ballot_choices WHERE candidate_id=?').get(id).n;
    if (votes > 0) {
      db.prepare("UPDATE candidates SET status='archived',updated_at=? WHERE id=?").run(nowIso(), id);
      audit(auth.username, auth.role, 'CANDIDATE_ARCHIVED', `${candidate.name} archived because votes exist`, ip);
      return json(res, 200, { ok: true, archived: true });
    }
    db.prepare('DELETE FROM candidates WHERE id=?').run(id);
    removeUploadedPhoto(candidate.photo);
    audit(auth.username, auth.role, 'CANDIDATE_DELETED', `${candidate.name} deleted`, ip);
    return json(res, 200, { ok: true, deleted: true });
  }

  if (pathname === '/api/admin/settings' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    return json(res, 200, { election: electionSummary(), candidateValidation: validateCandidateList() });
  }
  if (pathname === '/api/admin/settings' && req.method === 'PUT') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const body = await readBody(req);
    if (body.electionName !== undefined) setMeta('election_name', clip(body.electionName, 180));
    if (body.expectedVoters !== undefined) setMeta('expected_voters', Math.max(0,integer(body.expectedVoters,0)));
    if (body.automaticBoothCycle !== undefined) setMeta('automatic_booth_cycle', body.automaticBoothCycle ? '1' : '0');
    if (body.completionSeconds !== undefined) setMeta('completion_seconds', Math.max(4,Math.min(15,integer(body.completionSeconds,5))));
    if (body.mode !== undefined && ['TEST','LIVE'].includes(body.mode)) setMeta('election_mode', body.mode);
    if (body.startsAt !== undefined && Number.isFinite(Date.parse(body.startsAt))) setMeta('starts_at', new Date(body.startsAt).toISOString());
    if (body.endsAt !== undefined && Number.isFinite(Date.parse(body.endsAt))) setMeta('ends_at', new Date(body.endsAt).toISOString());
    if (body.graceSeconds !== undefined) setMeta('grace_seconds', Math.min(600, Math.max(0, integer(body.graceSeconds, 120))));
    audit(auth.username, auth.role, 'SETTINGS_UPDATED', 'Election settings updated', ip);
    return json(res, 200, { ok: true, election: electionSummary() });
  }
  if (pathname === '/api/admin/candidates/freeze' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const validation = validateCandidateList();
    if (validation) return json(res, 409, { error: validation });
    setMeta('candidate_frozen', '1');
    audit(auth.username, auth.role, 'CANDIDATE_LIST_FROZEN', 'Candidate list frozen', ip);
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/admin/candidates/unfreeze' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    if (['LIVE','CLOSING'].includes(getElectionStatus())) return json(res, 409, { error: 'Cannot unfreeze candidates while voting is active.' });
    setMeta('candidate_frozen', '0');
    audit(auth.username, auth.role, 'CANDIDATE_LIST_UNFROZEN', 'Candidate list unfrozen', ip);
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/admin/election/action' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const body = await readBody(req); const action = clip(body.action, 40).toUpperCase();
    if (action === 'START') {
      const validation = validateCandidateList(); if (validation) return json(res, 409, { error: validation });
      if (!isTruthy(meta('candidate_frozen'))) return json(res, 409, { error: 'Freeze the candidate list before starting.' });
      setMeta('starts_at', nowIso()); setMeta('manual_status', '');
      if (Date.parse(meta('ends_at')) <= Date.now()) setMeta('ends_at', new Date(Date.now() + 4*60*60*1000).toISOString());
    } else if (action === 'PAUSE') setMeta('manual_status', 'PAUSED');
    else if (action === 'RESUME') setMeta('manual_status', '');
    else if (action === 'END') setMeta('manual_status', 'VERIFICATION');
    else if (action === 'PUBLISH') { if (!['CLOSED','VERIFICATION'].includes(getElectionStatus())) return json(res,409,{error:'Close and verify the election before publishing.'}); setMeta('results_published','1'); setMeta('manual_status','PUBLISHED'); const snapshot=currentElectionSnapshot(auth.username,'Automatic snapshot at result publication'); audit(auth.username,auth.role,'RESULT_PUBLICATION_SNAPSHOT',`History snapshot ${snapshot.id} preserved at publication`,ip); }
    else return json(res, 400, { error: 'Unknown election action.' });
    audit(auth.username, auth.role, `ELECTION_${action}`, `Election action: ${action}`, ip);
    return json(res, 200, { ok: true, election: electionSummary() });
  }
  if (pathname === '/api/admin/results' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    return json(res, 200, resultData());
  }
  const incidentMatch = pathname.match(/^\/api\/admin\/incidents\/(\d+)$/);
  if (incidentMatch && req.method === 'PATCH') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const id = Number(incidentMatch[1]);
    const row = db.prepare('SELECT * FROM incidents WHERE id=?').get(id);
    if (!row) return json(res, 404, { error: 'Incident not found.' });
    const body = await readBody(req);
    const resolved = body.resolved === false ? 0 : 1;
    db.prepare('UPDATE incidents SET resolved=? WHERE id=?').run(resolved,id);
    audit(auth.username, auth.role, resolved ? 'INCIDENT_RESOLVED' : 'INCIDENT_REOPENED',
      `${row.category} incident ${id} ${resolved ? 'resolved' : 'reopened'}${body.note ? `: ${clip(body.note,300)}` : ''}`, ip);
    return json(res, 200, { ok:true, id, resolved:!!resolved });
  }

  if (pathname === '/api/admin/audit' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    return json(res, 200, auditData());
  }
  if (pathname === '/api/admin/reset' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const body = await readBody(req);
    if (!verifySecret(String(body.pin || ''), config.resetPinHash)) {
      audit(auth.username, auth.role, 'RESET_DENIED', 'Incorrect reset PIN', ip);
      return json(res, 403, { error: 'Incorrect reset PIN.' });
    }
    if (body.phrase !== 'RESET ELECTION') return json(res, 400, { error: 'Type RESET ELECTION exactly.' });
    const ballotCountBeforeReset=Number(db.prepare('SELECT COUNT(*) AS n FROM ballots').get().n||0);
    const snapshot=ballotCountBeforeReset>0?currentElectionSnapshot(auth.username,'Automatic snapshot before protected reset'):null;
    const backup = await createBackup('pre-reset');
    try {
      db.exec('BEGIN IMMEDIATE');
      db.exec('DELETE FROM ballot_choices; DELETE FROM ballots; DELETE FROM session_choices; DELETE FROM booth_sessions;');
      db.prepare("UPDATE booths SET state='LOCKED',current_session_id=NULL,audio_ready=0,operator_locked=0").run();
      setMeta('manual_status', ''); setMeta('results_published', '0');
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} return json(res, 500, { error: error.message }); }
    audit(auth.username, auth.role, 'ELECTION_RESET', `Election reset after backup ${path.basename(backup)}${snapshot?`; history snapshot ${snapshot.id}`:''}`, ip);
    return json(res, 200, { ok: true, backup: path.basename(backup), historySnapshotId:snapshot?.id||null });
  }
  if (pathname === '/api/admin/backup' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const backup = await createBackup('manual');
    audit(auth.username, auth.role, 'BACKUP_CREATED', path.basename(backup), ip);
    return json(res, 200, { ok: true, backup: path.basename(backup) });
  }
  if (pathname === '/api/admin/backups' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    return json(res, 200, { backups:listBackupFiles() });
  }
  const backupDownloadMatch = pathname.match(/^\/api\/admin\/backups\/([^/]+)\/download$/);
  if (backupDownloadMatch && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const filePath = backupPathFromName(decodeURIComponent(backupDownloadMatch[1]));
    if (!filePath || !fs.existsSync(filePath)) return json(res, 404, { error:'Backup not found.' });
    return sendDownload(res, path.basename(filePath), 'application/vnd.sqlite3', fs.readFileSync(filePath));
  }
  const backupValidateMatch = pathname.match(/^\/api\/admin\/backups\/([^/]+)\/validate$/);
  if (backupValidateMatch && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const filePath = backupPathFromName(decodeURIComponent(backupValidateMatch[1]));
    if (!filePath || !fs.existsSync(filePath)) return json(res, 404, { error:'Backup not found.' });
    try { return json(res, 200, { name:path.basename(filePath), validation:validateBackupFile(filePath) }); }
    catch (error) { return json(res, 422, { error:error.message }); }
  }
  if (pathname === '/api/admin/backups/restore' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const body = await readBody(req);
    if (!verifySecret(String(body.pin || ''), config.resetPinHash)) return json(res, 403, { error:'Incorrect protected reset PIN.' });
    if (body.phrase !== 'RESTORE BACKUP') return json(res, 400, { error:'Type RESTORE BACKUP exactly.' });
    const filePath = backupPathFromName(body.filename);
    if (!filePath || !fs.existsSync(filePath)) return json(res, 404, { error:'Backup not found.' });
    try { return json(res, 200, await restoreDatabaseFromFile(filePath, auth, ip)); }
    catch (error) { return json(res, error.code === 'RESTORE_LIVE_BLOCKED' ? 409 : 422, { error:error.message }); }
  }
  if (pathname === '/api/admin/backups/import' && req.method === 'POST') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const pin = String(req.headers['x-restore-pin'] || '');
    const phrase = String(req.headers['x-restore-phrase'] || '');
    if (!verifySecret(pin, config.resetPinHash)) return json(res, 403, { error:'Incorrect protected reset PIN.' });
    if (phrase !== 'RESTORE BACKUP') return json(res, 400, { error:'Type RESTORE BACKUP exactly.' });
    const requestedName = safeBackupFilename(req.headers['x-backup-filename']) || `imported-${Date.now()}.db`;
    let data;
    try { data = await readRawBody(req); } catch (error) { return json(res, 413, { error:error.message }); }
    if (!data.length) return json(res, 400, { error:'Select a SQLite backup file.' });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const importedName = `imported-${stamp}-${requestedName}`.slice(0, 180);
    const importedPath = path.join(BACKUP_DIR, importedName);
    fs.writeFileSync(importedPath, data, { flag:'wx' });
    try {
      const validation = validateBackupFile(importedPath);
      const restored = await restoreDatabaseFromFile(importedPath, auth, ip);
      return json(res, 200, { ...restored, imported:importedName, validation });
    } catch (error) {
      try { fs.rmSync(importedPath, { force:true }); } catch {}
      return json(res, error.code === 'RESTORE_LIVE_BLOCKED' ? 409 : 422, { error:error.message });
    }
  }

  if (LIVE_VISUAL_TEST_ENABLED && pathname === '/api/admin/live-visual-integrity' && req.method === 'GET') {
    const auth = requireRole(req, res, ['admin']); if (!auth) return;
    const enabledPositions = Number(db.prepare('SELECT COUNT(*) AS n FROM positions WHERE enabled=1').get().n || 0);
    const ballotCount = Number(db.prepare('SELECT COUNT(*) AS n FROM ballots').get().n || 0);
    const choiceCount = Number(db.prepare('SELECT COUNT(*) AS n FROM ballot_choices').get().n || 0);
    const incompleteBallots = Number(db.prepare(`SELECT COUNT(*) AS n FROM (
      SELECT b.id,COUNT(bc.position_id) AS choices FROM ballots b
      LEFT JOIN ballot_choices bc ON bc.ballot_id=b.id GROUP BY b.id HAVING choices<>?
    )`).get(enabledPositions).n || 0);
    const duplicatePositions = Number(db.prepare(`SELECT COUNT(*) AS n FROM (
      SELECT ballot_id,position_id,COUNT(*) AS c FROM ballot_choices GROUP BY ballot_id,position_id HAVING c>1
    )`).get().n || 0);
    const duplicateRequestIds = Number(db.prepare(`SELECT COUNT(*) AS n FROM (
      SELECT request_id,COUNT(*) AS c FROM session_choices WHERE request_id IS NOT NULL GROUP BY request_id HAVING c>1
    )`).get().n || 0);
    const activeSessions = Number(db.prepare("SELECT COUNT(*) AS n FROM booth_sessions WHERE status='ACTIVE'").get().n || 0);
    const integrityCheck = db.prepare('PRAGMA integrity_check').get().integrity_check;
    const foreignKeyErrors = db.prepare('PRAGMA foreign_key_check').all().length;
    return json(res, 200, { enabledPositions, ballotCount, choiceCount, incompleteBallots, duplicatePositions, duplicateRequestIds, activeSessions, integrityCheck, foreignKeyErrors });
  }

  return json(res, 404, { error: 'API route not found.' });
}

function getSelectionResponse(sessionId) {
  const progress = getSessionProgress(sessionId);
  const completed = progress?.session.status === 'COMPLETED';
  return {
    completed,
    choicesCount: progress?.choices.length || 0,
    positionsCount: progress?.positionsCount || 0,
    nextPosition: progress?.nextPosition || null,
    completionReview: completed ? getCompletionReview(sessionId) : null
  };
}

const requestHandler = async (req, res) => {
  const requestStartedAt = process.hrtime.bigint();
  const isApiRequest = String(req.url || '').startsWith('/api/');
  if (isApiRequest) activeApiRequests += 1;
  try {
    const secure = isSecureRequest(req);
    const tlsAvailable = fs.existsSync(TLS_KEY_PATH) && fs.existsSync(TLS_CERT_PATH);
    if (FORCE_HTTPS && tlsAvailable && !secure) {
      const rawHost = String(req.headers.host || 'localhost').replace(/:\d+$/, '');
      securityHeaders(res, req);
      res.writeHead(307, { Location: `https://${rawHost}:${HTTPS_PORT}${req.url}` });
      return res.end();
    }
    const scheme = secure ? 'https' : 'http';
    const url = new URL(req.url, `${scheme}://${req.headers.host || 'localhost'}`);
    if (maintenanceMode && url.pathname.startsWith('/api/') && url.pathname !== '/api/public/health') {
      return json(res, 503, { error:'Election server maintenance is in progress. Reconnecting automatically.', maintenance:true });
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return staticFile(url.pathname, res);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) json(res, 500, { error: 'Internal server error.' }); else res.end();
  } finally {
    if (isApiRequest) activeApiRequests = Math.max(0, activeApiRequests - 1);
    lastApiDurationMs = Number(process.hrtime.bigint() - requestStartedAt) / 1e6;
  }
};

const httpServer = http.createServer(requestHandler);
let httpsServer = null;

httpServer.listen(PORT, '0.0.0.0', () => {
  const addresses = getLanAddresses();
  console.log('\nSankara Election v13 - v10 Reliable Core + Final Enhancements is running');
  console.log(`Local admin:   http://localhost:${PORT}/admin.html`);
  console.log(`Local officer: http://localhost:${PORT}/officer.html`);
  addresses.forEach(address => console.log(`LAN admin:     http://${address}:${PORT}/admin.html`));
  if (!fs.existsSync(TLS_KEY_PATH) || !fs.existsSync(TLS_CERT_PATH)) {
    console.log('\nHTTPS certificate not installed. HTTP remains available for the lab pilot.');
    console.log('Run GENERATE_LAN_HTTPS_CERTIFICATE.bat, then restart for secure HTTPS access.');
  }
  console.log('\nUse Admin → Booth Operations to copy the correct LAN booth URLs.\n');
});

if (fs.existsSync(TLS_KEY_PATH) && fs.existsSync(TLS_CERT_PATH)) {
  try {
    httpsServer = https.createServer({
      key: fs.readFileSync(TLS_KEY_PATH),
      cert: fs.readFileSync(TLS_CERT_PATH),
      minVersion: 'TLSv1.2'
    }, requestHandler);
    httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
      console.log(`Secure local admin: https://localhost:${HTTPS_PORT}/admin.html`);
      getLanAddresses().forEach(address => console.log(`Secure LAN admin:   https://${address}:${HTTPS_PORT}/admin.html`));
      console.log('Install certs/Sankara-Election-Root-CA.cer in Trusted Root on every lab computer before using HTTPS.\n');
    });
  } catch (error) {
    console.error('HTTPS could not start:', error.message);
  }
}

process.on('SIGINT', () => { try { db?.exec('PRAGMA wal_checkpoint(FULL)'); } catch {} try { httpServer.close(); } catch {} try { httpsServer?.close(); } catch {} try { db?.close(); } catch {} process.exit(0); });
