// Video drop box: a private upload page (/drop/<DROP_TOKEN>/) where the far-away team sends their videos and photos
// straight to this server. Uploads go in chunks and resume after a dropped connection or a closed page.
// Finished files appear in the show's Media Studio by themselves. The page text (names, script lines) is not in this
// public repo: it is uploaded once to config.json through the admin API.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');

const ROOT = (() => {
  const want = process.env.DATA_DIR || '/var/data';
  try { const d = path.join(want, 'drop'); fs.mkdirSync(path.join(d, 'files'), { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return { dir: d, persistent: true }; }
  catch (e) { const d = path.join(os.tmpdir(), 'drop'); fs.mkdirSync(path.join(d, 'files'), { recursive: true }); return { dir: d, persistent: false }; }
})();
const FILES = path.join(ROOT.dir, 'files'), DB = path.join(ROOT.dir, 'uploads.json'), CONF = path.join(ROOT.dir, 'config.json');
const PAGE = fs.readFileSync(path.join(__dirname, 'public', 'drop.html'), 'utf8');
const MAX_FILE = 2 * 1024 * 1048576, MAX_CHUNK = 16 * 1048576, KEEP_FREE = 80 * 1048576, MAX_UPLOADS = 300;
const TYPES = { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm', '3gp': 'video/3gpp', jpg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp', gif: 'image/gif' };

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, o) => { const t = f + '.tmp' + process.pid; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };
let ups = readJson(DB, []);
const save = () => writeJson(DB, ups);
const conf = () => readJson(CONF, { title: '', intro: '', due: '', items: [] });
const space = () => { try { const s = fs.statfsSync(ROOT.dir); return s.bavail * s.bsize; } catch (e) { return Infinity; } };
const pub = u => ({ id: u.id, item: u.item, name: u.name, size: u.size, received: u.received, done: !!u.done, kind: u.kind, created: u.created, finished: u.finished || 0 });
console.log(`drop box storage: ${ROOT.dir} (${ROOT.persistent ? 'PERMANENT disk' : 'TEMPORARY'}), ${ups.filter(u => u.done).length} files`);

const H = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' };
function json(res, code, o){ res.writeHead(code, { ...H, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); }
function readBody(req, cap){ return new Promise((ok, no) => { let s = ''; req.setEncoding('utf8'); req.on('data', d => { s += d; if (s.length > cap) { no(new Error('too big')); req.destroy(); } }); req.on('end', () => ok(s)); req.on('error', no); }); }
const extOf = (name, type) => { const e = (String(name).toLowerCase().match(/\.([a-z0-9]{2,4})$/) || [])[1]; if (e === 'jpeg') return 'jpg'; if (TYPES[e]) return e;
  const t = String(type).toLowerCase(); return t === 'video/quicktime' ? 'mov' : t === 'video/mp4' ? 'mp4' : t === 'image/jpeg' ? 'jpg' : t === 'image/png' ? 'png' : t === 'image/heic' ? 'heic' : t === 'video/webm' ? 'webm' : ''; };
const partPath = u => path.join(FILES, u.id + '.part'), filePath = u => path.join(FILES, u.id + '.' + u.ext);

function serveFile(req, res, u, dl){
  const file = filePath(u); let st; try { st = fs.statSync(file); } catch (e) { return json(res, 404, { error: 'missing' }); }
  const h = { ...H, 'content-type': TYPES[u.ext] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=86400' };
  if (dl) h['content-disposition'] = `attachment; filename="${u.item}-${u.id.slice(-4)}.${u.ext}"`;
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (r && (r[1] || r[2])) {
    const a = r[1] ? +r[1] : Math.max(0, st.size - +r[2]), b = r[1] && r[2] ? Math.min(+r[2], st.size - 1) : st.size - 1;
    if (a >= st.size || a > b) { res.writeHead(416, { ...H, 'content-range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 });
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(file, { start: a, end: b }).pipe(res);
  }
  res.writeHead(200, { ...h, 'content-length': st.size });
  return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
}

// Append one chunk at exactly the offset the server already has.
function chunk(req, res, u, offset){
  if (u.done) return json(res, 200, { offset: u.size, done: true });
  if (u.busy && Date.now() - u.busy < 120000) return json(res, 409, { error: 'busy', offset: u.received });
  if (offset !== u.received) { req.resume(); return json(res, 409, { error: 'offset', offset: u.received }); }
  const len = +req.headers['content-length'] || 0;
  if (!len || len > MAX_CHUNK || u.received + len > u.size) { req.resume(); return json(res, 400, { error: 'bad chunk' }); }
  u.busy = Date.now();
  const out = fs.createWriteStream(partPath(u), { flags: 'a' }); let got = 0, dead = false;
  const finish = (ok) => { if (dead) return; dead = true; delete u.busy;
    if (!ok) { // keep only whole chunks: cut the file back to what was confirmed
      try { fs.truncateSync(partPath(u), u.received); } catch (e) {}
      return res.headersSent ? res.destroy() : json(res, 400, { error: 'interrupted', offset: u.received });
    }
    u.received += got;
    if (u.received >= u.size) { try { fs.renameSync(partPath(u), filePath(u)); } catch (e) { return json(res, 500, { error: 'save failed' }); } u.done = true; u.finished = Date.now(); }
    save(); json(res, 200, { offset: u.received, done: !!u.done }); };
  req.on('data', b => { got += b.length; if (got > len) { req.destroy(); return; } if (!out.write(b)) { req.pause(); out.once('drain', () => req.resume()); } });
  req.on('end', () => out.end(() => finish(got === len)));
  req.on('aborted', () => out.end(() => finish(false))); req.on('error', () => out.end(() => finish(false))); out.on('error', () => finish(false));
}

function page(res){
  const c = conf();
  res.writeHead(200, { ...H, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(PAGE.replace('/*__DROP__*/', () => 'const DROP = ' + JSON.stringify({ conf: c, ups: ups.map(pub) }).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ch => '\\u' + ch.charCodeAt(0).toString(16)) + ';'));
}

// The upload page. sub = parts after /drop/<token>/
async function handlePublic(req, res, sub){
  const [a, b] = sub, M = req.method, u = b ? ups.find(x => x.id === b) : null;
  if (!a && M === 'GET') return page(res);
  if (a === 'state' && M === 'GET') return json(res, 200, { ups: ups.map(pub) });
  if (a === 'up' && !b && M === 'POST') {
    const o = JSON.parse(await readBody(req, 4000) || '{}'); const items = conf().items || [];
    const item = items.find(i => i.id === o.item); if (!item) return json(res, 400, { error: 'item' });
    const size = Math.floor(+o.size || 0), name = String(o.name || 'file').replace(/[^\w.\- ()]+/g, '').slice(0, 90) || 'file', ext = extOf(name, o.type);
    if (!ext) return json(res, 415, { error: 'type' });
    const kind = TYPES[ext].startsWith('video') ? 'video' : 'image';
    if (item.kind === 'video' && kind !== 'video') return json(res, 415, { error: 'needs video' });
    if (item.kind === 'image' && kind !== 'image') return json(res, 415, { error: 'needs photo' });
    if (size <= 0 || size > MAX_FILE) return json(res, 413, { error: 'too big' });
    const lm = Math.floor(+o.lastModified || 0), sig = `${o.item}|${name}|${size}|${lm}`;
    const same = ups.find(x => x.sig === sig);
    if (same) return json(res, 200, { id: same.id, offset: same.done ? same.size : same.received, done: !!same.done });
    const pending = ups.filter(x => !x.done).reduce((n, x) => n + x.size - x.received, 0);
    if (size + pending + KEEP_FREE > space()) return json(res, 507, { error: 'disk full' });
    if (ups.length >= MAX_UPLOADS) return json(res, 507, { error: 'too many' });
    const nu = { id: 'u' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), item: item.id, name, size, ext, kind, sig, received: 0, created: Date.now() };
    fs.writeFileSync(partPath(nu), ''); ups.push(nu); save();
    return json(res, 200, { id: nu.id, offset: 0, done: false });
  }
  if (a === 'up' && u && M === 'PUT') { const off = +(new URL(req.url, 'http://x').searchParams.get('offset')); return chunk(req, res, u, off); }
  if (a === 'up' && u && M === 'GET') return json(res, 200, { offset: u.done ? u.size : u.received, done: !!u.done });
  if (a === 'up' && u && M === 'DELETE') { removeUpload(u); return json(res, 200, { ok: true }); }
  return json(res, 404, { error: 'not found' });
}
function removeUpload(u){ ups = ups.filter(x => x !== u); save(); for (const f of [partPath(u), filePath(u)]) fs.rm(f, { force: true }, () => {}); }

// Admin side (/admin/<token>/drop/...): set the page text, list and fetch files.
async function handleAdmin(req, res, sub){
  const [a, b] = sub, M = req.method, u = b ? ups.find(x => x.id === b) : null;
  if (a === 'config' && M === 'PUT') { const o = JSON.parse(await readBody(req, 300000));
    const s = (v, n) => String(v || '').slice(0, n);
    const items = (Array.isArray(o.items) ? o.items : []).slice(0, 20).map(i => ({ id: s(i.id, 30).replace(/[^\w-]/g, ''), slot: s(i.slot, 30).replace(/[^\w-]/g, ''), kind: ['video', 'image', 'both'].includes(i.kind) ? i.kind : 'both',
      title: s(i.title, 120), who: s(i.who, 160), what: s(i.what, 800), tips: (Array.isArray(i.tips) ? i.tips : []).slice(0, 8).map(t => s(t, 300)), lines: (Array.isArray(i.lines) ? i.lines : []).slice(0, 12).map(l => [s(l[0], 8), s(l[1], 80), s(l[2], 400)]) }));
    writeJson(CONF, { title: s(o.title, 120), team: s(o.team, 120), intro: s(o.intro, 800), due: s(o.due, 80), how: (Array.isArray(o.how) ? o.how : []).slice(0, 10).map(t => s(t, 300)), news: (Array.isArray(o.news) ? o.news : []).slice(0, 8).map(t => s(t, 300)), items });
    return json(res, 200, { ok: true, items: items.length }); }
  if (a === 'list' && M === 'GET') { const c = conf(); const slot = id => (c.items.find(i => i.id === id) || {}).slot || '';
    return json(res, 200, { items: c.items.map(i => ({ id: i.id, slot: i.slot, title: i.title, kind: i.kind })), files: ups.filter(x => x.done).map(x => ({ ...pub(x), slot: slot(x.item), ext: x.ext })), waiting: ups.filter(x => !x.done).map(pub) }); }
  if (a === 'f' && u && u.done && (M === 'GET' || M === 'HEAD')) return serveFile(req, res, u, /[?&]dl=1/.test(req.url));
  if (a === 'all.zip' && M === 'GET') return zipAll(res);
  if (a === 'up' && u && M === 'DELETE') { removeUpload(u); return json(res, 200, { ok: true }); }
  return json(res, 404, { error: 'not found' });
}

// Every finished file in one zip, streamed (stored, CRC worked out on the way through, sizes in a data descriptor).
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
function zipAll(res){
  const c = conf(), title = id => ((c.items.find(i => i.id === id) || {}).title || id).replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 40);
  const list = ups.filter(x => x.done).sort((a, b) => a.finished - b.finished); const cen = []; let off = 0, i = 0;
  res.writeHead(200, { ...H, 'content-type': 'application/zip', 'content-disposition': `attachment; filename="Wanaka-drop-box-${list.length}-files.zip"`, 'cache-control': 'no-store' });
  const next = () => {
    if (i >= list.length) { const cd = Buffer.concat(cen); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(list.length, 8); e.writeUInt16LE(list.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16); res.write(cd); return res.end(e); }
    const u = list[i++], name = Buffer.from(`${title(u.item)}/${String(i).padStart(2, '0')}-${u.name.replace(/[^\w.\- ]+/g, '')}`), start = off;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0808, 6); h.writeUInt16LE(name.length, 26);
    res.write(h); res.write(name); off += 30 + name.length; let crc = 0xFFFFFFFF, n = 0;
    const st = fs.createReadStream(filePath(u)); st.on('data', b => { for (let k = 0; k < b.length; k++) crc = CRC[(crc ^ b[k]) & 255] ^ (crc >>> 8); n += b.length; if (!res.write(b)) { st.pause(); res.once('drain', () => st.resume()); } });
    st.on('error', () => res.destroy());
    st.on('end', () => { crc = (crc ^ 0xFFFFFFFF) >>> 0; const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); dd.writeUInt32LE(n, 8); dd.writeUInt32LE(n, 12); res.write(dd); off += n + 16;
      const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0808, 8); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(n, 20); cd.writeUInt32LE(n, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(start, 42);
      cen.push(Buffer.concat([cd, name])); next(); });
  };
  next();
}

// For the show store: the finished file behind an upload id.
function fileOf(id){ const u = ups.find(x => x.id === id && x.done); return u ? { abs: filePath(u), ext: u.ext, type: TYPES[u.ext], name: u.name } : null; }
function summary(){ const c = conf(); return { files_list: ups.filter(x => x.done).sort((a, b) => b.finished - a.finished).slice(0, 60).map(x => ({ id: x.id, name: x.name, size: x.size, finished: x.finished, item: ((c.items.find(i => i.id === x.item) || {}).title || x.item) })), items: c.items.map(i => ({ id: i.id, title: i.title, n: ups.filter(x => x.done && x.item === i.id).length })), waiting: ups.filter(x => !x.done).length, files: ups.filter(x => x.done).length, last: Math.max(0, ...ups.map(x => x.finished || 0)) }; }

// For the backup: every finished file, with the title of the box it was sent to.
function files(){ const c = conf(); return ups.filter(x => x.done).sort((a, b) => a.finished - b.finished).map(x => ({ id: x.id, abs: filePath(x), name: x.name, ext: x.ext, item: ((c.items.find(i => i.id === x.item) || {}).title || x.item), finished: x.finished })); }

module.exports = { handlePublic, handleAdmin, fileOf, summary, files, conf, ROOT };
