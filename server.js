// Operation Save Christmas: phone game relay.
// One game at a time. The laptop (host) proves itself with HOST_KEY; phones join with the 4-letter code shown on the TV.
// Holds only team picks, first names, silly elf names, taps and votes, in memory. Round 2 photos go to the laptop
// and are also saved into the private keepsake album (marked as phone photos, so test shots clear in one tap).
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 8787;
const HOST_KEY = process.env.HOST_KEY || 'dev-key';
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE = [...crypto.createHash('sha256').update('osc:' + HOST_KEY).digest()].slice(0, 4).map(b => ALPHA[b % ALPHA.length]).join('');
const PHONE = fs.readFileSync(path.join(__dirname, 'public', 'phone.html'));
// Voice booth: family members record their lines at /rec/<token>/<group>. The lines themselves (family names and all)
// are not in this repo: they arrive in the REC_LINES environment variable (gzip + base64 JSON), so the code stays public-safe.
const REC_PAGE = fs.readFileSync(path.join(__dirname, 'public', 'rec.html'), 'utf8');
const REC_TOKEN = crypto.createHash('sha256').update('rec:' + HOST_KEY).digest('hex').slice(0, 10);
let REC = {};
try { if (process.env.REC_LINES) REC = JSON.parse(require('zlib').gunzipSync(Buffer.from(process.env.REC_LINES, 'base64')).toString('utf8')).groups || {}; } catch (e) { console.error('REC_LINES unreadable'); }
const VS = require('./voicestore');
const ADMIN_TOKEN = crypto.createHash('sha256').update('admin:' + HOST_KEY).digest('hex').slice(0, 16);
const DROP = require('./dropstore');
const DROP_TOKEN = crypto.createHash('sha256').update('drop:' + HOST_KEY).digest('hex').slice(0, 10);
const SHOW = require('./showstore')(VS, REC, DROP);
const KEEP = require('./keepstore');
const KEEP_TOKEN = crypto.createHash('sha256').update('keep:' + HOST_KEY).digest('hex').slice(0, 8);
const PHOTOS = require('./photostore')({ SHOW, dataDir: path.dirname(VS.STORE.dir) });
const BOARD = require('./board')({ SHOW, VS, REC, DROP });
const BACKUP = require('./backupstore')({ SHOW, VS, REC, DROP, KEEP, PHOTOS, dataDir: path.dirname(VS.STORE.dir) });
const FXJS = fs.readFileSync(path.join(__dirname, 'public', 'fx.js'));
const LOOKMP3 = fs.readFileSync(path.join(__dirname, 'public', 'look.mp3')); // Gary: "Psst! Elf agent! Look at your phone!"
// Phone remote for the show runner: /admin/<token>/remote/. It talks to the show laptop through this server.
const REMOTE_PAGE = fs.readFileSync(path.join(__dirname, 'public', 'remote.html'), 'utf8');
const CERTS_PAGE = fs.readFileSync(path.join(__dirname, 'public', 'certs.html'), 'utf8');
const CALLCHECK_PAGE = fs.readFileSync(path.join(__dirname, 'public', 'callcheck.html'), 'utf8');
const RC_TOKEN = crypto.createHash('sha256').update('remote:' + HOST_KEY).digest('hex').slice(0, 16);
const RC_CMDS = new Set(['next', 'back', 'replay', 'hush', 'voice', 'auto', 'goto', 'hint', 'cover']);
const recPage = g => REC_PAGE.replace('/*__REC__*/', () => 'const REC = ' + JSON.stringify({ ...g, fx: SHOW.fx() }).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16)) + ';');

const game = { host: null, players: new Map(), mode: { mode: 'wait' }, scans: new Map(), teams: [], remotes: new Set(), rcstate: null };
const toRemotes = o => { for (const r of game.remotes) send(r, o); };
const send = (ws, o) => { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); } catch (e) {} };
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
const KINDS = new Set(['kid', 'you', 'grandma', 'grandpa', 'dave', 'baby']);
function cleanTeams(list){ return (Array.isArray(list) ? list : []).slice(0, 8).map(t => ({ id: String(t && t.id || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 12), n: clean(t && t.n, 24), c: /^#[0-9a-f]{6}$/i.test(t && t.c) ? t.c : '#3a6fd8', k: KINDS.has(t && t.k) ? t.k : 'kid', sub: clean(t && t.sub, 24) })).filter(t => t.id && t.n); }
// the cast list the show sends when it connects (names live in the show, never in this code): {room:[...], kiwi:[...]}
function cleanNames(o){ const L = a => (Array.isArray(a) ? a : []).map(x => clean(x, 20)).filter(Boolean).slice(0, 40); return o && typeof o === 'object' ? { room: L(o.room), kiwi: L(o.kiwi) } : null; }
const takenList = () => [...game.players.values()].filter(p => p.name).map(p => ({ pid: p.pid, n: p.name, kiwi: p.team === 'kiwi' }));
const teamsMsg = () => ({ t: 'teams', teams: game.teams, host: !!game.host, names: game.names || null, taken: takenList() });
function roster(){ return [...game.players.values()].map(p => ({ pid: p.pid, name: p.name, team: p.team, elf: p.elf, online: !!(p.ws && p.ws.readyState === 1) })); }
function toHost(o){ send(game.host, o); }
// the picture provided ahead of time for this person: media "face_<first name>", or one whose meta lists the name in "aliases".
// Meta "lockFace" keeps that picture on the TV (their selfies still go to the album and the bloopers). No names live in this code.
function faceMeta(name){ const w = String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ').trim().split(/\s+/).filter(Boolean); if (!w.length) return null;
  let media; try { media = SHOW.backup().view.media || {}; } catch (e) { return null; }
  const ok = m => m && m.file && m.status !== 'rejected';
  const joined = w.join(''); if (ok(media['face_' + joined])) return media['face_' + joined];
  for (const k of w) { if (ok(media['face_' + k])) return media['face_' + k];
    for (const [id, m] of Object.entries(media)) if (id.startsWith('face_') && ok(m) && Array.isArray(m.aliases) && m.aliases.includes(k)) return m; }
  return null; }
function faceFor(name){ const m = faceMeta(name); if (!m) return null;
  try { const abs = SHOW.backup().abs(m.file); if (!abs) return null; const buf = fs.readFileSync(abs); if (buf.length > 900000) return null;
    return 'data:' + (/\.png$/i.test(m.file) ? 'image/png' : 'image/jpeg') + ';base64,' + buf.toString('base64'); } catch (e) { return null; } }
const faceLocked = name => { const m = faceMeta(name); return !!(m && m.lockFace); };
function sendMyFace(ws, p){ const d = faceFor(p.name); if (d) { const m = faceMeta(p.name) || {}; send(ws, { t: 'myface', data: d, locked: faceLocked(p.name), ownHat: !!m.ownHat }); } }
function pushRoster(){ toHost({ t: 'players', list: roster() }); const tk = { t: 'taken', taken: takenList() }; for (const c of wss.clients) if (c.codeOk && c.role !== 'host') send(c, tk); }
function broadcast(o){ for (const p of game.players.values()) send(p.ws, o); }

function keepErr(res, e){ console.error('keep', e.message); if (!res.headersSent) { res.writeHead(e.message === 'too big' ? 413 : 400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); } else res.destroy(); }
const keepSub = parts => { try { return parts.map(decodeURIComponent); } catch (e) { return ['?']; } };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/look.mp3') { res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' }); return res.end(LOOKMP3); }
  if (u.pathname === '/fx.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(FXJS); }
  if (u.pathname === '/call-check') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' }); return res.end(CALLCHECK_PAGE); }
  if (u.pathname === '/health') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('ok'); }
  const rr = u.pathname.match(/^\/rec\/([0-9a-f]{10})\/([a-z]{1,12})\/(?:sync|take\/[A-Z]\d{1,2})$/);
  if (rr && rr[1] === REC_TOKEN && Object.prototype.hasOwnProperty.call(REC, rr[2])) { try { return VS.handleReader(req, res, u, rr[2], REC[rr[2]].lines); } catch (e) { console.error(e); res.writeHead(500); return res.end('error'); } }
  const dp = u.pathname.match(/^\/drop\/([0-9a-f]{10})(\/.*)?$/);
  if (dp && dp[1] === DROP_TOKEN) { if (!dp[2]) { res.writeHead(301, { location: `/drop/${DROP_TOKEN}/` }); return res.end(); }
    return DROP.handlePublic(req, res, keepSub(dp[2].split('/').slice(1))).catch(e => keepErr(res, e)); }
  const kp = u.pathname.match(/^\/keep\/([0-9a-f]{8})(\/.*)?$/);
  if (kp && kp[1] === KEEP_TOKEN) { if (!kp[2]) { res.writeHead(301, { location: `/keep/${KEEP_TOKEN}/` }); return res.end(); }
    if (kp[2] === '/show.zip' && (req.method === 'GET' || req.method === 'HEAD')) { if (req.method === 'GET' && !req.headers.range) KEEP.track(req, res, 'show.zip'); return BACKUP.family(req, res); }
    return KEEP.handle(req, res, keepSub(kp[2].split('/').slice(1)), false).catch(e => keepErr(res, e)); }
  const ar = u.pathname.match(/^\/admin\/([0-9a-f]{16})(?:\/|$)/);
  if (ar && ar[1] === ADMIN_TOKEN) { const sub = u.pathname.split('/').slice(3); if (sub[0] === 'photos') { if (sub.length === 1) { res.writeHead(301, { location: `/admin/${ADMIN_TOKEN}/photos/` }); return res.end(); } return PHOTOS.handle(req, res, keepSub(sub.slice(1)), `/admin/${ADMIN_TOKEN}/`).catch(e => keepErr(res, e)); } if (sub[0] === 'backup.zip' && (req.method === 'GET' || req.method === 'HEAD')) return BACKUP.handle(req, res, u); if (sub[0] === 'drop') return DROP.handleAdmin(req, res, keepSub(sub.slice(1))).catch(e => keepErr(res, e)); if (sub[0] === 'remote') { if (sub.length === 1) { res.writeHead(301, { location: `/admin/${ADMIN_TOKEN}/remote/` }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff' }); return res.end(REMOTE_PAGE.replace('/*__RC__*/', () => 'const RC_TOKEN = ' + JSON.stringify(RC_TOKEN) + ';')); }
  if (sub[0] === 'certs') { if (sub.length === 1) { res.writeHead(301, { location: `/admin/${ADMIN_TOKEN}/certs/` }); return res.end(); }
    const C = { ...SHOW.agents(), date: 'December 28, 2026' };
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff' });
    return res.end(CERTS_PAGE.replace('/*__CERT__*/', () => 'const CERT = ' + JSON.stringify(C).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16)) + ';')); }
  if (sub[0] === 'keep') { if (sub.length === 1) { res.writeHead(301, { location: `/admin/${ADMIN_TOKEN}/keep/` }); return res.end(); } if (sub[1] === 'show.zip' && (req.method === 'GET' || req.method === 'HEAD')) return BACKUP.family(req, res); return KEEP.handle(req, res, keepSub(sub.slice(1)), true).catch(e => keepErr(res, e)); } if (['show', 'show-html', 'f', 'api'].includes(sub[0])) return SHOW(req, res, sub, `/admin/${ADMIN_TOKEN}/`).catch(e => { console.error(e.message); if (!res.headersSent) { res.writeHead(e.message === 'too big' ? 413 : 500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); } }); }
  if (ar && ar[1] === ADMIN_TOKEN && req.method === 'GET') { const base = 'https://' + String(req.headers.host || '').replace(/[^a-z0-9.:-]/gi, ''); const links = {}; for (const g of Object.keys(REC)) links[g] = `${base}/rec/${REC_TOKEN}/${g}`; links.__keep = `${base}/keep/${KEEP_TOKEN}/`; links.__keepN = KEEP.count(); links.__backup = BACKUP.summary(); links.__boardFn = BOARD.render; links.__photos = PHOTOS.summary(); links.__disk = KEEP.disk(); links.__drop = `${base}/drop/${DROP_TOKEN}/`; links.__dropSum = DROP.summary(); links.__voices = SHOW.view().voices || {}; try { return VS.handleAdmin(req, res, u, REC, links); } catch (e) { console.error(e); res.writeHead(500); return res.end('error'); } }
  const rm = u.pathname.match(/^\/rec\/([0-9a-f]{10})\/([a-z]{1,12})$/);
  if (rm && rm[1] === REC_TOKEN && Object.prototype.hasOwnProperty.call(REC, rm[2])) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' });
    return res.end(recPage(REC[rm[2]]));
  }
  if (u.pathname === '/' || /^\/t\/(?:[1-6]|gift)$/.test(u.pathname)) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    return res.end(PHONE);
  }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found');
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4 * 1024 * 1024 });
wss.on('connection', ws => {
  ws.alive = true; ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    // ---------- the laptop ----------
    if (m.t === 'host') {
      if (m.key !== HOST_KEY) return send(ws, { t: 'denied' });
      if (game.host && game.host !== ws) { send(game.host, { t: 'replaced' }); try { game.host.close(); } catch (e) {} }
      game.host = ws; ws.role = 'host'; if (m.teams) game.teams = cleanTeams(m.teams); if (m.names) game.names = cleanNames(m.names); send(ws, { t: 'hosted', code: CODE }); pushRoster(); for (const q of game.players.values()) if (q.selfie) send(ws, { t: 'selfie', pid: q.pid, team: q.team, name: q.name, elf: q.elf, data: q.selfie, quiet: true, locked: faceLocked(q.name) && !!faceFor(q.name) }); toRemotes({ t: 'rchost', on: true }); if (game.remotes.size) send(ws, { t: 'rchello' }); broadcast({ t: 'hoston', on: true }); for (const c of wss.clients) if (c.codeOk && c.role !== 'host') send(c, teamsMsg()); return;
    }
    if (ws.role === 'host') {
      if (m.t === 'mode') { game.mode = m.mode && typeof m.mode === 'object' ? m.mode : { mode: 'watch' }; broadcast({ t: 'mode', mode: game.mode }); }
      else if (m.t === 'scanres') { const s = game.scans.get(m.sid); if (s) { send(s, { t: 'scanres', ok: !!m.ok, msg: clean(m.msg, 160), n: m.n }); game.scans.delete(m.sid); } }
      else if (m.t === 'rcstate') { const j = JSON.stringify(m.s || null); if (j.length < 30000) { game.rcstate = m.s; toRemotes({ t: 'rcstate', s: m.s }); } }
      else if (m.t === 'reset') { for (const p of game.players.values()) send(p.ws, { t: 'reset' }); game.players.clear(); pushRoster(); }
      return;
    }
    // ---------- the show runner's phone remote ----------
    if (m.t === 'remote') {
      if (m.tok !== RC_TOKEN) return send(ws, { t: 'denied' });
      ws.role = 'remote'; game.remotes.add(ws); send(ws, { t: 'rcready', host: !!game.host });
      if (game.host && game.rcstate) send(ws, { t: 'rcstate', s: game.rcstate }); toHost({ t: 'rchello' }); return;
    }
    if (ws.role === 'remote') {
      if (m.t === 'rc' && RC_CMDS.has(m.cmd)) { if (!game.host) return send(ws, { t: 'rchost', on: false }); toHost({ t: 'rc', cmd: m.cmd, i: Math.max(0, Math.min(999, m.i | 0)) }); }
      return;
    }
    // ---------- phones ----------
    if (m.t === 'hello') { // a phone checks the code before it is shown the teams
      if (String(m.code || '').toUpperCase() !== CODE) return send(ws, { t: 'badcode' });
      ws.codeOk = true; return send(ws, teamsMsg());
    }
    if (m.t === 'join') {
      if (String(m.code || '').toUpperCase() !== CODE) return send(ws, { t: 'badcode' });
      const team = game.teams.some(t => t.id === m.team) ? m.team : null; if (!team) return send(ws, { t: 'badteam', teams: game.teams });
      const pid = /^[a-z0-9]{6,24}$/.test(m.pid || '') ? m.pid : crypto.randomBytes(8).toString('hex');
      const prev = game.players.get(pid); if (prev && prev.ws && prev.ws !== ws) { try { prev.ws.close(); } catch (e) {} }
      const p = { pid, team, name: clean(m.name, 20), elf: clean(m.elf, 48), ws };
      game.players.set(pid, p); ws.role = 'phone'; ws.pid = pid; ws.codeOk = true; try { const tm = game.teams.find(t => t.id === team); KEEP.setElf(pid, p.name, p.elf, tm ? tm.n : ''); } catch (e) {}
      send(ws, { t: 'joined', pid, code: CODE, host: !!game.host }); send(ws, { t: 'mode', mode: game.mode }); pushRoster(); sendMyFace(ws, p); return;
    }
    if (m.t === 'scan') { // a hunt tag opened straight from the phone camera (may not have joined)
      const tag = /^(?:[1-6]|gift)$/.test(String(m.tag)) ? String(m.tag) : null; if (!tag) return;
      if (!game.host) return send(ws, { t: 'scanres', ok: false, msg: 'Mission Control is not connected yet. Tell a grown-up!', retry: true });
      const sid = crypto.randomBytes(6).toString('hex'); game.scans.set(sid, ws); setTimeout(() => game.scans.delete(sid), 20000);
      const p = game.players.get(m.pid); toHost({ t: 'scan', sid, tag, pid: p ? p.pid : null, team: p ? p.team : null, name: p ? p.name : '', elf: p ? p.elf : '' }); return;
    }
    const p0 = ws.pid && game.players.get(ws.pid); if (!p0 || p0.ws !== ws) return;
    // extra players checked in on this phone (someone without a phone): "as" picks which one a selfie is for
    if (m.t === 'join2') { const pid = /^[a-z0-9]{6,24}$/.test(m.pid || '') ? m.pid : null; const team = game.teams.some(t => t.id === m.team) ? m.team : null; if (!pid || !team) return;
      ws.extra = ws.extra || new Set(); if (!ws.extra.has(pid) && ws.extra.size >= 6) return; const q = { pid, team, name: clean(m.name, 20), elf: clean(m.elf, 48), ws, extra: true };
      const old = game.players.get(pid); if (old && old.ws !== ws && !old.extra) return; if (old && old.selfie) q.selfie = old.selfie;
      game.players.set(pid, q); ws.extra.add(pid); try { const tm = game.teams.find(t => t.id === team); KEEP.setElf(pid, q.name, q.elf, tm ? tm.n : ''); } catch (e) {}
      send(ws, { t: 'joined2', pid }); pushRoster(); return; }
    if (m.t === 'drop2') { if (ws.extra && ws.extra.delete(m.pid)) { game.players.delete(m.pid); pushRoster(); } return; }
    const p = (m.as && ws.extra && ws.extra.has(m.as) && game.players.get(m.as)) || p0;
    if (m.t === 'answer') toHost({ t: 'answer', pid: p.pid, team: p.team, n: m.n, choice: clean(m.choice, 40) });
    else if (m.t === 'jscore') { const v = m.v | 0; if (v >= 0 && v <= 10 && m.v === v && typeof m.team === 'string' && typeof m.judge === 'string') toHost({ t: 'jscore', pid: p.pid, team: m.team.slice(0, 30), judge: m.judge.slice(0, 40), v }); }
    else if (m.t === 'vote') { if (m.v === 'naughty' || m.v === 'nice') toHost({ t: 'vote', pid: p.pid, team: p.team, v: m.v }); }
    else if (m.t === 'sing') { const now = Date.now(); if (now - (p.lastSing || 0) >= 120) { p.lastSing = now; toHost({ t: 'sing', pid: p.pid, team: p.team, lv: Math.max(0, Math.min(1, +m.lv || 0)) }); } }
    else if (m.t === 'jingle') toHost({ t: 'jingle', n: Math.max(1, Math.min(10, +m.n || 1)), team: p.team });
    else if (m.t === 'selfieclear') { if (p.selfie) { p.selfie = null; toHost({ t: 'selfieclear', pid: p.pid }); } return; }
    else if (m.t === 'selfie') { // elf selfie: shown on the TV on an elf body, saved to the keepsake album (quiet = resent after a reconnect)
      if (typeof m.data !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(m.data) || m.data.length > 1.2e6) return send(ws, { t: 'selfiebad' });
      const quiet = !!m.quiet && p.selfie === m.data; const isNew = p.selfie !== m.data; p.selfie = m.data;
      // locked faces (media meta lockFace): the selfie goes to the album and bloopers, the TV keeps the provided picture
      toHost({ t: 'selfie', pid: p.pid, team: p.team, name: p.name, elf: p.elf, data: m.data, quiet: quiet || !isNew, locked: faceLocked(p.name) && !!faceFor(p.name) });
      let saved = false; if (isNew && !m.quiet && !m.reuse) { const now = Date.now(); if (now - (p.lastSelfie || 0) > 2500) { p.lastSelfie = now;
        try { const tm = game.teams.find(t => t.id === p.team); saved = !!KEEP.addPhone(Buffer.from(m.data.slice(m.data.indexOf(',') + 1), 'base64'), tm ? tm.n : '', 'Elf selfie · ' + (p.elf || p.name || 'an elf')); } catch (e) { console.error('selfie save', e.message); } } }
      if (!m.quiet) send(ws, { t: 'selfieok', saved }); }
    else if (m.t === 'photo') { if (typeof m.data === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(m.data) && m.data.length < 3.9e6) {
      const keep = !!m.keep, cap = m.cap === 'Christmas Makeover' ? 'Christmas Makeover' : ''; // keep = album only (every makeover shot); otherwise it also goes to the TV
      if (!keep) toHost({ t: 'photo', data: m.data, team: p.team, name: p.name });
      let saved = false; const now = Date.now(); if (now - (p.lastPhoto || 0) > (keep ? 600 : 2500)) { p.lastPhoto = now;
        try { const tm = game.teams.find(t => t.id === p.team); saved = !!KEEP.addPhone(Buffer.from(m.data.slice(m.data.indexOf(',') + 1), 'base64'), tm ? tm.n : '', cap); } catch (e) { console.error('phone photo save', e.message); } }
      send(ws, { t: 'photook', saved, keep }); } else send(ws, { t: 'photobad', keep: !!m.keep }); }
  });
  ws.on('close', () => {
    if (ws === game.host) { game.host = null; game.rcstate = null; broadcast({ t: 'hoston', on: false }); toRemotes({ t: 'rchost', on: false }); }
    else if (ws.role === 'remote') game.remotes.delete(ws);
    else if (ws.role === 'phone') pushRoster();
  });
});
// keep connections (and the free host) awake; drop dead sockets
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch (e) {} } }, 25000);
server.listen(PORT, () => console.log(`phone game on :${PORT} · join code ${CODE}`));
