// The show itself, hosted on this server at Sean's private link: /admin/<token>/show/
// The show page (it holds family names and the host key) is not in this repo: it is uploaded to the disk with
// PUT /admin/<token>/show-html. Photos, videos, voices and answers saved in Media Studio live on the same disk, and
// Voice Booth takes show up in Media Studio by themselves.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const MAX_FILE = 300 * 1024 * 1024, MAX_HTML = 25 * 1024 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'webm', 'audio/ogg': 'ogg' };
const TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime', m4a: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', wav: 'audio/wav', webm: 'video/webm', ogg: 'audio/ogg' };
const COLLS = new Set(['media', 'voices']);
const ID_RE = /^[A-Za-z0-9:_-]{1,40}$/;

module.exports = function makeShowStore(VS, REC, DROP){
  const ROOT = path.join(path.dirname(VS.STORE.dir), 'show');
  for (const c of COLLS) fs.mkdirSync(path.join(ROOT, c), { recursive: true });
  const SF = path.join(ROOT, 'state.json'), HF = path.join(ROOT, 'show.html'), MF = path.join(ROOT, 'manifest.json');
  let state = { cfg: {}, media: {}, voices: {}, hidden: {} };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(SF, 'utf8')) }; } catch (e) {}
  const save = () => { const t = SF + '.tmp'; fs.writeFileSync(t, JSON.stringify(state)); fs.renameSync(t, SF); };

  const hdr = (type, extra) => ({ 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', ...(extra || {}) });
  const json = (res, code, o) => { res.writeHead(code, hdr('application/json')); res.end(JSON.stringify(o)); };
  const readBody = (req, max) => new Promise((ok, no) => { const ch = []; let n = 0; req.on('data', c => { n += c.length; if (n > max) { no(new Error('too big')); req.destroy(); } else ch.push(c); }); req.on('end', () => ok(Buffer.concat(ch))); req.on('error', no); });
  const streamTo = (req, file, max) => new Promise((ok, no) => { const tmp = file + '.part'; const w = fs.createWriteStream(tmp); let n = 0, dead = false;
    req.on('data', c => { n += c.length; if (n > max && !dead) { dead = true; req.unpipe(w); w.destroy(); fs.rm(tmp, () => {}); no(new Error('too big')); } });
    req.pipe(w); w.on('finish', () => { if (dead) return; fs.renameSync(tmp, file); ok(n); }); w.on('error', e => { if (!dead) no(e); }); });
  const rmFile = rel => { if (rel && /^(media|voices)\//.test(rel)) fs.rm(path.join(ROOT, rel), () => {}); };

  // newest Voice Booth take per line, across every reader
  function booth(){
    const out = {};
    for (const g of Object.keys(REC)) for (const f of VS.list(g)) if (!out[f.id] || f.mtime > out[f.id].mtime) out[f.id] = { g, ...f };
    return out;
  }
  function view(){
    const voices = { ...state.voices }, B = booth();
    for (const [id, f] of Object.entries(B)) {
      const cur = voices[id], t = +f.mtime;
      if (state.hidden && state.hidden[id] >= t) continue;
      if (!cur || (cur.fromBooth && t > cur.fromBooth)) voices[id] = { booth: true, file: `booth/${f.g}/${f.file}`, name: 'Voice Booth', status: 'check', at: t, boothAt: t };
    }
    return { cfg: state.cfg, media: state.media, voices, persistent: VS.STORE.persistent };
  }
  function absOf(rel){
    const b = String(rel || '').match(/^booth\/([a-z]{1,12})\/([A-Z]\d{1,2}__[a-z0-9]{8,24}\.(?:m4a|webm|ogg))$/);
    if (b) return path.join(VS.STORE.dir, b[1], b[2]);
    if (/^(media|voices)\/[A-Za-z0-9:_.-]{1,80}$/.test(rel) && !rel.includes('..')) return path.join(ROOT, rel);
    return null;
  }
  function serveFile(req, res, rel){
    const abs = absOf(rel);
    if (!abs) { res.writeHead(404); return res.end(); }
    let st; try { st = fs.statSync(abs); } catch (e) { res.writeHead(404); return res.end(); }
    const type = TYPE[rel.split('.').pop().toLowerCase()] || 'application/octet-stream', size = st.size;
    const base = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
    const m = String(req.headers.range || '').match(/^bytes=(\d*)-(\d*)$/);
    if (m && (m[1] || m[2])) {
      let s = m[1] ? +m[1] : size - +m[2], e = m[1] && m[2] ? +m[2] : size - 1; if (!m[1]) e = size - 1;
      if (s >= size || s < 0 || e < s) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
      e = Math.min(e, size - 1); res.writeHead(206, { ...base, 'content-range': `bytes ${s}-${e}/${size}`, 'content-length': e - s + 1 });
      return fs.createReadStream(abs, { start: s, end: e }).pipe(res);
    }
    res.writeHead(200, { ...base, 'content-length': size }); fs.createReadStream(abs).pipe(res);
  }

  // sub: path parts after /admin/<token>/ ; base: '/admin/<token>/'
  const handle = async function(req, res, sub, base){
    const M = req.method;
    if (sub[0] === 'show' && M === 'GET') {
      if (sub.length === 1) { res.writeHead(302, { location: base + 'show/' }); return res.end(); }
      let html; try { html = fs.readFileSync(HF, 'utf8'); } catch (e) { res.writeHead(200, hdr('text/plain; charset=utf-8')); return res.end('The show has not been uploaded yet.'); }
      const inj = `<script>window.__OSC_SERVER=${JSON.stringify({ base })};</script>`;
      html = html.includes('<script id="osc-main">') ? html.replace('<script id="osc-main">', () => inj + '<script id="osc-main">') : html.replace('</head>', () => inj + '</head>');
      res.writeHead(200, hdr('text/html; charset=utf-8')); return res.end(html);
    }
    if (sub[0] === 'show-html' && M === 'PUT') { const b = await readBody(req, MAX_HTML); if (!/id="osc-main"/.test(b.toString('utf8', 0, b.length))) return json(res, 400, { error: 'not the show' }); fs.writeFileSync(HF + '.tmp', b); fs.renameSync(HF + '.tmp', HF); return json(res, 200, { ok: true, bytes: b.length }); }
    if (sub[0] === 'f' && (M === 'GET' || M === 'HEAD')) return serveFile(req, res, sub.slice(1).join('/'));
    if (sub[0] !== 'api') return json(res, 404, { error: 'not found' });
    if (sub[1] === 'state' && M === 'GET') return json(res, 200, view());
    if (sub[1] === 'manifest' && M === 'PUT') { // what the show needs, for the HQ "what's missing" board
      let o; try { o = JSON.parse((await readBody(req, 300000)).toString('utf8')); } catch (e) { return json(res, 400, { error: 'bad' }); }
      if (!o || !Array.isArray(o.slots) || !o.lines || typeof o.lines !== 'object' || !Array.isArray(o.cfg)) return json(res, 400, { error: 'bad' });
      const txt = JSON.stringify({ v: 1, slots: o.slots.slice(0, 80), lines: o.lines, cfg: o.cfg.slice(0, 60), defaults: o.defaults || {} });
      let cur = ''; try { cur = fs.readFileSync(MF, 'utf8'); } catch (e) {}
      if (cur !== txt) { fs.writeFileSync(MF + '.tmp', txt); fs.renameSync(MF + '.tmp', MF); }
      return json(res, 200, { ok: true });
    }
    if (sub[1] === 'cfg' && M === 'PUT') { const o = JSON.parse((await readBody(req, 200000)).toString('utf8') || '{}'); if (!o || typeof o !== 'object' || Array.isArray(o)) return json(res, 400, { error: 'bad' }); state.cfg = o; save(); return json(res, 200, { ok: true }); }
    if (sub[1] === 'item' && COLLS.has(sub[2]) && ID_RE.test(sub[3] || '')) {
      const coll = sub[2], id = sub[3], cur = state[coll][id];
      if (M === 'PUT') {
        let meta = {}; try { meta = JSON.parse(decodeURIComponent(String(req.headers['x-meta'] || '%7B%7D'))); } catch (e) {}
        const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase(), ext = EXT[ct] || (coll === 'voices' ? 'm4a' : 'bin');
        const rel = `${coll}/${id.replace(/[^A-Za-z0-9_-]/g, '_')}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
        await streamTo(req, path.join(ROOT, rel), MAX_FILE);
        delete meta.src; delete meta.blob; delete meta.dataUrl; delete meta.booth; delete meta.fromBooth;
        state[coll][id] = { ...meta, file: rel, type: ct }; save(); if (cur && cur.file !== rel) rmFile(cur.file);
        return json(res, 200, state[coll][id]);
      }
      if (M === 'PATCH') {
        const meta = JSON.parse((await readBody(req, 200000)).toString('utf8') || '{}'); delete meta.src; delete meta.blob;
        if (!cur && coll === 'voices' && meta.booth) { // adopting a Voice Booth take: copy it in so it stays even if re-recorded
          const f = booth()[id]; if (!f) return json(res, 404, { error: 'gone' });
          const rel = `voices/${id}-${crypto.randomBytes(4).toString('hex')}.${f.ext}`; fs.copyFileSync(path.join(VS.STORE.dir, f.g, f.file), path.join(ROOT, rel));
          delete meta.booth; delete meta.boothAt; state.voices[id] = { ...meta, file: rel, type: TYPE[f.ext], fromBooth: +f.mtime }; save(); return json(res, 200, state.voices[id]);
        }
        if (coll === 'media' && meta.drop && DROP) { // taking a file from the drop box: link it in (no second copy on the disk)
          const f = DROP.fileOf(String(meta.drop)); if (!f) return json(res, 404, { error: 'gone' });
          const rel = `media/${id.replace(/[^A-Za-z0-9_-]/g, '_')}-${crypto.randomBytes(4).toString('hex')}.${f.ext}`, dst = path.join(ROOT, rel);
          try { fs.linkSync(f.abs, dst); } catch (e) { await fs.promises.copyFile(f.abs, dst); }
          const dropId = String(meta.drop); delete meta.drop; delete meta.file;
          state.media[id] = { ...meta, file: rel, type: f.type, fromDrop: dropId }; save(); if (cur && cur.file !== rel) rmFile(cur.file);
          return json(res, 200, state.media[id]);
        }
        if (!cur) return json(res, 404, { error: 'not found' });
        delete meta.file; delete meta.booth; state[coll][id] = { ...cur, ...meta, file: cur.file }; save(); return json(res, 200, state[coll][id]);
      }
      if (M === 'DELETE') { if (cur) { rmFile(cur.file); delete state[coll][id]; } if (coll === 'voices') { const f = booth()[id]; if (f) (state.hidden = state.hidden || {})[id] = +f.mtime; } save(); return json(res, 200, { ok: true }); }
    }
    json(res, 404, { error: 'not found' });
  };
  // voice-changer settings chosen in Media Studio, so the Voice Booth can preview them
  handle.fx = () => { try { const v = state.cfg && state.cfg.fx; const o = typeof v === 'string' ? JSON.parse(v) : v; return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } };
  // for the backup: the show page file, what Media Studio sees, and where each file is on the disk
  // a photo from the "Date your photos" page into a decade slot (hard link on the same disk, so no second copy)
  handle.useFile = (slot, abs, ext, meta) => {
    if (!/^dec[0-5]b?$/.test(slot)) throw new Error('bad slot');
    const rel = `media/${slot}-${crypto.randomBytes(4).toString('hex')}.${ext}`, dst = path.join(ROOT, rel), cur = state.media[slot];
    try { fs.linkSync(abs, dst); } catch (e) { fs.copyFileSync(abs, dst); }
    state.media[slot] = { type: TYPE[ext], w: meta.w, h: meta.h, name: meta.name, caption: meta.caption || '', fit: (cur && cur.fit) || { mode: 'fill', fx: 50, fy: 50, z: 1, rot: 0, bri: 1, con: 1, tone: 'none' }, status: 'check', at: Date.now(), fromPhoto: meta.fromPhoto, file: rel };
    save(); if (cur && cur.file !== rel) rmFile(cur.file); return state.media[slot];
  };
  // The show's elf agents and the place line from the title card, for the certificate page (names stay out of this repo).
  handle.agents = () => { let h = ''; try { h = fs.readFileSync(HF, 'utf8'); } catch (e) { return { agents: [], place: '' }; }
    const seen = new Set(), agents = []; for (const m of h.matchAll(/act:'agent:([^:']{1,40}):([a-z]{1,12}):(#[0-9a-fA-F]{6}):([^']{0,60})'/g)) { if (seen.has(m[1])) continue; seen.add(m[1]); agents.push({ name: m[1], kind: m[2], color: m[3], sub: m[4] }); }
    const pm = /A North Pole mission · ([^·<]{1,60})/.exec(h); return { agents, place: pm ? pm[1].trim() : '' }; };
  handle.manifest = () => { try { return JSON.parse(fs.readFileSync(MF, 'utf8')); } catch (e) { return null; } };
  handle.view = () => view();
  handle.backup = () => ({ html: HF, view: view(), abs: absOf, type: ext => TYPE[String(ext).toLowerCase()] || 'application/octet-stream' });
  return handle;
};
