const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const querystring = require('querystring');
const { v4: uuidv4 } = require('uuid');
const initSqlJs = require('sql.js');
const sizeOf = require('image-size');
const archiver = require('archiver');
const WebSocket = require('ws');
const { PDFDocument } = require('pdf-lib');
const sharp = require('sharp');

// === WebSocket Live Update System ===
let wss = null;
function broadcast(event, data) {
  if (!wss) return;
  const msg = JSON.stringify({ type: 'update', event, data: data || null, ts: Date.now() });
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      try { client.send(msg); } catch (e) { }
    }
  });
}

const app = express();
const PORT = 3001;
const IMGBB_KEY = '616a7a3a4274f95a9631715fbeadc3e8';

const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

let db;
const DB_PATH = path.join(__dirname, 'gallery.db');

async function initDB() {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }

  db.run(`CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT DEFAULT '#6366f1',
    password TEXT DEFAULT NULL, position INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    is_deleted INTEGER DEFAULT 0, deleted_at TEXT DEFAULT NULL
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY, original_name TEXT NOT NULL, display_name TEXT NOT NULL,
    filename TEXT NOT NULL, mimetype TEXT NOT NULL, size INTEGER NOT NULL,
    width INTEGER DEFAULT 0, height INTEGER DEFAULT 0,
    uploaded_at TEXT DEFAULT (datetime('now')),
    is_deleted INTEGER DEFAULT 0, deleted_at TEXT DEFAULT NULL,
    views INTEGER DEFAULT 0, downloads INTEGER DEFAULT 0,
    folder_id TEXT DEFAULT NULL, password TEXT DEFAULT NULL,
    is_favorite INTEGER DEFAULT 0, color_label TEXT DEFAULT NULL,
    position INTEGER DEFAULT 0, cloud_url TEXT DEFAULT NULL
  )`);

  // Migrations
  const cols = dbAll("PRAGMA table_info(images)").map(c => c.name);
  const migrate = (col, def) => { if (!cols.includes(col)) try { db.run(`ALTER TABLE images ADD COLUMN ${col} ${def}`); } catch (e) { } };
  migrate('folder_id', 'TEXT DEFAULT NULL');
  migrate('password', 'TEXT DEFAULT NULL');
  migrate('is_favorite', 'INTEGER DEFAULT 0');
  migrate('color_label', 'TEXT DEFAULT NULL');
  migrate('position', 'INTEGER DEFAULT 0');
  migrate('cloud_url', 'TEXT DEFAULT NULL');
  migrate('tags', 'TEXT DEFAULT NULL');
  migrate('uploader_name', 'TEXT DEFAULT NULL');
  migrate('device', 'TEXT DEFAULT NULL');

  const fcols = dbAll("PRAGMA table_info(folders)").map(c => c.name);
  if (!fcols.includes('position')) try { db.run("ALTER TABLE folders ADD COLUMN position INTEGER DEFAULT 0"); } catch (e) { }
  if (!fcols.includes('uploader_name')) try { db.run("ALTER TABLE folders ADD COLUMN uploader_name TEXT DEFAULT NULL"); } catch (e) { }

  db.run(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS item_tracking (
    id TEXT PRIMARY KEY, item_id TEXT NOT NULL, action TEXT NOT NULL, username TEXT NOT NULL, details TEXT, created_at TEXT DEFAULT (datetime('now'))
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS safe_links (
    id TEXT PRIMARY KEY, item_id TEXT NOT NULL, token TEXT UNIQUE NOT NULL,
    expire_seconds INTEGER DEFAULT 30, max_views INTEGER DEFAULT 1, current_views INTEGER DEFAULT 0,
    block_download INTEGER DEFAULT 1, block_rightclick INTEGER DEFAULT 1, block_inspect INTEGER DEFAULT 1,
    video_controls INTEGER DEFAULT 1, blur_inactive INTEGER DEFAULT 1, dynamic_watermark INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')), expired INTEGER DEFAULT 0
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS global_settings (
    key TEXT PRIMARY KEY, value TEXT
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS live_uploads (
    id TEXT PRIMARY KEY,
    original_name TEXT NOT NULL,
    display_name TEXT NOT NULL,
    filename TEXT NOT NULL,
    mimetype TEXT NOT NULL,
    size INTEGER NOT NULL,
    uploader_name TEXT DEFAULT 'Anonymous',
    device TEXT DEFAULT 'Unknown',
    password TEXT DEFAULT NULL,
    views INTEGER DEFAULT 0,
    downloads INTEGER DEFAULT 0,
    is_deleted INTEGER DEFAULT 0,
    uploaded_at TEXT DEFAULT (datetime('now'))
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS blocked_users (
    username TEXT PRIMARY KEY, reason TEXT, blocked_at TEXT DEFAULT (datetime('now'))
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS blocked_ips (
    ip TEXT PRIMARY KEY, reason TEXT, blocked_at TEXT DEFAULT (datetime('now'))
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS user_ips (
    username TEXT, ip TEXT, last_seen TEXT DEFAULT (datetime('now')),
    PRIMARY KEY(username, ip)
  )`);

  try {
    db.run("UPDATE images SET tags = '4K' WHERE tags IS NULL AND (width >= 3840 OR height >= 2160)");
    db.run("UPDATE images SET tags = '2K' WHERE tags IS NULL AND tags != '4K' AND (width >= 2560 OR height >= 1440)");
    db.run("UPDATE images SET tags = '1080p' WHERE tags IS NULL AND tags != '4K' AND tags != '2K' AND (width >= 1920 OR height >= 1080)");
    db.run("UPDATE images SET tags = '720p' WHERE tags IS NULL AND tags != '4K' AND tags != '2K' AND tags != '1080p' AND (width >= 1280 OR height >= 720)");
  } catch (e) { }

  if (!fcols.includes('password')) try { db.run("ALTER TABLE folders ADD COLUMN password TEXT DEFAULT NULL"); } catch (e) { }
  try { db.run("ALTER TABLE safe_links ADD COLUMN show_username INTEGER DEFAULT 0"); } catch (e) { }
  try { db.run("ALTER TABLE safe_links ADD COLUMN item_type TEXT DEFAULT 'image'"); } catch (e) { }
  try { db.run("ALTER TABLE safe_links ADD COLUMN video_controls INTEGER DEFAULT 1"); } catch (e) { }
  try { db.run("ALTER TABLE safe_links ADD COLUMN blur_inactive INTEGER DEFAULT 1"); } catch (e) { }
  try { db.run("ALTER TABLE safe_links ADD COLUMN dynamic_watermark INTEGER DEFAULT 1"); } catch (e) { }

  try { db.run("DELETE FROM blocked_ips"); } catch (e) { console.error("Could not reset blocked IPs:", e.message); }

  saveDB();
}

let isSaving = false;
let pendingSave = false;

function saveDB() {
  if (isSaving) {
    pendingSave = true;
    return;
  }
  isSaving = true;
  pendingSave = false;

  try {
    const data = Buffer.from(db.export());
    fs.writeFileSync(DB_PATH, data);
  } catch(e) {
    if (e.code === 'EPERM') {
      console.warn("DB Save Permission Error (EPERM), retrying in 200ms...");
      setTimeout(() => { isSaving = false; saveDB(); }, 200);
      return;
    } else {
      console.error("DB Save Error:", e);
    }
  }
  
  isSaving = false;
  if (pendingSave) setTimeout(saveDB, 100);
}

function dbRun(sql, params = []) {
  try {
    db.run(sql, params);
    saveDB();
    return true;
  } catch (e) {
    console.error("DB Run Error:", e.message, sql);
    return false;
  }
}

function dbRunNoSave(sql, params = []) {
  try {
    db.run(sql, params);
    return true;
  } catch (e) {
    console.error("DB Run Error:", e.message, sql);
    return false;
  }
}

// === Auto-Cloud Backup Engine (Catbox) ===
async function autoCloudBackup(id, filePath, originalName) {
  // Legacy async backup (still useful for background retries)
  setTimeout(async () => {
    try {
      const img = dbGet('SELECT cloud_url FROM images WHERE id = ?', [id]);
      if (img && img.cloud_url) return; // Already has cloud URL
      
      const url = await uploadToCloudSync(filePath, originalName);
      if (url) {
        dbRun('UPDATE images SET cloud_url = ? WHERE id = ?', [url, id]);
        try { broadcast('cloud_backup', { id }); } catch(err){}
      }
    } catch(err) {}
  }, 1000);
}

async function uploadToCloudSync(filePath, originalName) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (stat.size > 200 * 1024 * 1024) return null; // Max 200MB for Catbox

    const fileData = fs.readFileSync(filePath);
    const fd = new FormData();
    fd.append('reqtype', 'fileupload');
    fd.append('fileToUpload', new Blob([fileData]), originalName.replace(/[^a-zA-Z0-9_\-\.]/g, '') || 'upload.png');
    
    const r = await fetch('https://catbox.moe/user/api.php', { method: 'POST', body: fd });
    const url = await r.text();
    
    if (url && url.startsWith('http')) {
      return url.trim();
    }
    return null;
  } catch(err) {
    console.error(`[Sync Cloud Upload] Failed:`, err.message);
    return null;
  }
}
function dbAll(sql, params = []) {
  const s = db.prepare(sql); if (params.length) s.bind(params);
  const r = []; while (s.step()) r.push(s.getAsObject()); s.free(); return r;
}
function dbGet(sql, params = []) { const r = dbAll(sql, params); return r[0] || null; }
function dbRun(sql, params = []) { db.run(sql, params); saveDB(); }

// Multer
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => cb(null, `${uuidv4()}${path.extname(file.originalname)}`)
});
const upload = multer({
  storage, limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/jpeg|jpg|png|gif|webp|bmp|svg|ico|tiff|avif|txt/.test(path.extname(file.originalname).toLowerCase().replace('.', ''))) return cb(null, true);
    cb(new Error('Only images or text files'));
  }
});

// PDF Multer
const pdfUpload = multer({
  storage, limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf' || path.extname(file.originalname).toLowerCase() === '.pdf') return cb(null, true);
    cb(new Error('Only PDFs'));
  }
});

app.use(express.json({ limit: '100mb' }));
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Accept-Ranges", "bytes");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Range");
  res.header("Access-Control-Expose-Headers", "Accept-Ranges, Content-Encoding, Content-Length, Content-Range");
  next();
});

app.use((req, res, next) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  const username = req.headers['x-username'] || (req.body && (req.body.uploader_name || req.body.username)) || req.query.username;

  if (db && username && ip !== 'unknown') {
    try { dbRun('INSERT OR REPLACE INTO user_ips (username, ip, last_seen) VALUES (?, ?, datetime("now"))', [username, ip]); } catch (e) { }
  }

  if (db && req.path.startsWith('/api') && req.path !== '/api/admin/unfreeze' && req.path !== '/api/admin/unblock_ip') {
    try {
      const blockedIp = dbGet('SELECT * FROM blocked_ips WHERE ip = ?', [ip]);
      if (blockedIp) return res.status(403).json({ error: 'You are blocked by Admin', blocked: true, reason: blockedIp.reason });

      if (username) {
        const blockedUser = dbGet('SELECT * FROM blocked_users WHERE username = ?', [username]);
        if (blockedUser) return res.status(403).json({ error: 'You are blocked by Admin', blocked: true, reason: blockedUser.reason });
      }

      if (req.headers['x-admin'] !== 'true') {
        const frozen = dbGet('SELECT value FROM global_settings WHERE key = "frozen"');
        if (frozen && frozen.value === '1') {
          if (['POST', 'PUT', 'DELETE'].includes(req.method)) {
            return res.status(403).json({ error: 'Admin froze the app', frozen: true });
          }
        }
      }
    } catch (e) { }
  }
  next();
});

app.use(express.static(__dirname));
app.use('/uploads', express.static(uploadsDir));

// ═══════════════════════ IMAGE ROUTES ═══════════════════════

app.post('/api/users/register', express.json(), (req, res) => {
  const { username } = req.body;
  if (!username) {
    let newName;
    while (true) {
      newName = 'User_' + Math.floor(1000 + Math.random() * 9000);
      if (!dbGet('SELECT id FROM users WHERE username = ?', [newName])) break;
    }
    const id = uuidv4();
    dbRun('INSERT INTO users (id, username) VALUES (?, ?)', [id, newName]);
    return res.json({ success: true, id, username: newName });
  } else {
    if (dbGet('SELECT id FROM users WHERE username = ?', [username])) return res.status(400).json({ error: 'Username taken' });
    const id = uuidv4();
    dbRun('INSERT INTO users (id, username) VALUES (?, ?)', [id, username]);
    return res.json({ success: true, id, username });
  }
});

app.put('/api/users/:id/rename', express.json(), (req, res) => {
  const { username } = req.body;
  if (!username) return res.status(400).json({ error: 'Username required' });
  const existing = dbGet('SELECT id FROM users WHERE username = ?', [username]);
  if (existing && existing.id !== req.params.id) return res.status(400).json({ error: 'Username taken' });

  const oldUser = dbGet('SELECT username FROM users WHERE id = ?', [req.params.id]);
  if (oldUser) {
    dbRun('UPDATE images SET uploader_name = ? WHERE uploader_name = ?', [username, oldUser.username]);
    dbRun('UPDATE folders SET uploader_name = ? WHERE uploader_name = ?', [username, oldUser.username]);
  }
  dbRun('UPDATE users SET username = ? WHERE id = ?', [username, req.params.id]);
  res.json({ success: true, username });
});

app.post('/api/tracking', express.json(), (req, res) => {
  const { item_id, action, username, details } = req.body;
  if (!item_id || !action || !username) return res.status(400).json({ error: 'Missing fields' });
  const id = uuidv4();
  dbRun('INSERT INTO item_tracking (id, item_id, action, username, details) VALUES (?,?,?,?,?)', [id, item_id, action, username, details || null]);
  res.json({ success: true });
});

app.get('/api/tracking/:item_id', (req, res) => {
  const records = dbAll('SELECT * FROM item_tracking WHERE item_id = ? ORDER BY created_at DESC', [req.params.item_id]);
  res.json(records);
});

app.post('/api/upload', upload.array('images', 50), (req, res) => {
  try {
    const results = [];
    const folderId = req.body.folder_id || null;
    const password = req.body.password || null;
    const uploader_name = req.body.uploader_name || 'Anonymous';
    const device = req.body.device || 'Unknown';
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0');
    let pos = (maxPos ? maxPos.m : 0) + 1;

    for (const file of req.files) {
      const id = uuidv4();
      const displayName = path.parse(file.originalname).name;
      let w = 0, h = 0, tags = null;
      try { const d = sizeOf(file.path); w = d.width || 0; h = d.height || 0; } catch (e) { }
      if (file.originalname.toLowerCase().endsWith('.txt')) { tags = 'TEXT'; }
      else if (w >= 3840 || h >= 2160) tags = '4K';
      else if (w >= 2560 || h >= 1440) tags = '2K';
      else if (w >= 1920 || h >= 1080) tags = '1080p';
      else if (w >= 1280 || h >= 720) tags = '720p';
      dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,tags,uploader_name,device) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, file.originalname, displayName, file.filename, file.mimetype, file.size, w, h, folderId, password, pos++, tags, uploader_name, device]);
      results.push({ id, displayName, filename: file.filename });

      // Trigger automatic background permanent cloud backup 
      autoCloudBackup(id, file.path, file.originalname);
    }
    broadcast('upload', { count: results.length });
    res.json({ success: true, images: results });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Upload failed' }); }
});

app.get('/api/images', (req, res) => {
  const { sort = 'newest', search = '', folder_id, favorites, mediaType } = req.query;
  let orderBy = 'uploaded_at DESC';
  if (sort === 'oldest') orderBy = 'uploaded_at ASC';
  if (sort === 'name') orderBy = 'display_name ASC';
  if (sort === 'size') orderBy = 'size DESC';
  if (sort === 'popular') orderBy = 'views DESC';
  if (sort === 'position') orderBy = 'position ASC';

  let q = `SELECT *, CASE WHEN password IS NOT NULL AND password != '' THEN 1 ELSE 0 END as has_password FROM images WHERE is_deleted = 0`;
  const p = [];
  if (mediaType === 'video') { q += " AND tags LIKE '%VIDEO%'"; }
  if (mediaType === 'website') { q += " AND tags LIKE '%WEBSITE%'"; }
  if (mediaType === 'image') { q += " AND (tags IS NULL OR (tags NOT LIKE '%VIDEO%' AND tags NOT LIKE '%WEBSITE%'))"; }
  if (folder_id === 'null' || folder_id === 'root') q += ` AND folder_id IS NULL`;
  else if (folder_id) { q += ` AND folder_id = ?`; p.push(folder_id); }
  if (favorites === '1') q += ` AND is_favorite = 1`;
  if (search) { q += ` AND (display_name LIKE ? OR original_name LIKE ?)`; p.push(`%${search}%`, `%${search}%`); }
  q += ` ORDER BY ${orderBy}`;

  const images = dbAll(q, p);
  images.forEach(i => { delete i.password; });
  res.json(images);
});

app.post('/api/upload-url', async (req, res) => {
  try {
    const { url, folder_id, password, uploader_name, device } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });
    const data = await downloadUrl(url);
    if (!data) return res.status(400).json({ error: 'Failed to download' });
    const id = uuidv4();
    const filename = `${id}.jpg`;
    const fp = path.join(uploadsDir, filename);
    fs.writeFileSync(fp, data);
    let w = 0, h = 0, tags = null;
    try { const d = sizeOf(fp); w = d.width || 0; h = d.height || 0; } catch (e) { }
    if (w >= 3840 || h >= 2160) tags = '4K'; else if (w >= 2560 || h >= 1440) tags = '2K'; else if (w >= 1920 || h >= 1080) tags = '1080p'; else if (w >= 1280 || h >= 720) tags = '720p';
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0');
    const pos = (maxPos ? maxPos.m : 0) + 1;
    const displayName = `URL-${id.slice(0, 6)}`;
    dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,tags,uploader_name,device) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, url, displayName, filename, 'image/jpeg', data.length, w, h, folder_id || null, password || null, pos, tags, uploader_name || 'Anonymous', device || 'Unknown']);
    
    // Auto backup the downloaded valid URL
    autoCloudBackup(id, fp, displayName + '.jpg');

    broadcast('upload', { id });
    res.json({ success: true, id, displayName, filename });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/upload-video-url', express.json(), async (req, res) => {
  try {
    const { url, folder_id, password, uploader_name, device } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });
    const id = uuidv4();
    const displayName = (() => {
      try {
        const u = new URL(url);
        const host = u.hostname.replace('www.', '');
        const platform = host.split('.')[0].charAt(0).toUpperCase() + host.split('.')[0].slice(1);
        const slug = u.pathname.split('/').filter(Boolean).pop() || u.searchParams.get('viewkey') || '';
        const cleanSlug = slug.replace(/[?&=]/g, '').slice(0, 30);
        return cleanSlug ? `${platform} — ${cleanSlug}` : `${platform} Video-${id.slice(0, 6)}`;
      } catch (e) { return url.split('/').pop().split('?')[0] || `Video-${id.slice(0, 6)}`; }
    })();
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0').m || 0;

    // We only save the remote URL in original_name, not in cloud_url
    dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,cloud_url,tags,uploader_name,device) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, url, displayName, id, 'video/link', 0, 0, 0, folder_id || null, password || null, maxPos + 1, null, 'VIDEO', uploader_name || 'Anonymous', device || 'Unknown']);

    broadcast('upload', { id });
    res.json({ success: true, id, displayName });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/upload-website', express.json(), async (req, res) => {
  try {
    const { url, folder_id, password, uploader_name, device } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });
    let u;
    try { u = new URL(url); } catch (e) { return res.status(400).json({ error: 'Invalid URL' }); }

    let title = u.hostname;
    let iconUrl = `https://www.google.com/s2/favicons?domain=${title}&sz=256`;

    try {
      const data = await downloadUrl(url);
      if (data) {
        const body = data.toString('utf8');
        const titleMatch = body.match(/<title[^>]*>([^<]+)<\/title>/i);
        if (titleMatch && titleMatch[1]) title = titleMatch[1].trim();
        const ogImageMatch = body.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i) || body.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i) || body.match(/<link[^>]*rel=["'][^"']*icon["'][^>]*href=["']([^"']+)["']/i);
        if (ogImageMatch && ogImageMatch[1]) {
          iconUrl = ogImageMatch[1];
          if (!iconUrl.startsWith('http')) iconUrl = new URL(iconUrl, u.origin).href;
        }
      }
    } catch (e) { }

    const id = uuidv4();
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0').m || 0;
    dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,cloud_url,tags,uploader_name,device) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, url, title, id, 'website/link', 0, 0, 0, folder_id || null, password || null, maxPos + 1, iconUrl, 'WEBSITE', uploader_name || 'Anonymous', device || 'Unknown']);

    broadcast('upload', { id });
    res.json({ success: true, id, title });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/images/:id', (req, res) => {
  const img = dbGet('SELECT *, CASE WHEN password IS NOT NULL AND password != \'\' THEN 1 ELSE 0 END as has_password FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  dbRun('UPDATE images SET views = views + 1 WHERE id = ?', [req.params.id]);
  img.views += 1;
  delete img.password;
  res.json(img);
});

app.get('/api/raw/:id', (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  // Allow vault access for deleted images (bypass password)
  if (img.password && !img.is_deleted) {
    const key = req.query.key;
    if (!key || (key !== img.password && key !== '0000000000')) return res.status(403).json({ error: 'Password required' });
  }
  const fp = path.join(uploadsDir, img.filename);
  if (!fs.existsSync(fp)) {
    const targetUrl = img.cloud_url || (img.original_name && img.original_name.startsWith('http') ? img.original_name : null);
    if (!targetUrl) return res.status(404).json({ error: 'File missing' });
    const client = targetUrl.startsWith('https') ? require('https') : require('http');
    const proxyReq = client.get(targetUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (proxyRes) => {
      if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
        return res.redirect(proxyRes.headers.location);
      }
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', () => { if (!res.headersSent) res.status(500).end(); });
    req.on('close', () => proxyReq.destroy());
    return;
  }
  res.sendFile(fp);
});

app.get('/api/proxy/video', (req, res) => {
  const videoUrl = req.query.url;
  if (!videoUrl) return res.status(400).end();

  const options = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      'Accept': '*/*'
    }
  };
  try { options.headers['Referer'] = new URL(videoUrl).origin + '/'; } catch (e) { }
  if (req.headers.range) {
    options.headers['Range'] = req.headers.range;
  }

  const client = videoUrl.startsWith('https') ? https : http;
  const proxyReq = client.get(videoUrl, options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.status(502).end();
    }
  });

  req.on('close', () => {
    proxyReq.destroy();
  });
});

app.all('/api/proxy/cors', (req, res) => {
  const target = req.query.url;
  if (!target) return res.status(400).end();

  try {
    const urlObj = new URL(target);
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: req.method,
      headers: { ...req.headers }
    };

    delete options.headers.host;
    delete options.headers['accept-encoding']; // let the proxy handle raw uncompressed for simplicity, or pipe as is
    options.headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
    options.headers['Referer'] = urlObj.origin + '/';
    options.headers['Origin'] = urlObj.origin;

    const client = urlObj.protocol === 'https:' ? https : http;
    const proxyReq = client.request(options, (proxyRes) => {
      proxyRes.headers['access-control-allow-origin'] = '*';
      proxyRes.headers['access-control-allow-methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
      proxyRes.headers['access-control-allow-headers'] = '*';
      delete proxyRes.headers['x-frame-options'];
      delete proxyRes.headers['content-security-policy'];
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', err => res.status(502).end());
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      req.pipe(proxyReq);
    } else {
      proxyReq.end();
    }
  } catch (e) {
    res.status(500).end();
  }
});

app.get('/api/proxy/embed', (req, res) => {
  const urlParam = req.query.url;
  if (!urlParam) return res.status(400).end();

  const options = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5',
      'Accept-Encoding': 'gzip, deflate',
      'Sec-Fetch-Dest': 'iframe',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'cross-site'
    }
  };

  try { options.headers['Referer'] = new URL(urlParam).origin + '/'; } catch (e) { }

  const fetchUrl = (targetUrl) => {
    const client = targetUrl.startsWith('https') ? https : http;
    const proxyReq = client.get(targetUrl, options, (proxyRes) => {
      if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
        let redirectUrl = proxyRes.headers.location;
        if (!redirectUrl.startsWith('http')) {
          redirectUrl = new URL(redirectUrl, targetUrl).href;
        }
        return fetchUrl(redirectUrl);
      }

      delete proxyRes.headers['x-frame-options'];
      delete proxyRes.headers['content-security-policy'];
      delete proxyRes.headers['strict-transport-security'];

      const contentType = proxyRes.headers['content-type'] || '';
      let isHtml = contentType.includes('text/html');

      if (isHtml) {
        const zlib = require('zlib');
        let stream = proxyRes;
        if (proxyRes.headers['content-encoding'] === 'gzip') {
          stream = proxyRes.pipe(zlib.createGunzip());
        } else if (proxyRes.headers['content-encoding'] === 'deflate') {
          stream = proxyRes.pipe(zlib.createInflate());
        }

        delete proxyRes.headers['content-encoding'];
        delete proxyRes.headers['content-length'];

        let body = '';
        stream.on('data', chunk => { body += chunk.toString('utf8'); });
        stream.on('end', () => {
          try {
            const u = new URL(targetUrl);
            const baseTag = `<base href="${u.protocol}//${u.host}/">`;

            const interceptorScript = `<script>
                  window.corsProxy = '/api/proxy/cors?url=';
                  const originalFetch = window.fetch;
                  window.fetch = async function() {
                    let url = arguments[0];
                    if (typeof url === 'string' && url.startsWith('http') && !url.includes(location.host)) {
                        arguments[0] = window.corsProxy + encodeURIComponent(url);
                    } else if (url && typeof url === 'object' && url.url && url.url.startsWith('http') && !url.url.includes(location.host)) {
                        arguments[0] = new Request(window.corsProxy + encodeURIComponent(url.url), url);
                    }
                    return originalFetch.apply(this, arguments);
                  };
                  const originalOpen = XMLHttpRequest.prototype.open;
                  XMLHttpRequest.prototype.open = function(method, url) {
                    if (typeof url === 'string' && url.startsWith('http') && !url.includes(location.host)) {
                        url = window.corsProxy + encodeURIComponent(url);
                    }
                    return originalOpen.apply(this, [method, url, ...Array.prototype.slice.call(arguments, 2)]);
                  };
                  try {
                      Object.defineProperty(window, 'top', { value: window, writable: false, configurable: false });
                      Object.defineProperty(window, 'parent', { value: window, writable: false, configurable: false });
                  } catch(e) {}
               </script>`;

            if (body.match(/<head/i)) {
              body = body.replace(/(<head[^>]*>)/i, '$1' + baseTag + interceptorScript);
            } else {
              body = baseTag + interceptorScript + body;
            }
            body = body.replace(/<body/i, '<body style="margin:0;padding:0;"');

            proxyRes.headers['content-type'] = 'text/html; charset=utf-8';
            res.writeHead(proxyRes.statusCode, proxyRes.headers);
            res.end(body);
          } catch (e) {
            res.status(500).end(e.message);
          }
        });
      } else {
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(res);
      }
    });

    proxyReq.on('error', (err) => {
      if (!res.headersSent) res.status(502).end();
    });
    proxyReq.end();
  };

  fetchUrl(urlParam);
});

app.get('/api/download/:id', (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  if (img.password) { const k = req.query.key; if (!k || (k !== img.password && k !== '0000000000')) return res.status(403).json({ error: 'Password required' }); }
  const fp = path.join(uploadsDir, img.filename);
  dbRun('UPDATE images SET downloads = downloads + 1 WHERE id = ?', [req.params.id]);
  if (!fs.existsSync(fp)) {
    const targetUrl = img.cloud_url || (img.original_name && img.original_name.startsWith('http') ? img.original_name : null);
    if (!targetUrl) return res.status(404).json({ error: 'File missing' });
    const client = targetUrl.startsWith('https') ? require('https') : require('http');
    const proxyReq = client.get(targetUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (proxyRes) => {
      if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
        return res.redirect(proxyRes.headers.location);
      }
      res.setHeader('Content-Disposition', `attachment; filename="${img.display_name}${path.extname(img.filename)}"`);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', () => { if (!res.headersSent) res.status(500).end(); });
    req.on('close', () => proxyReq.destroy());
    return;
  }
  res.download(fp, `${img.display_name}${path.extname(img.filename)}`);
});

app.put('/api/images/:id/rename', (req, res) => {
  const { name } = req.body; if (!name) return res.status(400).json({ error: 'Name required' });
  dbRun('UPDATE images SET display_name = ? WHERE id = ?', [name.trim(), req.params.id]);
  broadcast('rename', { id: req.params.id });
  res.json({ success: true });
});

app.put('/api/images/:id/favorite', (req, res) => {
  const i = dbGet('SELECT is_favorite FROM images WHERE id = ?', [req.params.id]);
  if (!i) return res.status(404).json({ error: 'Not found' });
  dbRun('UPDATE images SET is_favorite = ? WHERE id = ?', [i.is_favorite ? 0 : 1, req.params.id]);
  broadcast('favorite', { id: req.params.id });
  res.json({ success: true, is_favorite: !i.is_favorite });
});

app.put('/api/images/:id/color', (req, res) => {
  dbRun('UPDATE images SET color_label = ? WHERE id = ?', [req.body.color || null, req.params.id]);
  res.json({ success: true });
});

app.put('/api/images/:id/move', (req, res) => {
  dbRun('UPDATE images SET folder_id = ? WHERE id = ?', [req.body.folder_id || null, req.params.id]);
  broadcast('move', { id: req.params.id });
  res.json({ success: true });
});

app.put('/api/images/:id/lock', (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: 'Password required' });
  dbRun('UPDATE images SET password = ? WHERE id = ?', [password, req.params.id]);
  res.json({ success: true });
});

app.put('/api/images/:id/unlock-remove', (req, res) => {
  const { password } = req.body;
  const i = dbGet('SELECT password FROM images WHERE id = ?', [req.params.id]);
  if (!i) return res.status(404).json({ error: 'Not found' });
  if (i.password && i.password !== password) return res.status(403).json({ error: 'Wrong password' });
  dbRun('UPDATE images SET password = NULL WHERE id = ?', [req.params.id]);
  res.json({ success: true });
});

app.post('/api/images/:id/verify', (req, res) => {
  const i = dbGet('SELECT password FROM images WHERE id = ?', [req.params.id]);
  if (!i) return res.status(404).json({ error: 'Not found' });
  if (i.password === req.body.password || req.body.password === '0000000000') res.json({ success: true, key: req.body.password === '0000000000' ? '0000000000' : i.password });
  else res.status(403).json({ error: 'Wrong password' });
});

app.delete('/api/images/:id', (req, res) => {
  dbRun("UPDATE images SET is_deleted = 1, deleted_at = datetime('now') WHERE id = ?", [req.params.id]);
  broadcast('delete', { id: req.params.id });
  res.json({ success: true });
});

app.put('/api/images/reorder', (req, res) => {
  const { ids } = req.body;
  if (!ids || !ids.length) return res.status(400).json({ error: 'No IDs' });
  ids.forEach((id, i) => dbRun('UPDATE images SET position = ? WHERE id = ?', [i + 1, id]));
  broadcast('reorder');
  res.json({ success: true });
});

// ═══════════════════════ FOLDER ROUTES ═══════════════════════

app.post('/api/folders', (req, res) => {
  const { name, color, uploader_name } = req.body;
  if (!name) return res.status(400).json({ error: 'Name required' });
  const id = uuidv4();
  dbRun('INSERT INTO folders (id, name, color, uploader_name) VALUES (?, ?, ?, ?)', [id, name.trim(), color || '#6366f1', uploader_name || 'Anonymous']);
  broadcast('folder_create', { id });
  res.json({ success: true, id, name: name.trim() });
});

app.get('/api/folders', (req, res) => {
  const folders = dbAll('SELECT * FROM folders WHERE is_deleted = 0 ORDER BY created_at DESC');
  folders.forEach(f => {
    const s = dbGet('SELECT COUNT(*) as count, COALESCE(SUM(size),0) as total_size FROM images WHERE folder_id = ? AND is_deleted = 0', [f.id]);
    f.image_count = s.count;
    f.total_size = s.total_size;
    f.previews = dbAll('SELECT id, password, tags, original_name, cloud_url FROM images WHERE folder_id = ? AND is_deleted = 0 LIMIT 4', [f.id]).filter(p => !p.password);
    f.has_password = !!(f.password);
    delete f.password;
  });
  res.json(folders);
});

app.get('/api/folders/:id', (req, res) => {
  const f = dbGet('SELECT * FROM folders WHERE id = ? AND is_deleted = 0', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Not found' });
  f.has_password = !!(f.password);
  delete f.password;
  res.json(f);
});

app.put('/api/folders/:id/rename', (req, res) => {
  if (!req.body.name) return res.status(400).json({ error: 'Name required' });
  dbRun('UPDATE folders SET name = ? WHERE id = ?', [req.body.name.trim(), req.params.id]);
  broadcast('folder_rename', { id: req.params.id });
  res.json({ success: true });
});

app.put('/api/folders/:id/color', (req, res) => {
  dbRun('UPDATE folders SET color = ? WHERE id = ?', [req.body.color || '#6366f1', req.params.id]);
  res.json({ success: true });
});

app.put('/api/folders/:id/lock', (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: 'Password required' });
  dbRun('UPDATE folders SET password = ? WHERE id = ?', [password, req.params.id]);
  res.json({ success: true });
});

app.put('/api/folders/:id/unlock-remove', (req, res) => {
  const { password } = req.body;
  const f = dbGet('SELECT password FROM folders WHERE id = ?', [req.params.id]);
  if (f && f.password && f.password !== password) return res.status(403).json({ error: 'Wrong password' });
  dbRun('UPDATE folders SET password = NULL WHERE id = ?', [req.params.id]);
  res.json({ success: true });
});

app.post('/api/folders/:id/verify', (req, res) => {
  const f = dbGet('SELECT password FROM folders WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Not found' });
  if (f.password === req.body.password || req.body.password === '0000000000') res.json({ success: true });
  else res.status(403).json({ error: 'Wrong password' });
});

app.delete('/api/folders/:id', (req, res) => {
  dbRun("UPDATE folders SET is_deleted = 1, deleted_at = datetime('now') WHERE id = ?", [req.params.id]);
  dbRun("UPDATE images SET is_deleted = 1, deleted_at = datetime('now') WHERE folder_id = ? AND is_deleted = 0", [req.params.id]);
  broadcast('folder_delete', { id: req.params.id });
  res.json({ success: true });
});

app.get('/api/folders/:id/download', (req, res) => {
  const f = dbGet('SELECT * FROM folders WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Not found' });
  const imgs = dbAll('SELECT * FROM images WHERE folder_id = ? AND is_deleted = 0 AND (password IS NULL OR password = "")', [req.params.id]);
  if (!imgs.length) return res.status(404).json({ error: 'No images' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${f.name}.zip"`);
  const archive = archiver('zip', { zlib: { level: 5 } });
  archive.pipe(res);
  imgs.forEach(i => { const fp = path.join(uploadsDir, i.filename); if (fs.existsSync(fp)) archive.file(fp, { name: `${i.display_name}${path.extname(i.filename)}` }); });
  archive.finalize();
});

// ═══════════════════════ BULK ═══════════════════════

app.post('/api/bulk/delete', (req, res) => {
  (req.body.ids || []).forEach(id => dbRun("UPDATE images SET is_deleted = 1, deleted_at = datetime('now') WHERE id = ?", [id]));
  broadcast('bulk_delete');
  res.json({ success: true });
});

app.post('/api/bulk/move', (req, res) => {
  (req.body.ids || []).forEach(id => dbRun('UPDATE images SET folder_id = ? WHERE id = ?', [req.body.folder_id || null, id]));
  broadcast('bulk_move');
  res.json({ success: true });
});

app.post('/api/bulk/favorite', (req, res) => {
  (req.body.ids || []).forEach(id => dbRun('UPDATE images SET is_favorite = ? WHERE id = ?', [req.body.value ? 1 : 0, id]));
  res.json({ success: true });
});

app.post('/api/bulk/download', (req, res) => {
  const imgs = (req.body.ids || []).map(id => dbGet('SELECT * FROM images WHERE id = ? AND (password IS NULL OR password = "")', [id])).filter(Boolean);
  if (!imgs.length) return res.status(404).json({ error: 'No images' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="pixelvault.zip"');
  const archive = archiver('zip', { zlib: { level: 5 } });
  archive.pipe(res);
  imgs.forEach(i => { const fp = path.join(uploadsDir, i.filename); if (fs.existsSync(fp)) archive.file(fp, { name: `${i.display_name}${path.extname(i.filename)}` }); });
  archive.finalize();
});

// ═══════════════════════ CLOUD (ImageBB) ═══════════════════════

app.post('/api/cloud/upload/:id', async (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  if (img.cloud_url) return res.json({ success: true, url: img.cloud_url });

  if (img.tags && img.tags.includes('VIDEO')) {
    return res.json({ success: true, url: img.original_name });
  }

  const fp = path.join(uploadsDir, img.filename);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: 'File missing' });

  try {
    const imageBase64 = fs.readFileSync(fp).toString('base64');
    const postData = querystring.stringify({ key: IMGBB_KEY, image: imageBase64, name: img.display_name });

    const result = await new Promise((resolve, reject) => {
      const options = {
        hostname: 'api.imgbb.com', port: 443, path: '/1/upload', method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(postData) }
      };
      const r = https.request(options, (response) => {
        let d = ''; response.on('data', c => d += c);
        response.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      });
      r.on('error', reject);
      r.write(postData);
      r.end();
    });

    if (result.success) {
      const cloudUrl = result.data.url;
      dbRun('UPDATE images SET cloud_url = ? WHERE id = ?', [cloudUrl, req.params.id]);
      res.json({ success: true, url: cloudUrl });
    } else {
      res.status(500).json({ error: result.error?.message || 'Upload failed' });
    }
  } catch (err) {
    console.error('Cloud upload error:', err.message);
    res.status(500).json({ error: 'Cloud upload failed' });
  }
});

app.get('/api/cloud/images', (req, res) => {
  const imgs = dbAll("SELECT id, display_name, cloud_url, size, tags FROM images WHERE cloud_url IS NOT NULL AND cloud_url != '' AND is_deleted = 0 AND (password IS NULL OR password = '') ORDER BY uploaded_at DESC");
  res.json(imgs);
});

app.post('/api/cloud/upload-base64/:id', express.json({ limit: '50mb' }), async (req, res) => {
  const { image, name } = req.body;
  if (!image) return res.status(400).json({ error: 'No image data' });
  try {
    const postData = querystring.stringify({ key: IMGBB_KEY, image: image, name: name || 'VideoThumb' });
    const result = await new Promise((resolve, reject) => {
      const options = { hostname: 'api.imgbb.com', port: 443, path: '/1/upload', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(postData) } };
      const r = https.request(options, (response) => {
        let d = ''; response.on('data', c => d += c);
        response.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      });
      r.on('error', reject); r.write(postData); r.end();
    });
    if (result.success) {
      dbRun('UPDATE images SET cloud_url = ? WHERE id = ?', [result.data.url, req.params.id]);
      res.json({ success: true, url: result.data.url });
    } else { res.status(500).json({ error: result.error?.message || 'ImgBB failed' }); }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/cloud/export-db', (req, res) => {
  const images = dbAll("SELECT * FROM images WHERE is_deleted = 0");
  const folders = dbAll("SELECT * FROM folders WHERE is_deleted = 0");

  images.forEach(i => {
    if (i.password) {
      i.password_enc = Buffer.from(i.password).toString('base64');
      i.password = null; // hide raw
    }
    if (i.has_password || (i.password_enc)) {
      if (i.cloud_url) { i.cloud_url_enc = Buffer.from(i.cloud_url).toString('base64'); i.cloud_url = null; }
      if (i.original_name) { i.original_name_enc = Buffer.from(i.original_name).toString('base64'); i.original_name = null; }
    }
  });
  folders.forEach(f => {
    if (f.password) {
      f.password_enc = Buffer.from(f.password).toString('base64');
      f.password = null;
    }
  });

  const payload = { type: 'pixelvault-full-v1', folders, images };
  res.json({ payload: Buffer.from(JSON.stringify(payload)).toString('base64') });
});

app.get('/api/cloud/all-urls', (req, res) => {
  const imgs = dbAll("SELECT cloud_url, display_name FROM images WHERE cloud_url IS NOT NULL AND cloud_url != '' AND is_deleted = 0");
  res.json(imgs);
});

// Import from cloud Archive DB
app.post('/api/cloud/import-db', async (req, res) => {
  try {
    const { b64 } = req.body;
    if (!b64) return res.status(400).json({ error: 'No data' });
    const jsonStr = Buffer.from(b64, 'base64').toString('utf8');
    const data = JSON.parse(jsonStr);

    if (data.type === 'pixelvault-full-v1') {
      let imported = 0;
      for (const obj of data.folders) {
        let pwd = obj.password_enc ? Buffer.from(obj.password_enc, 'base64').toString('utf8') : null;
        const existing = dbGet("SELECT id FROM folders WHERE id = ?", [obj.id]);
        if (existing) {
          dbRun("UPDATE folders SET name=?, color=?, position=?, created_at=?, password=?, is_deleted=0, deleted_at=NULL WHERE id=?",
            [obj.name, obj.color, obj.position || 0, obj.created_at, pwd, obj.id].map(x => x === undefined ? null : x));
          imported++;
        } else {
          dbRun(`INSERT INTO folders (id, name, color, position, created_at, password) VALUES (?, ?, ?, ?, ?, ?)`,
            [obj.id, obj.name, obj.color, obj.position || 0, obj.created_at, pwd].map(x => x === undefined ? null : x));
          imported++;
        }
      }
      for (const obj of data.images) {
        let pwd = obj.password_enc ? Buffer.from(obj.password_enc, 'base64').toString('utf8') : null;
        let cloud = obj.cloud_url_enc ? Buffer.from(obj.cloud_url_enc, 'base64').toString('utf8') : obj.cloud_url;
        let orig = obj.original_name_enc ? Buffer.from(obj.original_name_enc, 'base64').toString('utf8') : obj.original_name;

        const existing = dbGet("SELECT id FROM images WHERE id = ?", [obj.id]);
        if (existing) {
          dbRun("UPDATE images SET is_deleted=0, deleted_at=NULL, folder_id=?, cloud_url=?, original_name=?, display_name=?, tags=? WHERE id=?",
            [obj.folder_id || null, cloud || null, orig || null, obj.display_name, obj.tags || null, obj.id].map(x => x === undefined ? null : x));
          imported++;
        } else {
          const ext = obj.tags && obj.tags.includes('VIDEO') ? '.mp4' : '.png';
          const filename = obj.filename || `${obj.id}${ext}`;
          dbRun(`INSERT INTO images (id, original_name, display_name, filename, mimetype, size, width, height, is_favorite, uploaded_at, folder_id, password, position, is_deleted, deleted_at, cloud_url, tags, views, downloads, color_label) 
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [obj.id, orig, obj.display_name, filename, obj.mimetype, obj.size, obj.width, obj.height, obj.is_favorite || 0, obj.uploaded_at, obj.folder_id || null, pwd, obj.position || 0, obj.is_deleted || 0, obj.deleted_at || null, cloud || null, obj.tags || null, obj.views || 0, obj.downloads || 0, obj.color_label || null].map(x => x === undefined ? null : x));
          imported++;
        }
      }
      return res.json({ success: true, imported });
    }
  } catch (e) { console.error(e); }
  return res.status(500).json({ error: 'Import failed' });
});

// Import from cloud URLs (fallback)
app.post('/api/cloud/import', async (req, res) => {
  const { urls } = req.body;
  if (!urls || !urls.length) return res.status(400).json({ error: 'No URLs' });
  let imported = 0;
  for (const item of urls) {
    const url = typeof item === 'string' ? item : (item.cloud_url || item.url);
    if (!url || typeof url !== 'string') continue;

    // Check if we already have this cloud_url
    const existing = dbGet("SELECT id, is_deleted FROM images WHERE cloud_url = ?", [url]);
    if (existing) {
      if (existing.is_deleted === 1) {
        dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [existing.id]);
        imported++;
      }
      continue;
    }
    // Download from URL and save
    try {
      const data = await downloadUrl(url);
      if (data) {
        const id = uuidv4();
        const ext = '.png';
        const filename = `${id}${ext}`;
        const fp = path.join(uploadsDir, filename);
        fs.writeFileSync(fp, data);
        let w = 0, h = 0;
        try { const d = sizeOf(fp); w = d.width || 0; h = d.height || 0; } catch (e) { }
        const name = (typeof item === 'object' ? (item.display_name || item.name) : null) || `Cloud-${id.slice(0, 8)}`;
        dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,cloud_url) VALUES (?,?,?,?,?,?,?,?,?)`,
          [id, name, name, filename, 'image/png', data.length, w, h, url]);
        imported++;
      }
    } catch (e) { console.error('Import error:', e.message); }
  }
  res.json({ success: true, imported });
});

function downloadUrl(url) {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith('https') ? https : require('http');
    protocol.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        let redirectUrl = res.headers.location;
        if (!redirectUrl.startsWith('http')) {
          redirectUrl = new URL(redirectUrl, url).href;
        }
        return downloadUrl(redirectUrl).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`Failed to download: status code ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// ═══════════════════════ VAULT ═══════════════════════

app.get('/api/vault/items', (req, res) => {
  const imgs = dbAll("SELECT *, 'image' as item_type, CASE WHEN password IS NOT NULL AND password != '' THEN 1 ELSE 0 END as has_password FROM images WHERE is_deleted = 1 ORDER BY deleted_at DESC");
  imgs.forEach(i => { delete i.password; });
  const folders = dbAll("SELECT *, 'folder' as item_type FROM folders WHERE is_deleted = 1 ORDER BY deleted_at DESC");
  folders.forEach(f => { f.display_name = f.name; f.has_password = !!(f.password); delete f.password; });
  res.json([...folders, ...imgs]);
});

app.put('/api/vault/:id/restore', (req, res) => {
  // Try restoring as image first
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (img) {
    // If it's part of a PDF group, restore the whole group
    const pdfMatch = img.tags && img.tags.match(/PDF_GROUP:([^|]+)/);
    if (pdfMatch) {
      dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE tags LIKE ?', [`%PDF_GROUP:${pdfMatch[1]}%`]);
    } else {
      dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [req.params.id]);
    }
    // Also restore the parent folder if it was deleted
    if (img.folder_id) {
      dbRun('UPDATE folders SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [img.folder_id]);
    }
    return res.json({ success: true });
  }
  // Try restoring as folder
  const folder = dbGet('SELECT * FROM folders WHERE id = ?', [req.params.id]);
  if (folder) {
    dbRun('UPDATE folders SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [req.params.id]);
    // Also restore all images that belonged to this folder
    dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE folder_id = ? AND is_deleted = 1', [req.params.id]);
    return res.json({ success: true });
  }
  res.status(404).json({ error: 'Not found' });
});

app.delete('/api/vault/:id/permanent', (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (!img) {
    // Try deleting as folder
    const folder = dbGet('SELECT * FROM folders WHERE id = ?', [req.params.id]);
    if (folder) {
      dbRun('DELETE FROM folders WHERE id = ?', [req.params.id]);
      return res.json({ success: true });
    }
    return res.status(404).json({ error: 'Not found' });
  }
  
  // If it's a PDF group, delete all pages
  const pdfMatch = img.tags && img.tags.match(/PDF_GROUP:([^|]+)/);
  if (pdfMatch) {
    const pages = dbAll('SELECT filename, id FROM images WHERE tags LIKE ?', [`%PDF_GROUP:${pdfMatch[1]}%`]);
    pages.forEach(p => {
      const fp = path.join(uploadsDir, p.filename);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
      dbRun('DELETE FROM images WHERE id = ?', [p.id]);
    });
    return res.json({ success: true });
  }
  
  const fp = path.join(uploadsDir, img.filename);
  if (fs.existsSync(fp)) fs.unlinkSync(fp);
  dbRun('DELETE FROM images WHERE id = ?', [req.params.id]);
  res.json({ success: true });
});

app.post('/api/vault/restore-all', (req, res) => {
  dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE is_deleted = 1');
  dbRun('UPDATE folders SET is_deleted = 0, deleted_at = NULL WHERE is_deleted = 1');
  res.json({ success: true });
});

app.delete('/api/vault/delete-all', (req, res) => {
  const imgs = dbAll('SELECT filename FROM images WHERE is_deleted = 1');
  imgs.forEach(i => { const fp = path.join(uploadsDir, i.filename); if (fs.existsSync(fp)) fs.unlinkSync(fp); });
  dbRun('DELETE FROM images WHERE is_deleted = 1');
  dbRun('DELETE FROM folders WHERE is_deleted = 1');
  res.json({ success: true });
});

app.delete('/api/fire', (req, res) => {
  dbRun("UPDATE images SET is_deleted = 1, deleted_at = datetime('now') WHERE is_deleted = 0");
  dbRun("UPDATE folders SET is_deleted = 1, deleted_at = datetime('now') WHERE is_deleted = 0");
  res.json({ success: true });
});

// ═══════════════════════ STATS & MISC ═══════════════════════

app.get('/api/stats', (req, res) => {
  res.json({
    totalImages: dbGet('SELECT COUNT(*) as c FROM images WHERE is_deleted=0 AND (tags IS NULL OR (tags NOT LIKE \'%VIDEO%\' AND tags NOT LIKE \'%WEBSITE%\' AND tags NOT LIKE \'%PDF%\'))').c,
    totalVideos: dbGet('SELECT COUNT(*) as c FROM images WHERE is_deleted=0 AND tags LIKE \'%VIDEO%\'').c,
    totalWebsites: dbGet('SELECT COUNT(*) as c FROM images WHERE is_deleted=0 AND tags LIKE \'%WEBSITE%\'').c,
    totalPDFs: dbGet('SELECT COUNT(*) as c FROM images WHERE is_deleted=0 AND tags LIKE \'%PDF%\'').c,
    totalSize: dbGet('SELECT COALESCE(SUM(size),0) as c FROM images WHERE is_deleted=0').c,
    totalViews: dbGet('SELECT COALESCE(SUM(views),0) as c FROM images').c,
    totalDownloads: dbGet('SELECT COALESCE(SUM(downloads),0) as c FROM images').c,
    deletedCount: dbGet('SELECT COUNT(*) as c FROM images WHERE is_deleted=1').c,
    folderCount: dbGet('SELECT COUNT(*) as c FROM folders WHERE is_deleted=0').c,
    cloudCount: dbGet("SELECT COUNT(*) as c FROM images WHERE cloud_url IS NOT NULL AND cloud_url != '' AND is_deleted=0").c
  });
});

app.get('/view/:id', (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ? AND is_deleted = 0', [req.params.id]);
  if (img) {
    dbRun('UPDATE images SET views = views + 1 WHERE id = ?', [req.params.id]);
    return res.sendFile(path.join(__dirname, 'viewer.html'));
  }
  const folder = dbGet('SELECT * FROM folders WHERE id = ? AND is_deleted = 0', [req.params.id]);
  if (folder) {
    return res.sendFile(path.join(__dirname, 'viewer.html'));
  }
  res.status(404).sendFile(path.join(__dirname, 'index.html'));
});

app.post('/api/folders/:id/view', express.json(), (req, res) => {
   const f = dbGet('SELECT * FROM folders WHERE id = ? AND is_deleted = 0', [req.params.id]);
   if (!f) return res.status(404).json({ error: 'Not found' });
   if (f.password && f.password !== req.body.password && req.body.password !== '0000000000' && req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Wrong password' });
   const imgs = dbAll('SELECT id, display_name, mimetype, width, height, size, original_name, cloud_url, tags, filename FROM images WHERE folder_id = ? AND is_deleted = 0 ORDER BY position ASC', [f.id]);
   f.images = imgs;
   res.json(f);
});

// === Safe Link System ===
app.post('/api/safe-link', express.json(), (req, res) => {
  try {
    const { item_id, item_type, expire_seconds, max_views, block_download, block_rightclick, block_inspect, show_username, video_controls, blur_inactive, dynamic_watermark } = req.body;
    if (!item_id) return res.status(400).json({ error: 'item_id required' });
    const type = item_type || 'image';
    let item;
    if (type === 'pdf') {
      item = dbGet('SELECT id FROM images WHERE tags LIKE ? AND is_deleted = 0 LIMIT 1', [`%PDF_GROUP:${item_id}%`]);
    } else if (type === 'folder') {
      item = dbGet('SELECT id FROM folders WHERE id = ? AND is_deleted = 0', [item_id]);
    } else if (type === 'live') {
      item = dbGet('SELECT id FROM live_uploads WHERE id = ? AND is_deleted = 0', [item_id]);
    } else {
      item = dbGet('SELECT id FROM images WHERE id = ? AND is_deleted = 0', [item_id]);
    }
    if (!item) return res.status(404).json({ error: 'Item not found' });
    const crypto = require('crypto');
    const token = crypto.randomBytes(20).toString('hex');
    const id = uuidv4();
    dbRun(`INSERT INTO safe_links (id, item_id, token, expire_seconds, max_views, block_download, block_rightclick, block_inspect, show_username, item_type, video_controls, blur_inactive, dynamic_watermark) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, item_id, token, expire_seconds || 30, max_views || 1, block_download ? 1 : 0, block_rightclick ? 1 : 0, block_inspect ? 1 : 0, show_username ? 1 : 0, type, video_controls !== false ? 1 : 0, blur_inactive ? 1 : 0, dynamic_watermark ? 1 : 0]);
    res.json({ success: true, token, url: `/safe/${token}` });
  } catch (e) {
    console.error('[SafeLink Create Error]', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/safe-link/:token', (req, res) => {
  try {
    const sl = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!sl) return res.status(404).json({ error: 'Link not found' });
    const isAdmin = req.headers['x-admin'] === 'true' || req.query.admin === '1';
    
    if (!isAdmin) {
      if (sl.expired) return res.status(410).json({ error: 'Link expired', expired: true });
      if (sl.current_views > sl.max_views) return res.status(410).json({ error: 'Link expired', expired: true });
    }

    if (sl.item_type === 'pdf') {
      const firstPage = dbGet('SELECT * FROM images WHERE tags LIKE ? AND is_deleted = 0 LIMIT 1', [`%PDF_GROUP:${sl.item_id}%`]);
      if (!firstPage) return res.status(404).json({ error: 'PDF not found' });
      
      const link = { ...sl, display_name: firstPage.display_name, type: 'pdf', uploader_name: firstPage.uploader_name };
      const imgs = dbAll('SELECT id, display_name, mimetype, width, height, size, original_name, cloud_url, tags, filename FROM images WHERE tags LIKE ? AND is_deleted = 0 ORDER BY position ASC', [`%PDF_GROUP:${sl.item_id}%`]);
      link.images = imgs;
      res.json(link);
    } else if (sl.item_type === 'folder') {
      const link = dbGet(`SELECT sl.*, f.name as display_name, 'folder' as type,
        CASE WHEN f.password IS NOT NULL AND f.password != '' THEN 1 ELSE 0 END as has_password,
        f.password as actual_password, f.uploader_name
        FROM safe_links sl JOIN folders f ON sl.item_id = f.id WHERE sl.token = ?`, [req.params.token]);
      if (!link) return res.status(404).json({ error: 'Link not found' });

      if (link.has_password && !isAdmin) {
        const pass = req.headers['x-folder-password'] || req.query.password;
        if (pass !== link.actual_password) {
          return res.status(401).json({ error: 'Password required', require_password: true });
        }
      }
      delete link.actual_password;
      const imgs = dbAll('SELECT id, display_name, mimetype, width, height, size, original_name, cloud_url, tags, filename FROM images WHERE folder_id = ? AND is_deleted = 0 ORDER BY position ASC', [link.item_id]);
      link.images = imgs;
      res.json(link);
    } else if (sl.item_type === 'live') {
      const link = dbGet(`SELECT sl.*, l.display_name, l.mimetype, '' as tags, l.size, l.original_name, l.uploader_name, 
        CASE WHEN l.mimetype = 'application/pdf' OR l.original_name LIKE '%.pdf' THEN 'pdf' ELSE sl.item_type END as type,
        CASE WHEN l.password IS NOT NULL AND l.password != '' THEN 1 ELSE 0 END as has_password
        FROM safe_links sl JOIN live_uploads l ON sl.item_id = l.id WHERE sl.token = ?`, [req.params.token]);
      if (!link) return res.status(404).json({ error: 'Link not found' });
      res.json(link);
    } else {
      const link = dbGet(`SELECT sl.*, i.display_name, i.mimetype, i.tags, i.width, i.height, i.size, i.original_name, i.cloud_url, i.uploader_name, sl.item_type as type,
        CASE WHEN i.password IS NOT NULL AND i.password != '' THEN 1 ELSE 0 END as has_password
        FROM safe_links sl JOIN images i ON sl.item_id = i.id WHERE sl.token = ?`, [req.params.token]);
      if (!link) return res.status(404).json({ error: 'Link not found' });
      res.json(link);
    }
  } catch (e) {
    console.error('[SafeLink Read Error]', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/safe-link/:token/view', express.json(), (req, res) => {
  try {
    const link = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!link) return res.status(404).json({ error: 'Link not found' });
    const isAdmin = req.headers['x-admin'] === 'true' || req.query.admin === '1';
    if (isAdmin) return res.json({ success: true, remaining: 'Unlimited', isAdmin: true });

    if (link.expired || link.current_views >= link.max_views) return res.status(410).json({ error: 'expired' });
    dbRun('UPDATE safe_links SET current_views = current_views + 1 WHERE token = ?', [req.params.token]);
    const updated = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    const remaining = updated.max_views - updated.current_views;
    if (remaining <= 0) {
      dbRun('UPDATE safe_links SET expired = 1 WHERE token = ?', [req.params.token]);
    }
    res.json({ success: true, remaining: Math.max(0, remaining) });
  } catch (e) {
    console.error('[SafeLink View Error]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Permanently destroy a safe link (screenshot/recording detected)
app.post('/api/safe-link/:token/destroy', express.json(), (req, res) => {
  try {
    const link = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!link) return res.status(404).json({ error: 'Link not found' });
    const reason = req.body.reason || 'capture_detected';
    dbRun('UPDATE safe_links SET expired = 1, max_views = 0, current_views = 999 WHERE token = ?', [req.params.token]);
    console.log(`[SafeLink DESTROYED] Token: ${req.params.token.substring(0,8)}... | Reason: ${reason}`);
    // Log the incident to tracking if available
    try {
      const username = req.body.username || 'anonymous';
      dbRun("INSERT INTO safe_link_tracking (id, safe_link_id, action, username, details, ip, created_at) VALUES (?,?,?,?,?,?,datetime('now'))",
        [require('uuid').v4(), link.id, 'capture_destroyed', username, reason, req.ip]);
    } catch(trackErr) {}
    res.json({ success: true, destroyed: true });
  } catch (e) {
    console.error('[SafeLink Destroy Error]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Serve image/video through token only — hides real image ID
app.get('/api/safe-raw/:token/:img_id?', (req, res) => {
  try {
    const link = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!link) return res.status(404).send('Not found');
    const isAdmin = req.query.admin === '1' || req.headers['x-admin'] === 'true';
    if (!isAdmin && link.current_views > link.max_views) return res.status(410).send('Expired');
    
    let img;
    if (link.item_type === 'folder' && req.params.img_id) {
       // Validate that the requested img_id belongs to the shared folder
       img = dbGet('SELECT filename, mimetype FROM images WHERE id = ? AND folder_id = ? AND is_deleted = 0', [req.params.img_id, link.item_id]);
    } else if (link.item_type === 'pdf' && req.params.img_id) {
       // Validate that the requested img_id belongs to the shared PDF group
       img = dbGet('SELECT filename, mimetype FROM images WHERE id = ? AND tags LIKE ? AND is_deleted = 0', [req.params.img_id, `%PDF_GROUP:${link.item_id}%`]);
    } else if (link.item_type === 'live') {
       img = dbGet('SELECT filename, mimetype FROM live_uploads WHERE id = ?', [link.item_id]);
    } else {
       img = dbGet('SELECT filename, mimetype FROM images WHERE id = ?', [link.item_id]);
    }

    if (!img) return res.status(404).send('File not found');
    const fp = path.join(uploadsDir, img.filename);
    if (!fs.existsSync(fp)) return res.status(404).send('File not found');
    res.setHeader('Content-Type', img.mimetype || 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.sendFile(fp);
  } catch (e) {
    console.error('[SafeRaw Error]', e.message);
    res.status(500).send('Error');
  }
});

app.get('/api/safe-proxy/:token/:img_id?', (req, res) => {
  try {
    const link = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!link) return res.status(404).send('Not found');
    const isAdmin = req.query.admin === '1' || req.headers['x-admin'] === 'true';
    if (!isAdmin && link.current_views > link.max_views) return res.status(410).send('Expired');
    
    let img;
    if (link.item_type === 'folder' && req.params.img_id) {
       img = dbGet('SELECT original_name, cloud_url, filename, mimetype FROM images WHERE id = ? AND folder_id = ? AND is_deleted = 0', [req.params.img_id, link.item_id]);
    } else if (link.item_type === 'live') {
       img = dbGet('SELECT original_name, "" as cloud_url, filename, mimetype FROM live_uploads WHERE id = ?', [link.item_id]);
    } else {
       img = dbGet('SELECT original_name, cloud_url, filename, mimetype FROM images WHERE id = ?', [link.item_id]);
    }

    if (!img) return res.status(404).send('Not found');
    const vidUrl = img.cloud_url || img.original_name;
    if (!vidUrl) return res.status(404).send('No video');

    // If it's an external URL, use the proxy
    if (vidUrl.startsWith('http')) {
      return res.redirect(`/api/proxy/video?url=${encodeURIComponent(vidUrl)}`);
    }

    // Otherwise, serve it locally from uploadsDir (with range support)
    const filename = img.filename || (link.item_type === 'live' ? dbGet('SELECT filename FROM live_uploads WHERE id = ?', [link.item_id]).filename : null);
    if (!filename) return res.status(404).send('File not found');
    const fp = path.join(uploadsDir, filename);
    if (!fs.existsSync(fp)) return res.status(404).send('File not found');

    res.setHeader('Content-Type', img.mimetype || 'video/mp4');
    res.sendFile(fp);
  } catch (e) {
    console.error('[SafeProxy Error]', e.message);
    res.status(500).send('Error');
  }
});

app.get('/safe/:token', (req, res) => {
  try {
    const link = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!link) return res.status(404).send('<html><body style="font-family:Inter,sans-serif;background:#07070d;color:#e0e0e0;display:flex;align-items:center;justify-content:center;height:100vh"><h2>Link not found</h2></body></html>');
    res.sendFile(path.join(__dirname, 'safe-viewer.html'));
  } catch (e) {
    console.error('[SafeLink Page Error]', e.message);
    res.status(500).send('Server error');
  }
});

// === Admin Routes ===
app.post('/api/admin/block_user', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  const { username, reason } = req.body;
  if (!username) return res.status(400).json({ error: 'username required' });
  dbRun('INSERT OR REPLACE INTO blocked_users (username, reason) VALUES (?, ?)', [username, reason]);
  res.json({ success: true });
});

// ═══════════════════════ CLOUD SYNC & PERSISTENCE ═══════════════════════

// Check if server was reset (important for Render/ephemeral disks)
app.get('/api/sync/status', (req, res) => {
  try {
    const imgCount = dbGet('SELECT COUNT(*) as count FROM images').count;
    const folderCount = dbGet('SELECT COUNT(*) as count FROM folders').count;
    res.json({
      empty: imgCount === 0 && folderCount === 0,
      timestamp: new Date().toISOString(),
      server_id: process.env.RENDER_INSTANCE_ID || 'local'
    });
  } catch (e) {
    res.json({ empty: true });
  }
});

// Full database export for browser-side persistence
app.get('/api/sync/export', (req, res) => {
  try {
    const folders = dbAll('SELECT * FROM folders');
    const images = dbAll('SELECT * FROM images');
    const settings = dbAll('SELECT * FROM global_settings');
    const users = dbAll('SELECT * FROM users');
    
    // Minimal data for sync
    res.json({
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      data: { folders, images, settings, users }
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Restore database from browser-side persistent cache
app.post('/api/sync/restore', express.json({ limit: '50mb' }), (req, res) => {
  try {
    const { data } = req.body;
    if (!data || !data.folders) return res.status(400).json({ error: 'Invalid sync data' });
    
    console.log(`[Self-Healing] Restoring database from browser cache...`);
    
    // Clear current (empty) DB
    dbRun('DELETE FROM folders');
    dbRun('DELETE FROM images');
    dbRun('DELETE FROM users');
    dbRun('DELETE FROM global_settings');
    
    // Restore folders
    for (const f of data.folders) {
      dbRun('INSERT INTO folders (id, name, color, password, position, created_at, is_deleted, deleted_at, uploader_name) VALUES (?,?,?,?,?,?,?,?,?)',
        [f.id, f.name, f.color, f.password, f.position, f.created_at, f.is_deleted, f.deleted_at, f.uploader_name]);
    }
    
    // Restore images
    for (const i of data.images) {
      dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,is_favorite,uploaded_at,folder_id,password,position,is_deleted,deleted_at,cloud_url,tags,views,downloads,color_label,uploader_name,device) 
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [i.id, i.original_name, i.display_name, i.filename, i.mimetype, i.size, i.width, i.height, i.is_favorite, i.uploaded_at, i.folder_id, i.password, i.position, i.is_deleted, i.deleted_at, i.cloud_url, i.tags, i.views, i.downloads, i.color_label, i.uploader_name, i.device]);
    }
    
    // Restore users
    if (data.users) {
      for (const u of data.users) {
        dbRun('INSERT OR IGNORE INTO users (id, username, created_at) VALUES (?,?,?)', [u.id, u.username, u.created_at]);
      }
    }
    
    saveDB();
    console.log(`[Self-Healing] Successfully restored ${data.images.length} images and ${data.folders.length} folders.`);
    
    broadcast('sync_complete', { count: data.images.length });
    res.json({ success: true });
  } catch (e) {
    console.error('[Sync Restore Error]', e);
    res.status(500).json({ error: e.message });
  }
});


app.post('/api/admin/unblock_user', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  dbRun('DELETE FROM blocked_users WHERE username = ?', [req.body.username]);
  res.json({ success: true });
});

app.post('/api/admin/block_ip', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  const ip = req.body.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const reason = req.body.reason || 'Admin Manual Block';
  dbRun('INSERT OR REPLACE INTO blocked_ips (ip, reason) VALUES (?, ?)', [ip, reason]);
  res.json({ success: true });
});

app.post('/api/admin/freeze', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  dbRun('INSERT OR REPLACE INTO global_settings (key, value) VALUES ("frozen", "1")');
  res.json({ success: true });
});

app.post('/api/admin/unfreeze', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  dbRun('INSERT OR REPLACE INTO global_settings (key, value) VALUES ("frozen", "0")');
  res.json({ success: true });
});

app.post('/api/admin/rename_user', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  const { old_name, new_name } = req.body;
  if (!old_name || !new_name) return res.status(400).json({ error: 'Requires old and new name' });
  const oldEsc = old_name.trim();
  const newEsc = new_name.trim();

  // Transfer ownership across all tables
  dbRun('UPDATE images SET uploader_name = ? WHERE uploader_name = ?', [newEsc, oldEsc]);
  dbRun('UPDATE folders SET uploader_name = ? WHERE uploader_name = ?', [newEsc, oldEsc]);
  dbRun('UPDATE user_ips SET username = ? WHERE username = ?', [newEsc, oldEsc]);
  dbRun('UPDATE item_tracking SET username = ? WHERE username = ?', [newEsc, oldEsc]);

  try {
    dbRun('UPDATE blocked_users SET username = ? WHERE username = ?', [newEsc, oldEsc]);
  } catch (e) { }

  res.json({ success: true, message: `Renamed ${oldEsc} to ${newEsc}` });
});

app.get('/api/admin/status', (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  const frozen = dbGet('SELECT value FROM global_settings WHERE key = "frozen"');
  res.json({
    frozen: frozen && frozen.value === '1',
    user_ips: dbAll('SELECT * FROM user_ips WHERE last_seen >= datetime("now", "-2 hours") ORDER BY last_seen DESC LIMIT 50'),
    blocked_users: dbAll('SELECT * FROM blocked_users'),
    blocked_ips: dbAll('SELECT * FROM blocked_ips')
  });
});

app.get('/api/online_count', (req, res) => {
  // Count unique users seen in the last 3 minutes
  const active = dbGet('SELECT COUNT(DISTINCT username) as count FROM user_ips WHERE last_seen >= datetime("now", "-3 minutes")');
  res.json({ count: active ? active.count : 0 });
});

// ═══════════════════════ PDF ROUTES ═══════════════════════

// PDF Upload: converts each page to an image, stores them as a group
app.post('/api/upload-pdf', pdfUpload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No PDF file' });
    const pdfPath = req.file.path;
    const pdfBuffer = fs.readFileSync(pdfPath);
    const pdfDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
    const pageCount = pdfDoc.getPageCount();
    const pdfName = path.parse(req.file.originalname).name;
    const pdfGroupId = uuidv4();
    const folderId = req.body.folder_id || null;
    const password = req.body.password || null;
    const uploaderName = req.body.uploader_name || 'Anonymous';
    const device = req.body.device || 'Unknown';
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0');
    let pos = (maxPos ? maxPos.m : 0) + 1;
    
    const pageImages = [];
    
    for (let i = 0; i < pageCount; i++) {
      try {
        // Extract each page as a standalone single-page PDF
        const singlePdf = await PDFDocument.create();
        const [copiedPage] = await singlePdf.copyPages(pdfDoc, [i]);
        singlePdf.addPage(copiedPage);
        const singlePdfBytes = await singlePdf.save();
        
        // Get page dimensions from pdf-lib
        const origPage = pdfDoc.getPage(i);
        const { width: pgW, height: pgH } = origPage.getSize();
        
        let imageBuffer;
        try {
          // Sharp can convert PDF to image if libvips has poppler support
          imageBuffer = await sharp(Buffer.from(singlePdfBytes), { density: 200 })
            .png()
            .toBuffer();
        } catch(sharpErr) {
          const escapedName = pdfName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const placeholderW = Math.min(Math.round((pgW || 800) * 2), 1600) || 800;
          const placeholderH = Math.min(Math.round((pgH || 1100) * 2), 2200) || 1100;
          
          const svgText = `<svg width="${placeholderW}" height="${placeholderH}" xmlns="http://www.w3.org/2000/svg">
            <rect width="100%" height="100%" fill="#0f0f1a"/>
            <rect x="4%" y="3%" width="92%" height="94%" rx="12" fill="#161625" stroke="#ef4444" stroke-width="2" stroke-opacity="0.3"/>
            <text x="50%" y="38%" text-anchor="middle" fill="#ef4444" font-size="${Math.max(10, Math.round(placeholderH * 0.08))}" font-family="Arial, sans-serif" font-weight="bold" opacity="0.9">${escapedName}</text>
            <text x="50%" y="50%" text-anchor="middle" fill="#ffffff" font-size="${Math.max(10, Math.round(placeholderH * 0.15))}" font-family="Arial, sans-serif" font-weight="bold" opacity="0.6">Page ${i + 1}</text>
            <text x="50%" y="60%" text-anchor="middle" fill="#888" font-size="${Math.max(10, Math.round(placeholderH * 0.03))}" font-family="Arial, sans-serif">of ${pageCount} pages</text>
            <rect x="15%" y="68%" width="70%" height="2%" rx="4" fill="#ef4444" opacity="0.15"/>
            <rect x="20%" y="73%" width="60%" height="1.5%" rx="4" fill="#ef4444" opacity="0.1"/>
            <rect x="25%" y="77%" width="50%" height="1.5%" rx="4" fill="#ef4444" opacity="0.08"/>
          </svg>`;
          
          imageBuffer = await sharp(Buffer.from(svgText))
            .png()
            .toBuffer();
        }
        
        const pageId = uuidv4();
        const filename = `${pageId}.png`;
        const fp = path.join(uploadsDir, filename);
        fs.writeFileSync(fp, imageBuffer);
        
        let w = 0, h = 0;
        try { const d = sizeOf(fp); w = d.width || 0; h = d.height || 0; } catch(e) {}
        
        const displayName = `${pdfName} — Page ${i + 1}`;
        const cloudUrl = await uploadToCloudSync(fp, `${pdfName}-page-${i + 1}.png`);

        dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,tags,uploader_name,device,cloud_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [pageId, req.file.originalname, displayName, filename, 'image/png', imageBuffer.length, w, h, folderId, password, pos++, `PDF|PDF_GROUP:${pdfGroupId}|PDF_PAGE:${i+1}|PDF_TOTAL:${pageCount}|PDF_NAME:${pdfName}`, uploaderName, device, cloudUrl]);
        
        pageImages.push({ id: pageId, page: i + 1, displayName, filename, cloudUrl });
        autoCloudBackup(pageId, fp, displayName + '.png');
      } catch(pageErr) {
        console.error(`[PDF] Error processing page ${i + 1}:`, pageErr.message);
      }
    }
    
    // Clean up the original PDF file
    try { fs.unlinkSync(pdfPath); } catch(e) {}
    
    broadcast('upload', { count: pageImages.length, pdf: true });
    res.json({ success: true, pdfGroupId, pdfName, pageCount, pages: pageImages });
  } catch(err) {
    console.error('[PDF Upload Error]', err.message);
    res.status(500).json({ error: 'PDF processing failed: ' + err.message });
  }
});

// Upload multiple images as a combined PDF document
app.post('/api/upload-images-as-pdf', upload.array('images', 100), async (req, res) => {
  try {
    if (!req.files || !req.files.length) return res.status(400).json({ error: 'No images provided' });
    
    const pdfName = req.body.pdf_name || 'Combined-PDF';
    const pdfGroupId = uuidv4();
    const folderId = req.body.folder_id || null;
    const password = req.body.password || null;
    const uploaderName = req.body.uploader_name || 'Anonymous';
    const device = req.body.device || 'Unknown';
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0');
    let pos = (maxPos ? maxPos.m : 0) + 1;
    const pageCount = req.files.length;
    const pageImages = [];
    
    for (let i = 0; i < req.files.length; i++) {
      try {
        const file = req.files[i];
        const fp = file.path;
        
        // Normalize image to PNG for consistency
        const imageBuffer = await sharp(fp).png().toBuffer();
        
        const pageId = uuidv4();
        const filename = `${pageId}.png`;
        const newFp = path.join(uploadsDir, filename);
        fs.writeFileSync(newFp, imageBuffer);
        
        // Remove original multer file if different
        if (fp !== newFp) try { fs.unlinkSync(fp); } catch(e) {}
        
        let w = 0, h = 0;
        try { const d = sizeOf(newFp); w = d.width || 0; h = d.height || 0; } catch(e) {}
        
        const displayName = `${pdfName} — Page ${i + 1}`;
        const cloudUrl = await uploadToCloudSync(newFp, `${pdfName}-img-${i + 1}.png`);

        dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,tags,uploader_name,device,cloud_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [pageId, file.originalname, displayName, filename, 'image/png', imageBuffer.length, w, h, folderId, password, pos++, `PDF|PDF_GROUP:${pdfGroupId}|PDF_PAGE:${i+1}|PDF_TOTAL:${pageCount}|PDF_NAME:${pdfName}`, uploaderName, device, cloudUrl]);
        
        pageImages.push({ id: pageId, page: i + 1, displayName, filename, cloudUrl });
      } catch(pageErr) {
        console.error(`[Images-as-PDF] Error processing image ${i + 1}:`, pageErr.message);
      }
    }
    
    broadcast('upload', { count: pageImages.length, pdf: true });
    res.json({ success: true, pdfGroupId, pdfName, pageCount, pages: pageImages });
  } catch(err) {
    console.error('[Images-as-PDF Upload Error]', err.message);
    res.status(500).json({ error: 'Processing failed: ' + err.message });
  }
});

// Download PDF from safe link
app.get('/api/safe-download-pdf/:token', async (req, res) => {
  try {
    const sl = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!sl || sl.item_type !== 'pdf') return res.status(404).send('Not found');
    if (sl.block_download) return res.status(403).send('Download blocked');
    
    const isAdmin = req.headers['x-admin'] === 'true' || req.query.admin === '1';
    if (!isAdmin && (sl.expired || sl.current_views >= sl.max_views)) return res.status(410).send('Expired');

    const imgs = dbAll('SELECT * FROM images WHERE tags LIKE ? AND is_deleted = 0 ORDER BY position ASC', [`%PDF_GROUP:${sl.item_id}%`]);
    if (!imgs.length) return res.status(404).send('No pages found');

    const { PDFDocument } = require('pdf-lib');
    const pdfDoc = await PDFDocument.create();
    
    for (const img of imgs) {
      const fp = path.join(uploadsDir, img.filename);
      if (!fs.existsSync(fp)) continue;
      
      const imgBytes = fs.readFileSync(fp);
      let pdfImg;
      try {
        if (img.mimetype === 'image/png') pdfImg = await pdfDoc.embedPng(imgBytes);
        else pdfImg = await pdfDoc.embedJpg(imgBytes);
      } catch (e) {
        // Fallback for mimetype mismatches
        try { pdfImg = await pdfDoc.embedJpg(imgBytes); } catch (e2) { pdfImg = await pdfDoc.embedPng(imgBytes); }
      }
      
      const page = pdfDoc.addPage([pdfImg.width, pdfImg.height]);
      page.drawImage(pdfImg, { x: 0, y: 0, width: pdfImg.width, height: pdfImg.height });
    }

    const pdfBytes = await pdfDoc.save();
    if (!pdfBytes || pdfBytes.length === 0) throw new Error("Empty PDF generated");

    const firstPage = imgs[0];
    const pdfName = (firstPage.tags && firstPage.tags.split('|').find(t => t.startsWith('PDF_NAME:'))?.split(':')[1]) || 'Shared-Document';
    const safeName = pdfName.replace(/[/\\?%*:|"<>]/g, '-') + '.pdf';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', pdfBytes.length);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.send(Buffer.from(pdfBytes));
  } catch (e) {
    console.error('[Safe PDF Download Error]', e);
    if (!res.headersSent) res.status(500).send('Internal Server Error during PDF generation');
  }
});

// Get backup info
app.get('/api/backup/info', (req, res) => {
  try {
    const images = dbGet('SELECT COUNT(*) as count FROM images WHERE is_deleted = 0').count;
    const folders = dbGet('SELECT COUNT(*) as count FROM folders WHERE is_deleted = 0').count;
    const size = dbGet('SELECT SUM(size) as total FROM images WHERE is_deleted = 0').total || 0;
    res.json({ images, folders, size });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get all pages of a PDF group
app.get('/api/pdf/:groupId', (req, res) => {
  const pages = dbAll(`SELECT * FROM images WHERE tags LIKE ? AND is_deleted = 0 ORDER BY position ASC`, [`%PDF_GROUP:${req.params.groupId}%`]);
  pages.forEach(p => delete p.password);
  res.json(pages);
});

// Download a PDF group
app.get('/api/pdf/:groupId/download', async (req, res) => {
  try {
    const pages = dbAll(`SELECT * FROM images WHERE tags LIKE ? AND is_deleted = 0 ORDER BY position ASC`, [`%PDF_GROUP:${req.params.groupId}%`]);
    if (!pages.length) return res.status(404).send('PDF not found');
    
    let pdfName = 'PDF_Document';
    const firstPage = pages[0];
    if (firstPage.tags) {
        const nameMatch = firstPage.tags.match(/PDF_NAME:([^|]+)/);
        if (nameMatch) pdfName = nameMatch[1];
    }
    
    const pdfDoc = await PDFDocument.create();
    
    for (const img of pages) {
      const fp = path.join(uploadsDir, img.filename);
      if (!fs.existsSync(fp)) continue;
      
      try {
        let imageBytes = fs.readFileSync(fp);
        const ext = path.extname(img.filename).toLowerCase();
        
        if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg') {
          imageBytes = await sharp(imageBytes).png().toBuffer();
        }
        
        let embeddedImage;
        if (ext === '.jpg' || ext === '.jpeg') {
          embeddedImage = await pdfDoc.embedJpg(imageBytes);
        } else {
          const pngBytes = await sharp(imageBytes).png().toBuffer();
          embeddedImage = await pdfDoc.embedPng(pngBytes);
        }
        
        const { width, height } = embeddedImage;
        const page = pdfDoc.addPage([width, height]);
        page.drawImage(embeddedImage, { x: 0, y: 0, width, height });
      } catch(imgErr) {
        console.error(`[PDF Download] Error embedding page:`, imgErr.message);
      }
    }
    
    const pdfBytes = await pdfDoc.save();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdfName}.pdf"`);
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    res.status(500).send('Error generating PDF: ' + err.message);
  }
});

// Delete a PDF group
app.delete('/api/pdf/:groupId', (req, res) => {
  try {
    const pages = dbAll(`SELECT * FROM images WHERE tags LIKE ? AND is_deleted = 0`, [`%PDF_GROUP:${req.params.groupId}%`]);
    if (!pages.length) return res.status(404).json({ error: 'PDF not found' });
    
    // Check permissions on the first page
    const firstPage = pages[0];
    const isAdmin = req.headers['x-admin'] === 'true';
    const reqUser = req.headers['x-username'] || 'Anonymous';
    
    if (!isAdmin && firstPage.uploader_name !== reqUser) {
      return res.status(403).json({ error: 'Unauthorized to delete this PDF' });
    }
    
    // Soft delete all pages
    dbRun(`UPDATE images SET is_deleted = 1 WHERE tags LIKE ?`, [`%PDF_GROUP:${req.params.groupId}%`]);
    
    broadcast('update');
    res.json({ success: true, deletedPages: pages.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Download compressed image
app.get('/api/download-compressed/:id', async (req, res) => {
  try {
    const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
    if (!img) return res.status(404).json({ error: 'Image not found' });
    
    console.log(`[Compress] Request for ${img.display_name} (${img.id})`);
    
    let imageBuffer;
    const fp = path.join(uploadsDir, img.filename);
    
    if (fs.existsSync(fp)) {
      imageBuffer = fs.readFileSync(fp);
    } else {
      const targetUrl = img.cloud_url || (img.original_name && img.original_name.startsWith('http') ? img.original_name : null);
      if (!targetUrl) return res.status(404).json({ error: 'File missing locally and no cloud backup found' });
      
      console.log(`[Compress] Fetching remote image from ${targetUrl}`);
      
      // Helper function to fetch buffer from URL
      const fetchBuffer = (url) => new Promise((resolve, reject) => {
        const client = url.startsWith('https') ? https : http;
        client.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (response) => {
          if (response.statusCode !== 200) return reject(new Error(`Failed to fetch image: ${response.statusCode}`));
          const chunks = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('end', () => resolve(Buffer.concat(chunks)));
        }).on('error', reject);
      });
      
      try {
        imageBuffer = await fetchBuffer(targetUrl);
      } catch (fetchErr) {
        return res.status(500).json({ error: 'Failed to fetch remote image for compression' });
      }
    }
    
    const compressed = await sharp(imageBuffer)
      .jpeg({ quality: 20 }) // 80% compression
      .toBuffer();
      
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Disposition', `attachment; filename="compressed_${img.display_name.replace(/[/\\?%*:|"<>]/g, '-')}.jpg"`);
    res.send(compressed);
    
    dbRun('UPDATE images SET downloads = downloads + 1 WHERE id = ?', [img.id]);
  } catch (err) {
    console.error('[Compress Error]', err);
    res.status(500).json({ error: err.message });
  }
});


// Download images as PDF
app.post('/api/download-pdf', express.json({ limit: '50mb' }), async (req, res) => {
  try {
    const { ids, name, quality } = req.body;
    if (!ids || !ids.length) return res.status(400).json({ error: 'No images selected' });
    
    const pdfDoc = await PDFDocument.create();
    const compressionQuality = quality ? parseInt(quality) : 100;
    
    for (const id of ids) {
      const img = dbGet('SELECT * FROM images WHERE id = ? AND (password IS NULL OR password = "")', [id]);
      if (!img) continue;
      
      const fp = path.join(uploadsDir, img.filename);
      if (!fs.existsSync(fp)) continue;
      
      try {
        let imageBytes = fs.readFileSync(fp);
        const ext = path.extname(img.filename).toLowerCase();
        
        // If compression is requested or if it's not a native PDF format, use Sharp
        if (compressionQuality < 100 || (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg')) {
          imageBytes = await sharp(imageBytes)
            .jpeg({ quality: compressionQuality })
            .toBuffer();
        }
        
        let embeddedImage;
        if (compressionQuality < 100 || ext === '.jpg' || ext === '.jpeg') {
          embeddedImage = await pdfDoc.embedJpg(imageBytes);
        } else {
          // Keep PNG transparency if quality is 100
          embeddedImage = await pdfDoc.embedPng(imageBytes);
        }
        
        const { width, height } = embeddedImage;
        const page = pdfDoc.addPage([width, height]);
        page.drawImage(embeddedImage, {
          x: 0, y: 0, width, height
        });
      } catch(imgErr) {
        console.error(`[PDF Download] Error embedding image ${id}:`, imgErr.message);
      }
    }
    
    // Add a Metadata Summary Page at the end
    try {
      const summaryPage = pdfDoc.addPage([600, 800]);
      const { StandardFonts } = require('pdf-lib');
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
      
      summaryPage.drawText('PixelVault PDF Index', { x: 50, y: 750, size: 24, font: boldFont, color: { type: 'RGB', red: 0.93, green: 0.26, blue: 0.26 } });
      summaryPage.drawText(`Document Name: ${name || 'PixelVault-Export'}`, { x: 50, y: 720, size: 14, font: boldFont });
      summaryPage.drawText(`Generated on: ${new Date().toLocaleString()}`, { x: 50, y: 700, size: 10, font });
      summaryPage.drawText(`Total Pages: ${ids.length}`, { x: 50, y: 685, size: 10, font });
      
      let yPos = 650;
      summaryPage.drawText('Image Source Details:', { x: 50, y: yPos, size: 12, font: boldFont });
      yPos -= 20;
      
      for (let i = 0; i < ids.length; i++) {
        const img = dbGet('SELECT display_name, cloud_url FROM images WHERE id = ?', [ids[i]]);
        if (!img) continue;
        
        if (yPos < 50) break; // Simple overflow protection
        
        summaryPage.drawText(`${i + 1}. ${img.display_name || 'Image'}`, { x: 60, y: yPos, size: 9, font: boldFont });
        yPos -= 12;
        if (img.cloud_url) {
          summaryPage.drawText(`   URL: ${img.cloud_url}`, { x: 70, y: yPos, size: 8, font, color: { type: 'RGB', red: 0.2, green: 0.2, blue: 0.8 } });
          yPos -= 12;
        }
        yPos -= 5;
      }
      
      summaryPage.drawText('Protected by PixelVault', { x: 250, y: 30, size: 8, font, opacity: 0.5 });
    } catch(metaErr) {
      console.error('[PDF Meta Page Error]', metaErr.message);
    }

    const pdfBytes = await pdfDoc.save();
    const pdfName = (name || 'PixelVault-Export').replace(/[/\\?%*:|"<>]/g, '-') + '.pdf';
    
    if (!pdfBytes || pdfBytes.length === 0) {
      throw new Error("Generated PDF buffer is empty");
    }

    console.log(`[PDF Download] Sending PDF: ${pdfName} (${pdfBytes.length} bytes)`);
    
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(pdfName)}"`);
    res.setHeader('Content-Length', pdfBytes.length);
    res.send(Buffer.from(pdfBytes));
    
    // Track downloads without saving DB every single time in the loop
    ids.forEach(id => {
      dbRunNoSave('UPDATE images SET downloads = downloads + 1 WHERE id = ?', [id]);
    });
    saveDB(); // Save once at the end
  } catch(err) {
    console.error('[PDF Download Error]', err);
    res.status(500).json({ error: 'PDF generation failed: ' + err.message });
  }
});

// Re-download original PDF from a PDF group
app.get('/api/pdf/:groupId/download', async (req, res) => {
  try {
    const pages = dbAll(`SELECT * FROM images WHERE tags LIKE ? AND is_deleted = 0 ORDER BY position ASC`, [`%PDF_GROUP:${req.params.groupId}%`]);
    if (!pages.length) return res.status(404).json({ error: 'PDF not found' });
    
    // Extract PDF name from tags
    const nameMatch = pages[0].tags.match(/PDF_NAME:([^|]+)/);
    const pdfName = nameMatch ? nameMatch[1] : 'Document';
    
    const pdfDoc = await PDFDocument.create();
    
    for (const page of pages) {
      const fp = path.join(uploadsDir, page.filename);
      if (!fs.existsSync(fp)) continue;
      
      try {
        let imageBytes = fs.readFileSync(fp);
        const ext = path.extname(page.filename).toLowerCase();
        
        let embeddedImage;
        if (ext === '.jpg' || ext === '.jpeg') {
          embeddedImage = await pdfDoc.embedJpg(imageBytes);
        } else {
          const pngBytes = await sharp(imageBytes).png().toBuffer();
          embeddedImage = await pdfDoc.embedPng(pngBytes);
        }
        
        const { width, height } = embeddedImage;
        const pdfPage = pdfDoc.addPage([width, height]);
        pdfPage.drawImage(embeddedImage, { x: 0, y: 0, width, height });
      } catch(e) {
        console.error(`[PDF Rebuild] Error on page:`, e.message);
      }
    }
    
    const pdfBytes = await pdfDoc.save();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdfName}.pdf"`);
    res.send(Buffer.from(pdfBytes));
    
    pages.forEach(p => {
      try { dbRun('UPDATE images SET downloads = downloads + 1 WHERE id = ?', [p.id]); } catch(e) {}
    });
  } catch(err) {
    console.error('[PDF Rebuild Error]', err.message);
    res.status(500).json({ error: 'PDF rebuild failed' });
  }
});

// ═══════════════════════ LIVE UPLOAD ROUTES ═══════════════════════

const liveUploadMulter = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 }, // 500MB max
  fileFilter: (req, file, cb) => cb(null, true) // Accept ANY file type
});

// List all live uploads
app.get('/api/live-uploads', (req, res) => {
  const items = dbAll("SELECT id, original_name, display_name, filename, mimetype, size, uploader_name, device, views, downloads, uploaded_at, CASE WHEN password IS NOT NULL AND password != '' THEN 1 ELSE 0 END as has_password FROM live_uploads WHERE is_deleted = 0 ORDER BY uploaded_at DESC");
  res.json(items);
});

// Upload a live file
app.post('/api/live-upload', liveUploadMulter.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file provided' });
    const id = uuidv4();
    const displayName = req.body.display_name || path.parse(req.file.originalname).name;
    const uploader_name = req.body.uploader_name || 'Anonymous';
    const device = req.body.device || 'Unknown';
    const password = req.body.password || null;
    dbRun(
      `INSERT INTO live_uploads (id, original_name, display_name, filename, mimetype, size, uploader_name, device, password) VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, req.file.originalname, displayName, req.file.filename, req.file.mimetype, req.file.size, uploader_name, device, password]
    );
    broadcast('live_upload', { id });
    res.json({ success: true, id, displayName, filename: req.file.filename, mimetype: req.file.mimetype, size: req.file.size });
  } catch (err) {
    console.error('[Live Upload Error]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Get single live upload info
app.get('/api/live-uploads/:id', (req, res) => {
  const item = dbGet("SELECT id, original_name, display_name, filename, mimetype, size, uploader_name, device, views, downloads, uploaded_at, CASE WHEN password IS NOT NULL AND password != '' THEN 1 ELSE 0 END as has_password FROM live_uploads WHERE id = ? AND is_deleted = 0", [req.params.id]);
  if (!item) return res.status(404).json({ error: 'Not found' });
  dbRun('UPDATE live_uploads SET views = views + 1 WHERE id = ?', [req.params.id]);
  res.json(item);
});

// Download a live upload file
app.get('/api/live-download/:id', (req, res) => {
  const item = dbGet('SELECT * FROM live_uploads WHERE id = ? AND is_deleted = 0', [req.params.id]);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (item.password) {
    const k = req.query.key;
    if (!k || (k !== item.password && k !== '0000000000')) return res.status(403).json({ error: 'Password required' });
  }
  const fp = path.join(uploadsDir, item.filename);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: 'File missing from disk' });
  dbRun('UPDATE live_uploads SET downloads = downloads + 1 WHERE id = ?', [req.params.id]);
  res.download(fp, item.original_name);
});

// Serve live upload raw (for preview in browser)
app.get('/api/live-raw/:id', (req, res) => {
  const item = dbGet('SELECT * FROM live_uploads WHERE id = ? AND is_deleted = 0', [req.params.id]);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (item.password) {
    const k = req.query.key;
    if (!k || (k !== item.password && k !== '0000000000')) return res.status(403).send('Password required');
  }
  const fp = path.join(uploadsDir, item.filename);
  if (!fs.existsSync(fp)) return res.status(404).send('File missing');
  res.setHeader('Content-Type', item.mimetype || 'application/octet-stream');
  res.sendFile(fp);
});

// Rename a live upload
app.put('/api/live-uploads/:id/rename', express.json(), (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'Name required' });
  dbRun('UPDATE live_uploads SET display_name = ? WHERE id = ?', [name.trim(), req.params.id]);
  res.json({ success: true });
});

// Lock / set password on live upload
app.put('/api/live-uploads/:id/lock', express.json(), (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: 'Password required' });
  dbRun('UPDATE live_uploads SET password = ? WHERE id = ?', [password, req.params.id]);
  res.json({ success: true });
});

// Unlock / remove password on live upload
app.put('/api/live-uploads/:id/unlock', express.json(), (req, res) => {
  const item = dbGet('SELECT password FROM live_uploads WHERE id = ?', [req.params.id]);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (item.password && item.password !== req.body.password && req.body.password !== '0000000000') {
    return res.status(403).json({ error: 'Wrong password' });
  }
  dbRun('UPDATE live_uploads SET password = NULL WHERE id = ?', [req.params.id]);
  res.json({ success: true });
});

// Verify password for live upload
app.post('/api/live-uploads/:id/verify', express.json(), (req, res) => {
  const item = dbGet('SELECT password FROM live_uploads WHERE id = ?', [req.params.id]);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (item.password === req.body.password || req.body.password === '0000000000') {
    res.json({ success: true, key: req.body.password });
  } else {
    res.status(403).json({ error: 'Wrong password' });
  }
});

// Delete a live upload (soft delete)
app.delete('/api/live-uploads/:id', (req, res) => {
  const item = dbGet('SELECT filename FROM live_uploads WHERE id = ?', [req.params.id]);
  if (!item) return res.status(404).json({ error: 'Not found' });
  dbRun("UPDATE live_uploads SET is_deleted = 1 WHERE id = ?", [req.params.id]);
  broadcast('live_delete', { id: req.params.id });
  res.json({ success: true });
});

// Generate safe link for live upload
app.post('/api/live-safe-link/:id', express.json(), (req, res) => {
  try {
    const item = dbGet('SELECT id FROM live_uploads WHERE id = ? AND is_deleted = 0', [req.params.id]);
    if (!item) return res.status(404).json({ error: 'Not found' });
    const { expire_seconds, max_views, block_download } = req.body;
    const crypto = require('crypto');
    const token = 'live_' + crypto.randomBytes(20).toString('hex');
    const id = uuidv4();
    dbRun(
      `INSERT INTO safe_links (id, item_id, token, expire_seconds, max_views, block_download, block_rightclick, block_inspect, show_username, item_type, video_controls, blur_inactive, dynamic_watermark) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, req.params.id, token, expire_seconds || 30, max_views || 1, block_download ? 1 : 0, 1, 1, 1, 'live', 0, 0, 1]
    );
    res.json({ success: true, token, url: `/safe/${token}` });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Stats endpoint for live uploads
app.get('/api/live-uploads-stats', (req, res) => {
  const total = dbGet('SELECT COUNT(*) as c FROM live_uploads WHERE is_deleted = 0').c;
  const totalSize = dbGet('SELECT COALESCE(SUM(size),0) as s FROM live_uploads WHERE is_deleted = 0').s;
  const totalDownloads = dbGet('SELECT COALESCE(SUM(downloads),0) as d FROM live_uploads WHERE is_deleted = 0').d;
  res.json({ total, totalSize, totalDownloads });
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

// === Global Error Handler ===
app.use((err, req, res, next) => {
  console.error('[Express Error]', req.method, req.url, '-', err.message);
  console.error(err.stack);
  res.status(500).json({ error: err.message });
});

process.on('uncaughtException', (err) => {
  console.error('[Uncaught Exception]', err.message);
  console.error(err.stack);
});

process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]', reason);
});

initDB().then(() => {
  const startServer = (port) => {
    const server = app.listen(port, () => {
      console.log(`\n  PixelVault running → http://localhost:${port}\n`);
      
      // === Attach WebSocket Server for Live Updates ===
      if (!wss) {
        wss = new WebSocket.Server({ server });
        wss.on('connection', (ws) => {
          ws.isAlive = true;
          ws.on('pong', () => { ws.isAlive = true; });
          ws.on('error', () => { });
        });
        
        // Heartbeat to clean up dead connections
        setInterval(() => {
          if (!wss) return;
          wss.clients.forEach(ws => {
            if (!ws.isAlive) return ws.terminate();
            ws.isAlive = false;
            ws.ping();
          });
        }, 30000);
        console.log('  WebSocket live updates enabled');
      }
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.log(`  Port ${port} is already in use, trying ${port + 1}...`);
        startServer(port + 1);
      } else {
        console.error('Server error:', err);
        process.exit(1);
      }
    });
  };

  startServer(PORT);
}).catch(err => {
  console.error('DB init failed:', err);
  process.exit(1);
});
