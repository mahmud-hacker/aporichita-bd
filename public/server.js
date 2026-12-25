// Aporichita BD - no npm packages needed. Run: node server.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // set 1 only behind your host's proxy
const IP_HEADER = (process.env.CLIENT_IP_HEADER || '').toLowerCase(); // Render: cf-connecting-ip
const ADMIN_KEY = process.env.ADMIN_KEY || '', CONTACT = process.env.CONTACT_EMAIL || 'CONTACT_EMAIL সেট করা হয়নি';
const PAGES = { '/': 'index', '/terms': 'terms', '/privacy': 'privacy', '/admin': 'admin' };
const DIVS = ['Rangpur', 'Rajshahi', 'Mymensingh', 'Sylhet', 'Dhaka', 'Khulna', 'Barishal', 'Chattogram'];
let queue = []; // reports waiting for a moderator (memory only, deleted after 24h)
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#064e36"/><path fill="#eef8f2" d="M96 120h320v220H230l-86 70v-70H96z"/><circle cx="256" cy="230" r="66" fill="#f4485a"/></svg>';
const MANIFEST = JSON.stringify({ name: 'Aporichita BD', short_name: 'Aporichita', start_url: '/', display: 'standalone', background_color: '#06130e', theme_color: '#06130e', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }] });
const users = new Map(), reports = new Map(), bans = new Map();

const ipOf = r => (IP_HEADER && r.headers[IP_HEADER]) ||
  (TRUST_PROXY && (r.headers['x-forwarded-for'] || '').split(',').pop().trim()) || r.socket.remoteAddress;
// country only (2 letters), from Cloudflare's header; trusted only behind Cloudflare/Render
const countryOf = r => {
  const c = IP_HEADER === 'cf-connecting-ip' ? String(r.headers['cf-ipcountry'] || '').toUpperCase() : '';
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' ? c : '';
};
function ban(ip, hours) {
  bans.set(ip, Date.now() + hours * 3600000); reports.delete(ip);
  for (const u of users.values()) if (u.ip === ip) { leave(u); users.delete(u.id); u.res.end(); }
}
const send = (u, type, data = {}) => !u.res.writableEnded && !u.res.destroyed && u.res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`);
const clean = t => String(t || '').replace(/((\+|00)?(88|৮৮)?[\s.()-]*[0০][\s.()-]*[1১]([\s.()-]*[0-9০-৯]){9})/g, '[number hidden]')
  .replace(/(https?:\/\/|www\.)\S+/gi, '[link hidden]').replace(/\b[a-z0-9-]+\.(com|net|org|me|ly|gg|io|xyz|link|bd)\b(\/\S*)?/gi, '[link hidden]')
  .trim().slice(0, 500).replace(/[\uD800-\uDBFF]$/, ''); // never cut an emoji in half

function leave(u, notify = true) {
  u.waiting = 0;
  const p = users.get(u.partner);
  u.partner = null;
  if (p) { p.partner = null; if (notify) send(p, 'left'); }
}
const canPair = (a, b) => a !== b && b.waiting && a.scope === b.scope && !a.blocked.has(b.ip) && !b.blocked.has(a.ip);
function match() {
  const now = Date.now();
  for (const a of users.values()) {
    if (!a.waiting) continue;
    const pool = [...users.values()].filter(b => canPair(a, b)).sort((x, y) => x.waiting - y.waiting);
    let b = pool.find(x => x.interests.some(i => a.interests.includes(i)));
    // shared interest first; after 6 seconds anyone will do
    if (!b) b = pool.find(x => (!a.interests.length || now - a.waiting > 6000) && (!x.interests.length || now - x.waiting > 6000));
    if (!b) continue;
    const log = []; a.last = { ip: b.ip, id: b.id, log }; b.last = { ip: a.ip, id: a.id, log };
    a.waiting = b.waiting = 0; a.partner = b.id; b.partner = a.id;
    const common = a.interests.filter(i => b.interests.includes(i));
    send(a, 'matched', { common, country: b.country, gender: b.gender }); send(b, 'matched', { common, country: a.country, gender: a.gender });
  }
}
function act(u, m) {
  const now = Date.now();
  if (m.type !== 'stop' && m.type !== 'report') { // leaving and reporting must never be dropped
    u.hits = u.hits.filter(t => now - t < 10000);
    if (u.hits.length >= 30) { send(u, 'notice', { text: 'একটু ধীরে লিখুন।' }); return false; }
    u.hits.push(now);
  }
  const p = users.get(u.partner);
  if (m.type === 'find') {
    leave(u);
    u.interests = (Array.isArray(m.interests) ? m.interests : []).slice(0, 5).map(i => String(i).toLowerCase().replace(/^[\s#]+/, '').trim().slice(0, 20)).filter(Boolean);
    u.scope = m.scope === 'world' ? 'world' : 'bd';
    u.division = u.scope === 'bd' && DIVS.includes(m.division) ? m.division : ''; // self-chosen, optional
    u.gender = ['male', 'female'].includes(m.gender) ? m.gender : '';
    u.waiting = now; send(u, 'waiting'); match();
  } else if (m.type === 'stop') leave(u);
  else if (m.type === 'msg' && p) { const text = clean(m.text); if (text) { u.last?.log.push({ by: u.id, text }); if (u.last?.log.length > 20) u.last.log.shift(); send(p, 'msg', { text }); send(u, 'mine', { text }); } }
  else if (m.type === 'block' && u.last) { u.blocked.add(u.last.ip); if (p && p.ip === u.last.ip) leave(u); }
  else if (m.type === 'question' && p) { const n = Math.abs(Math.trunc(m.n) || 0) % 5; send(u, 'question', { n }); send(p, 'question', { n }); }
  else if (m.type === 'typing' && p) send(p, 'typing');
  else if (m.type === 'report' && u.last) { // works even after the other person has left
    const { ip, id, log } = u.last; u.last = null;
    u.blocked.add(ip);
    const set = reports.get(ip) || new Map(); set.set(u.ip, now); reports.set(ip, set); // reporter ip -> time
    queue.push({ id: crypto.randomUUID(), at: Date.now(), ip, minor: m.reason === 'minor', count: set.size,
      log: log.map(l => ({ who: l.by === id ? 'reported' : 'reporter', text: l.text })) });
    queue = queue.slice(-200);
    if (p && p.ip === ip) leave(u);
    send(u, 'notice', { text: 'রিপোর্ট নেওয়া হয়েছে।' });
    if (set.size >= 3) ban(ip, 24);
  }
}
function admin(req, res) {
  const hash = s => crypto.createHash('sha256').update(String(s)).digest();
  if (!ADMIN_KEY || !crypto.timingSafeEqual(hash(req.headers['x-admin-key']), hash(ADMIN_KEY))) { res.writeHead(401); return res.end(); }
  if (req.method === 'POST') {
    const q = new URL(req.url, 'http://x').searchParams, r = queue.find(x => x.id === q.get('id'));
    if (r) { if (q.get('ban') === '1') ban(r.ip, 168); queue = queue.filter(x => x !== r); }
  }
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify([...queue].sort((a, b) => b.minor - a.minor || b.at - a.at)));
}

http.createServer((req, res) => {
  const url = { pathname: req.url.split('?')[0] }, ip = ipOf(req); // new URL() crashed on "//"
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'no-referrer');
  if (url.pathname === '/icon.svg') { res.setHeader('Content-Type', 'image/svg+xml'); return res.end(ICON); }
  if (url.pathname === '/manifest.json') { res.setHeader('Content-Type', 'application/manifest+json'); return res.end(MANIFEST); }
  if (url.pathname === '/health') return res.end('ok');
  if (url.pathname === '/online') return res.end(String(users.size));
  if (url.pathname === '/divisions') { // totals only; small groups stay hidden
    const n = {};
    for (const u of users.values()) if (u.division) n[u.division] = (n[u.division] || 0) + 1;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(Object.fromEntries(Object.entries(n).filter(([, c]) => c >= 5))));
  }
  if (url.pathname === '/admin/api') return admin(req, res);
  if (req.method === 'GET' && Object.hasOwn(PAGES, url.pathname)) {
    // a missing page must not crash the whole server
    return fs.readFile(path.join(__dirname, 'public', PAGES[url.pathname] + '.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html.replaceAll('{{CONTACT}}', CONTACT.replace(/[<>&]/g, '')));
    });
  }
  if ((bans.get(ip) || 0) > Date.now()) { res.writeHead(403); return res.end('Temporarily blocked'); }
  if (req.method === 'GET' && url.pathname === '/events') {
    if ([...users.values()].filter(u => u.ip === ip).length >= 20) { res.writeHead(429); return res.end(); }
    const u = { id: crypto.randomUUID(), ip, country: countryOf(req), res, interests: [], partner: null, waiting: 0, blocked: new Set(), hits: [] };
    users.set(u.id, u);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    send(u, 'hello', { id: u.id, online: users.size });
    return res.on('close', () => { leave(u); users.delete(u.id); });
  }
  if (req.method === 'POST' && url.pathname === '/api') {
    let body = '';
    req.setEncoding('utf8'); // Bangla letters can be split between network chunks
    req.on('data', d => { body += d; if (body.length > 4000) req.destroy(); });
    return req.on('end', () => {
      try { const m = JSON.parse(body), u = users.get(m.id); res.writeHead(!u ? 410 : act(u, m) === false ? 429 : 204); }
      catch { res.writeHead(400); }
      res.end();
    });
  }
  res.writeHead(404); res.end('Not found');
}).listen(PORT, () => console.log('Aporichita BD: http://localhost:' + PORT));

setInterval(() => {
  const now = Date.now();
  queue = queue.filter(r => now - r.at < 86400000);
  for (const [ip, until] of bans) if (until < now) bans.delete(ip);
  for (const [ip, set] of reports) { // reports count for 24h only
    for (const [who, at] of set) if (now - at > 86400000) set.delete(who);
    if (!set.size) reports.delete(ip);
  }
  match(); for (const u of users.values()) send(u, 'online', { online: users.size });
}, 3000);
