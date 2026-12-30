// "Take tonight home": the keepsake album the family opens from the QR code at the end of the show.
// Public page:  /keep/<KEEP_TOKEN>/          anyone with the link can look, play and save copies (no sign-in).
// Editor page:  /admin/<ADMIN_TOKEN>/keep/   the show runner adds photos and videos, writes captions, deletes.
// Files live on the persistent disk (DATA_DIR/keep). The family names on the page (awards, cast, the line under the
// title) are not in this public repo: they are uploaded once to info.json through the editor API.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');

const ROOT = (() => {
  const want = process.env.DATA_DIR || '/var/data';
  try { const d = path.join(want, 'keep'); fs.mkdirSync(path.join(d, 'files'), { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return { dir: d, persistent: true }; }
  catch (e) { const d = path.join(os.tmpdir(), 'keep'); fs.mkdirSync(path.join(d, 'files'), { recursive: true }); return { dir: d, persistent: false }; }
})();
const FILES = path.join(ROOT.dir, 'files'), DB = path.join(ROOT.dir, 'items.json'), INFO = path.join(ROOT.dir, 'info.json');
const PAGE = fs.readFileSync(path.join(__dirname, 'public', 'keep.html'), 'utf8');
const MAX_FILE = 400 * 1048576, KEEP_FREE = 60 * 1048576, MAX_ITEMS = 600;
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
const crcUpd = (c, b) => { for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return c; };

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, o) => { const t = f + '.tmp' + process.pid; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };
let items = readJson(DB, []);
// tonight's elf names (real name -> elf name), kept for the album page and the download
const ELVES = path.join(ROOT.dir, 'elves.json'); let elves = readJson(ELVES, {});
function setElf(pid, name, elf, team){ if (!pid || !elf) return; const o = elves[pid]; if (o && o.elf === elf && o.name === name && o.team === team) return;
  elves[pid] = { name: String(name || '').slice(0, 20), elf: String(elf).slice(0, 48), team: String(team || '').slice(0, 40), at: Date.now() }; try { writeJson(ELVES, elves); } catch (e) {} }
const elfList = () => Object.values(elves).filter((e, i, L) => L.findIndex(x => x.name === e.name && x.elf === e.elf) === i).sort((a, b) => (a.team || '').localeCompare(b.team || '') || a.at - b.at);
function elfText(){ const L = elfList(); if (!L.length) return null; let t = 'OPERATION SAVE CHRISTMAS - Tonight\'s Elf Agents\r\n\r\n', team = null;
  for (const e of L) { if (e.team !== team) { team = e.team; t += (team ? '\r\n' + team + '\r\n' : '\r\n'); } t += '  ' + (e.name ? e.name + ': ' : '') + e.elf + '\r\n'; }
  return Buffer.from(t, 'utf8'); }
const save = () => writeJson(DB, items);
const info = () => readJson(INFO, { awards: [], cast: [], tagline: '' });
const pub = m => ({ phone: !!m.phone, deco: !!m.deco, id: m.id, kind: m.kind, w: m.w, h: m.h, caption: m.caption, taken: m.taken, added: m.added, size: m.size, ext: m.ext, thumb: !!m.thumb, file: !!m.file });
const ordered = () => items.filter(m => m.file).sort((a, b) => (a.taken || 0) - (b.taken || 0) || (a.added || 0) - (b.added || 0));
const space = () => { try { const s = fs.statfsSync(ROOT.dir); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch (e) { return { free: 0, total: 0 }; } };
// What is using the server disk: the album, the show (photos, videos, voices) and the Voice Booth takes.
function dirSize(d, seen){ let n = 0; try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name);
  if (e.isDirectory()) { n += dirSize(f, seen); continue; } try { const st = fs.statSync(f), k = st.dev + ':' + st.ino; if (seen.has(k)) continue; seen.add(k); n += st.size; } catch (x) {} } } catch (e) {} return n; }
let diskCache = null;
function disk(){
  if (diskCache && Date.now() - diskCache.at < 10000) return diskCache.v;
  const sp = space(), base = path.dirname(ROOT.dir);
  const seen = new Set(); // a file linked into two places (drop box → show) is counted once, under the drop box
  const parts = { album: dirSize(ROOT.dir, seen), booth: dirSize(path.join(base, 'voice-booth'), seen), drop: dirSize(path.join(base, 'drop'), seen), show: dirSize(path.join(base, 'show'), seen) };
  const usedAll = Math.max(0, sp.total - sp.free); parts.other = Math.max(0, usedAll - parts.album - parts.show - parts.booth - parts.drop);
  const v = { total: sp.total, free: sp.free, used: usedAll, parts, persistent: ROOT.persistent }; diskCache = { at: Date.now(), v }; return v;
}
const used = () => items.reduce((n, m) => n + (m.size || 0) + (m.tsize || 0), 0);
console.log(`keepsake album storage: ${ROOT.dir} (${ROOT.persistent ? 'PERMANENT disk' : 'TEMPORARY'}), ${items.length} items`);

const H = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' };
function json(res, code, o){ res.writeHead(code, { ...H, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); }
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/mp4' };
const safeName = s => String(s || '').replace(/[^\w.\- ]+/g, '').slice(0, 80) || 'file';

function serveFile(req, res, file, type, dl){
  let st; try { st = fs.statSync(file); } catch (e) { return json(res, 404, { error: 'missing' }); }
  const h = { ...H, 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=86400' };
  if (dl) h['content-disposition'] = `attachment; filename="${dl}"`;
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (r && (r[1] || r[2])) {
    let a = r[1] ? +r[1] : Math.max(0, st.size - +r[2]), b = r[1] && r[2] ? Math.min(+r[2], st.size - 1) : st.size - 1;
    if (a >= st.size || a > b) { res.writeHead(416, { ...H, 'content-range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 });
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(file, { start: a, end: b }).pipe(res);
  }
  res.writeHead(200, { ...h, 'content-length': st.size });
  return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
}

// Stream a body to disk with a size cap; resolves {size, crc}.
function receive(req, dest, cap){
  return new Promise((resolve, reject) => {
    const t = dest + '.part'; const out = fs.createWriteStream(t); let size = 0, crc = 0xFFFFFFFF, dead = false;
    const fail = e => { if (dead) return; dead = true; out.destroy(); fs.rm(t, { force: true }, () => {}); reject(e); };
    req.on('data', b => { size += b.length; if (size > cap) { req.pause(); return fail(new Error('too big')); } crc = crcUpd(crc, b); if (!out.write(b)) { req.pause(); out.once('drain', () => req.resume()); } });
    req.on('end', () => { if (dead) return; out.end(() => { try { fs.renameSync(t, dest); resolve({ size, crc: (crc ^ 0xFFFFFFFF) >>> 0 }); } catch (e) { fail(e); } }); });
    req.on('error', fail); req.on('aborted', () => fail(new Error('aborted'))); out.on('error', fail);
  });
}

// One zip of everything, streamed (stored, no compression: photos and videos are already compressed).
function zipAll(res){
  const list = ordered(); const parts = []; let off = 0; const cen = [];
  const dosTime = d => ({ t: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), d: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() });
  list.forEach((m, i) => {
    const name = Buffer.from(`Christmas-2026-${String(i + 1).padStart(3, '0')}.${m.ext}`), dt = dosTime(new Date(m.taken || m.added || Date.now()));
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(dt.t, 10); h.writeUInt16LE(dt.d, 12); h.writeUInt32LE(m.crc >>> 0, 14); h.writeUInt32LE(m.size, 18); h.writeUInt32LE(m.size, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(dt.t, 12); c.writeUInt16LE(dt.d, 14); c.writeUInt32LE(m.crc >>> 0, 16); c.writeUInt32LE(m.size, 20); c.writeUInt32LE(m.size, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    parts.push({ head: Buffer.concat([h, name]), file: path.join(FILES, m.file) }); cen.push(Buffer.concat([c, name])); off += 30 + name.length + m.size;
  });
  const et = elfText(); if (et) { const name = Buffer.from('Elf-Agents-names.txt'), dt = dosTime(new Date()), crc = (crcUpd(0xFFFFFFFF, et) ^ 0xFFFFFFFF) >>> 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(dt.t, 10); h.writeUInt16LE(dt.d, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(et.length, 18); h.writeUInt32LE(et.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(dt.t, 12); c.writeUInt16LE(dt.d, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(et.length, 20); c.writeUInt32LE(et.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    parts.push({ head: Buffer.concat([h, name]), buf: et }); cen.push(Buffer.concat([c, name])); off += 30 + name.length + et.length; }
  const nAll = parts.length;
  const cd = Buffer.concat(cen); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(nAll, 8); end.writeUInt16LE(nAll, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  res.writeHead(200, { ...H, 'content-type': 'application/zip', 'content-length': off + cd.length + 22, 'content-disposition': `attachment; filename="Christmas-2026-${list.length}-memories.zip"`, 'cache-control': 'no-store' });
  let i = 0; const next = () => { if (i >= parts.length) { res.write(cd); return res.end(end); } const p = parts[i++]; res.write(p.head); if (p.buf) { res.write(p.buf); return next(); } const s = fs.createReadStream(p.file); s.on('error', () => res.destroy()); s.pipe(res, { end: false }); s.on('end', next); };
  next();
}

function page(res, editor, base){
  const data = { editor, base, info: info(), items: ordered().map(pub), elves: elfList().map(e => ({ name: e.name, elf: e.elf, team: e.team })) };
  res.writeHead(200, { ...H, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(PAGE.replace('/*__KEEP__*/', () => 'const KEEP = ' + JSON.stringify(data).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16)) + ';'));
}

// sub = path parts after the page root; editor = true for the admin route.
async function handle(req, res, sub, editor, base){
  const [a, b, c] = sub; const m = (b && items.find(x => x.id === b)) || null;
  if (!a && req.method === 'GET') { if (!editor) track(req, res, 'visit'); return page(res, editor, base); }
  if (a === 'elves.txt' && req.method === 'GET') { if (!editor) track(req, res, 'elf names'); const t = elfText() || Buffer.from('No elf names yet.'); res.writeHead(200, { ...H, 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename="Elf-Agents-names.txt"', 'cache-control': 'no-store' }); return res.end(t); }
  if (a === 'list' && req.method === 'GET') return json(res, 200, { items: ordered().map(pub), ...(editor ? { space: space(), used: used(), persistent: ROOT.persistent, disk: disk() } : {}) });
  if (a === 'all.zip' && req.method === 'GET') { if (!editor) track(req, res, 'all.zip'); return zipAll(res); }
  if (a === 'stats' && editor && req.method === 'GET') return statsPage(res);
  if ((a === 'f' || a === 't') && (req.method === 'GET' || req.method === 'HEAD')) {
    if (!m) return json(res, 404, { error: 'missing' });
    if (a === 't') return m.thumb ? serveFile(req, res, path.join(FILES, m.thumb), 'image/jpeg') : json(res, 404, { error: 'no thumb' });
    const n = ordered().indexOf(m) + 1; if (!editor && a === 'f' && u_dl(req) && req.method === 'GET' && !req.headers.range) track(req, res, /^(mp4|mov|webm|m4v)$/.test(m.ext) ? 'video saved' : 'photo saved');
    return serveFile(req, res, path.join(FILES, m.file), TYPES[m.ext] || 'application/octet-stream', u_dl(req) ? `Christmas-2026-${String(n).padStart(3, '0')}.${m.ext}` : '');
  }
  if (a === 'deco' && !b && req.method === 'PUT') { // anyone with the family link: a decorated copy of an album photo
    if ((+req.headers['content-length'] || 0) > 6 * 1048576) return json(res, 413, { error: 'too big' });
    if (items.filter(x => x.deco).length >= 300) return json(res, 507, { error: 'full' });
    let buf; try { buf = await readBuf(req, 6 * 1048576); } catch (e) { return json(res, 413, { error: 'too big' }); }
    track(req, res, 'decorated'); const it = addPhone(buf, '', 'Decorated'); if (!it) return json(res, 400, { error: 'not a photo' });
    const m2 = items.find(x => x.id === it.id); if (m2) { m2.phone = false; m2.deco = true; m2.name = 'decorated.jpg'; m2.caption = 'Decorated 🎨'; save(); }
    return json(res, 200, { ok: true, item: pub(m2 || it) }); }
  if (!editor) return json(res, 404, { error: 'not found' });
  // ---------- editor only ----------
  if (a === 'info' && req.method === 'PUT') { const body = await readBody(req, 200000); const o = JSON.parse(body);
    const pairs = x => (Array.isArray(x) ? x : []).slice(0, 40).map(p => [String(p[0] || '').slice(0, 140), String(p[1] || '').slice(0, 200)]);
    writeJson(INFO, { awards: pairs(o.awards), cast: pairs(o.cast), tagline: String(o.tagline || '').slice(0, 300), empty: String(o.empty || '').slice(0, 400) }); return json(res, 200, { ok: true }); }
  if (a === 'item' && !b && req.method === 'PUT') {
    const u = new URL(req.url, 'http://x'); const ext = String(u.searchParams.get('ext') || '').toLowerCase();
    if (!TYPES[ext]) return json(res, 415, { error: 'type' });
    if (items.length >= MAX_ITEMS) return json(res, 507, { error: 'full' });
    const len = +req.headers['content-length'] || 0; const sp = space();
    if (len > MAX_FILE) return json(res, 413, { error: 'too big' });
    if (sp.total && len + KEEP_FREE > sp.free) return json(res, 507, { error: 'disk full' });
    const id = 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'); const file = id + '.' + ext;
    try { const r = await receive(req, path.join(FILES, file), MAX_FILE);
      const num = k => Math.max(0, Math.min(1e13, +u.searchParams.get(k) || 0));
      const it = { id, file, ext, kind: TYPES[ext].startsWith('video') ? 'video' : 'image', size: r.size, crc: r.crc, w: num('w'), h: num('h'), taken: num('taken') || Date.now(), added: Date.now(), caption: '', name: safeName(u.searchParams.get('name')) };
      items.push(it); save(); diskCache = null; return json(res, 200, { ok: true, item: pub(it) });
    } catch (e) { return json(res, e.message === 'too big' ? 413 : 500, { error: e.message }); }
  }
  if (a === 'item' && m && c === 'thumb' && req.method === 'PUT') {
    try { const t = m.id + '-t.jpg'; const r = await receive(req, path.join(FILES, t), 4 * 1048576); m.thumb = t; m.tsize = r.size; save(); diskCache = null; return json(res, 200, { ok: true }); }
    catch (e) { return json(res, 413, { error: e.message }); }
  }
  if (a === 'item' && m && req.method === 'PATCH') { const o = JSON.parse(await readBody(req, 4000)); if (typeof o.caption === 'string') m.caption = o.caption.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 140); save(); return json(res, 200, { ok: true, item: pub(m) }); }
  if (a === 'phone-clear' && req.method === 'POST') return json(res, 200, { ok: true, deleted: clearPhone() });
  if (a === 'item' && m && req.method === 'DELETE') { items = items.filter(x => x !== m); save(); diskCache = null; for (const f of [m.file, m.thumb]) if (f) fs.rm(path.join(FILES, f), { force: true }, () => {}); return json(res, 200, { ok: true }); }
  return json(res, 404, { error: 'not found' });
}
// Round 2 phone photos: the phone game passes each one here (as well as to the TV), so it lands in the album.
// Marked phone: true so test shots can be cleared in one go from the editor before the show.
function jpegSize(b){ let i = 2; while (i + 9 < b.length) { if (b[i] !== 0xFF) { i++; continue; } const k = b[i + 1], L = b.readUInt16BE(i + 2);
  if (k >= 0xC0 && k <= 0xCF && k !== 0xC4 && k !== 0xC8 && k !== 0xCC) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) }; i += 2 + L; } return { w: 0, h: 0 }; }
function addPhone(buf, team, cap){
  if (!Buffer.isBuffer(buf) || buf.length < 100 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  if (items.length >= MAX_ITEMS) return null; const sp = space(); if (sp.total && buf.length + KEEP_FREE > sp.free) return null;
  const id = 'm' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), file = id + '.jpg';
  fs.writeFileSync(path.join(FILES, file), buf); const d = jpegSize(buf);
  const it = { id, file, ext: 'jpg', kind: 'image', size: buf.length, crc: (crcUpd(0xFFFFFFFF, buf) ^ 0xFFFFFFFF) >>> 0, w: d.w, h: d.h, taken: Date.now(), added: Date.now(),
    caption: ((cap || 'Tonight’s recreation') + (team ? ' · ' + team : '')).replace(/[\u0000-\u001f]/g, ' ').slice(0, 140), name: !cap ? 'phone-photo.jpg' : /^Elf selfie/.test(cap) ? 'elf-selfie.jpg' : 'makeover.jpg', phone: true };
  items.push(it); save(); diskCache = null; return pub(it);
}
function clearPhone(){ const gone = items.filter(m => m.phone || m.deco); items = items.filter(m => !m.phone && !m.deco); save(); diskCache = null;
  for (const m of gone) for (const f of [m.file, m.thumb]) if (f) fs.rm(path.join(FILES, f), { force: true }, () => {}); return gone.length; }
// ---------- private visit counter (family link only; shown to the editor at keep/stats) ----------
// Each browser gets a random id cookie, so repeat visits from the same phone count as one person. Nothing else is stored:
// no IP address, no name. Add ?from=<word> to a posted link to see which post people came from.
const STATS = path.join(ROOT.dir, 'stats.json'); let stats = readJson(STATS, { ev: [] }), statT = null;
const devOf = req => { const ua = String(req.headers['user-agent'] || ''); return /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android phone' : /CrOS/.test(ua) ? 'Chromebook' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Other'; };
function visitor(req, res){ const m = String(req.headers.cookie || '').match(/(?:^|;\s*)kv=([0-9a-f]{10})(?:;|$)/); if (m) return m[1];
  const v = crypto.randomBytes(5).toString('hex'); if (!res.headersSent) res.setHeader('set-cookie', `kv=${v}; Path=/keep/; Max-Age=31536000; SameSite=Lax; Secure; HttpOnly`); req.kvNew = true; return v; }
function track(req, res, what){ try { if (req.method !== 'GET' && req.method !== 'PUT') return; const u = new URL(req.url, 'http://x');
  if (/bot|crawl|spider|preview|facebookexternalhit|whatsapp|slack|discord|telegram/i.test(String(req.headers['user-agent'] || ''))) what = 'link preview: ' + what;
  stats.ev.push({ t: Date.now(), v: visitor(req, res), d: devOf(req), w: what, s: String(u.searchParams.get('from') || '').replace(/[^\w -]/g, '').slice(0, 30) });
  if (stats.ev.length > 20000) stats.ev = stats.ev.slice(-20000); clearTimeout(statT); statT = setTimeout(() => { try { writeJson(STATS, stats); } catch (e) {} }, 1500); } catch (e) {} }
function statsPage(res){
  const E = stats.ev.filter(e => !/^link preview/.test(e.w)), V = new Map(), esc = x => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const tz = { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, when = t => new Date(t).toLocaleString('en-CA', tz);
  for (const e of E) { const o = V.get(e.v) || { d: e.d, first: e.t, last: e.t, n: {}, s: new Set() }; o.last = e.t; o.n[e.w] = (o.n[e.w] || 0) + 1; if (e.s) o.s.add(e.s); V.set(e.v, o); }
  const tot = w => E.filter(e => e.w === w).length, who = w => new Set(E.filter(e => e.w === w).map(e => e.v)).size;
  const L = { visit: 'Visits', 'all.zip': 'Downloaded all photos (zip)', 'show.zip': 'Downloaded the whole show', 'photo saved': 'Saved a single photo', 'video saved': 'Saved a single video', decorated: 'Decorated a photo', 'elf names': 'Downloaded elf names' };
  const rows = [...V.entries()].sort((a, b) => b[1].last - a[1].last).map(([id, o], i) => `<tr><td>Visitor ${V.size - i}<br><small>${esc(o.d)}</small></td><td>${when(o.first)}</td><td>${when(o.last)}</td><td>${Object.entries(o.n).map(([w, n]) => `${esc(L[w] || w)}: <b>${n}</b>`).join('<br>')}</td><td>${esc([...o.s].join(', '))}</td></tr>`).join('');
  const src = {}; for (const e of E) if (e.w === 'visit') src[e.s || '(plain link)'] = (src[e.s || '(plain link)'] || 0) + 1;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Album visits</title><style>body{font:15px system-ui,sans-serif;margin:16px;background:#0b1033;color:#eef}h1{font-size:22px}table{border-collapse:collapse;width:100%;margin:10px 0 24px}td,th{border:1px solid #334;padding:7px;text-align:left;vertical-align:top}th{background:#1a2260}.k{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}.k div{background:#1a2260;border-radius:10px;padding:10px}.k b{display:block;font-size:26px;color:#ffcc4d}small{color:#99a}</style></head><body>
<h1>📊 Who has looked at the family album</h1><p><small>Since tracking started ${E.length ? when(E[0].t) : '(no visits yet)'}. One “visitor” = one phone or computer browser. Names aren’t known unless you post a separate link per group (add ?from=word to the link).</small></p>
<div class="k">${Object.keys(L).map(w => `<div>${L[w]}<b>${tot(w)}</b><small>${who(w)} visitor${who(w) === 1 ? '' : 's'}</small></div>`).join('')}<div>Different visitors<b>${V.size}</b></div></div>
<h2>Which link they came from</h2><table><tr><th>Link</th><th>Visits</th></tr>${Object.entries(src).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join('') || '<tr><td colspan=2>No visits yet</td></tr>'}</table>
<h2>Each visitor</h2><table><tr><th>Who</th><th>First visit</th><th>Last visit</th><th>What they did</th><th>Link</th></tr>${rows || '<tr><td colspan=5>No visits yet</td></tr>'}</table></body></html>`;
  res.writeHead(200, { ...H, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(html); }

const u_dl = req => /[?&]dl=1(?:&|$)/.test(req.url);
function readBuf(req, cap){ return new Promise((ok, no) => { const B = []; let n = 0; req.on('data', d => { n += d.length; if (n > cap) { no(new Error('too big')); req.destroy(); } else B.push(d); }); req.on('end', () => ok(Buffer.concat(B))); req.on('error', no); }); }
function readBody(req, cap){ return new Promise((ok, no) => { let s = ''; req.setEncoding('utf8'); req.on('data', d => { s += d; if (s.length > cap) { no(new Error('too big')); req.destroy(); } }); req.on('end', () => ok(s)); req.on('error', no); }); }

// For the backup: the album in its order, and the page text.
const files = () => ordered().map(m => ({ id: m.id, abs: path.join(FILES, m.file), ext: m.ext, kind: m.kind, caption: m.caption || '', name: m.name || '', taken: m.taken, added: m.added }));
const backupMeta = () => ({ info: info(), items: ordered().map(pub) });

module.exports = { track, setElf, elfText, addPhone, clearPhone, handle, ROOT, disk, count: () => ordered().length, files, backupMeta };
