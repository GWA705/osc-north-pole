// "Back up everything": one zip of the whole North Pole, made on the fly and streamed straight to Sean's computer.
//   /admin/<token>/backup.zip            everything: the no-internet show, Voice Booth takes, drop box, album, settings
//   /admin/<token>/backup.zip?part=show  just the no-internet show (for the USB stick on the night)
// Nothing is copied on the server: files are read from the disk as the download goes. Files are stored (photos,
// videos and audio are already compressed), the CRC is worked out on the way through and goes in a data descriptor,
// and the total size is known up front so the browser shows a proper progress bar. ZIP64 kicks in past 4 GB.
'use strict';
const fs = require('fs'), path = require('path');

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
const crcUpd = (c, b) => { for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return c; };
const LIMIT = +process.env.ZIP64_AT || 0xFFFFFFFF; // lowered only in tests, to exercise the ZIP64 path with small files
// Safe on Windows, macOS and Linux: no : * ? " < > | / \ and nothing odd.
const clean = (s, n) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 .,'()&+_-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, n || 60).trim();
const J = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16));
const TZ = process.env.SHOW_TZ || 'America/Toronto'; // dates in file names are the show runner's own dates, not the server's
const day = d => { try { return new Date(d).toLocaleDateString('en-CA', { timeZone: TZ }); } catch (e) { return new Date(d).toISOString().slice(0, 10); } };

module.exports = function makeBackup({ SHOW, VS, REC, DROP, KEEP, PHOTOS, dataDir }){
  const LOG = path.join(dataDir, 'backup.json');
  const readLog = () => { try { return JSON.parse(fs.readFileSync(LOG, 'utf8')); } catch (e) { return { full: null, show: null }; } };
  const stat = abs => { try { const s = fs.statSync(abs); return s.isFile() ? s : null; } catch (e) { return null; } };

  // The no-internet show: the show page with the voices built in (the voice effects need them inside the file), and
  // the photos and videos beside it in show-media/ (so the file stays small enough for Chrome however big the videos).
  function showPart(dir, withHtml, family){
    const B = SHOW.backup(), out = [], hs = stat(B.html); if (!hs) return { entries: out, missing: true };
    const media = {}, voices = {}, names = new Set();
    for (const [id, m] of Object.entries(B.view.media || {})) {
      const abs = B.abs(m.file), s = abs && stat(abs); if (!s) continue;
      const ext = String(m.file).split('.').pop().toLowerCase(); let fn = clean(id.replace(/:/g, '_'), 40) || 'item'; while (names.has(fn + '.' + ext)) fn += '_'; names.add(fn + '.' + ext);
      const meta = { ...m }; delete meta.src; delete meta.asset; meta.dataUrl = 'show-media/' + fn + '.' + ext;
      media[id] = meta; out.push({ name: `${dir}/show-media/${fn}.${ext}`, abs, size: s.size, mtime: s.mtime });
    }
    let voiceBytes = 0;
    for (const [id, m] of Object.entries(B.view.voices || {})) {
      const abs = B.abs(m.file), s = abs && stat(abs); if (!s) continue;
      voices[id] = { m, abs, type: B.type(String(m.file).split('.').pop()) }; voiceBytes += s.size;
    }
    const build = () => { // only made when the zip is actually downloaded (reads every voice file)
      let src = fs.readFileSync(B.html, 'utf8');
      if (family) src = src.replace(/(const PHONE_CFG = \{"url": "[^"]*", "key": ")[^"]*"/, '$1"'); // the family copy can't run the phone game
      if (family && /const PHONE_CFG = \{[^\n]*?"key": "[^"]+"/.test(src)) throw new Error('show key not removed');
      const at = src.indexOf('<script id="osc-main">'); if (at < 0) throw new Error('show page has no osc-main');
      const parts = ['<script id="osc-offline">window.__OSC_OFFLINE={"made":', J(new Date().toISOString()), ',"folder":true,"cfg":', J(B.view.cfg || {}), ',"media":', J(media), ',"voices":{'];
      let first = true;
      for (const [id, v] of Object.entries(voices)) { const meta = { ...v.m }; delete meta.src; delete meta.asset; meta.dataUrl = 'data:' + v.type + ';base64,' + fs.readFileSync(v.abs).toString('base64'); parts.push((first ? '' : ',') + J(id) + ':' + J(meta)); first = false; }
      parts.push('}};</' + 'script>\n');
      return Buffer.from(src.slice(0, at) + parts.join('') + src.slice(at), 'utf8');
    };
    if (withHtml) out.unshift({ name: `${dir}/Operation-Save-Christmas.html`, build, size: hs.size + Math.ceil(voiceBytes * 4 / 3) + 2048 * (Object.keys(voices).length + Object.keys(media).length) + 4096, estimate: true, mtime: new Date() });
    return { entries: out, media: Object.keys(media).length, voices: Object.keys(voices).length };
  }

  function entries(part, now){
    if (part === 'family') { // the family's copy, from the Take tonight home page: the show and the album, nothing private
      const top = 'Operation-Save-Christmas-2026', E = [];
      const S = showPart(`${top}/The show`, true, true); E.push(...S.entries);
      let keep = 0;
      for (const m of KEEP.files()) { const s = stat(m.abs); if (!s) continue; const n = String(++keep).padStart(3, '0');
        E.push({ name: `${top}/Photos and videos/${n}-${clean(m.caption, 50) || (m.kind === 'video' ? 'video' : 'photo')}.${m.ext}`, abs: m.abs, size: s.size, mtime: s.mtime }); }
      E.push(buf(`${top}/READ ME FIRST.txt`, ['Operation Save Christmas, 2026', '', 'FIRST: unzip it. On Windows right-click the zip and choose "Extract All". On a Mac double-click it.', '',
        'The show: open the "The show" folder and double-click Operation-Save-Christmas.html (Chrome works best).',
        `   Press Start the show, then the arrow keys or Next to step through it. ${S.voices || 0} voice lines are built in;`,
        `   the ${S.media || 0} photos and videos are in show-media. Keep the file and that folder together.`, '',
        `Photos and videos: ${keep} from the night, in album order.`, '', 'Merry Christmas!'].join('\r\n'), now));
      return { top, E, counts: { show: S, keep } };
    }
    const top = `North-Pole-backup-${day(now)}`, E = [], counts = {};
    const S = showPart(`${top}/1 The show (no internet)`, true); E.push(...S.entries); counts.show = S;
    if (part === 'show') { E.push(readme(top, 'show', S)); return { top, E, counts }; }
    // Voice Booth: the newest take of every line, and every earlier take in a folder of its own
    let booth = 0;
    for (const [g, G] of Object.entries(REC)) {
      const who = clean(G.who || g, 30) || g, all = VS.list(g).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }) || b.mtime - a.mtime), seen = new Set();
      for (const f of all) {
        const abs = path.join(VS.STORE.dir, g, f.file), s = stat(abs); if (!s) continue;
        const newest = !seen.has(f.id); seen.add(f.id);
        E.push({ name: newest ? `${top}/2 Voice Booth recordings/${who}/${f.id}-${who}.${f.ext}` : `${top}/2 Voice Booth recordings/${who}/earlier takes/${f.id}-${who}-${f.cid.slice(0, 4)}-${day(f.mtime)}.${f.ext}`, abs, size: s.size, mtime: s.mtime }); booth++;
      }
    }
    counts.booth = booth;
    // Wanaka drop box, a folder per video, in the order they arrived
    let drop = 0; const used = new Set();
    for (const f of DROP.files()) {
      const s = stat(f.abs); if (!s) continue; const folder = clean(f.item, 50) || 'Other';
      let base = String(++drop).padStart(2, '0') + '-' + (clean(f.name.replace(/\.[^.]+$/, ''), 50) || 'file'); while (used.has(folder + '/' + base)) base += '_'; used.add(folder + '/' + base);
      E.push({ name: `${top}/3 Wanaka drop box/${folder}/${base}.${f.ext}`, abs: f.abs, size: s.size, mtime: s.mtime });
    }
    counts.drop = drop;
    // Keepsake album, in album order, named by caption, plus a list of the captions
    let keep = 0; const caps = [];
    for (const m of KEEP.files()) {
      const s = stat(m.abs); if (!s) continue; const n = String(++keep).padStart(3, '0');
      const fn = `${n}-${clean(m.caption, 50) || (m.kind === 'video' ? 'video' : 'photo')}.${m.ext}`;
      E.push({ name: `${top}/4 Keepsake album/${fn}`, abs: m.abs, size: s.size, mtime: s.mtime }); caps.push(`${fn}${m.caption ? '  ' + m.caption : ''}`);
    }
    counts.keep = keep;
    if (caps.length) E.push(buf(`${top}/4 Keepsake album/captions.txt`, caps.join('\r\n') + '\r\n', now));
    // Old family photos from the "Date your photos" page, named by year so they sort in order
    let old = 0; const seenP = new Set();
    for (const p of (PHOTOS ? PHOTOS.files() : [])) { const s = stat(p.abs); if (!s) continue; old++;
      let fn = `${p.year ? p.year + (p.approx ? ' (about)' : '') : 'No year yet'} - ${clean(p.note, 40) || clean(p.name, 40) || 'photo'}`; while (seenP.has(fn)) fn += '_'; seenP.add(fn);
      E.push({ name: `${top}/6 Old family photos/${fn}.${p.ext}`, abs: p.abs, size: s.size, mtime: s.mtime }); }
    counts.old = old;
    // Settings, so everything can be put back on a new server if it ever had to be
    const B = SHOW.backup();
    E.push(buf(`${top}/5 Settings (for restoring)/show-settings.json`, JSON.stringify({ cfg: B.view.cfg, media: B.view.media, voices: B.view.voices }, null, 1), now));
    E.push(buf(`${top}/5 Settings (for restoring)/drop-box-page.json`, JSON.stringify(DROP.conf(), null, 1), now));
    E.push(buf(`${top}/5 Settings (for restoring)/album-page.json`, JSON.stringify(KEEP.backupMeta(), null, 1), now));
    E.push(readme(top, 'full', S, counts));
    return { top, E, counts };
  }
  function buf(name, text, mtime){ const b = Buffer.from(text, 'utf8'); return { name, data: b, size: b.length, mtime: mtime || new Date() }; }
  function readme(top, part, S, c){
    const L = [`North Pole backup, made ${(() => { try { return new Date().toLocaleString('en-CA', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' }) + ' (Ontario time)'; } catch (e) { return new Date().toUTCString(); } })()}`, '',
      'FIRST: unzip it. On Windows right-click the zip and choose "Extract All". On a Mac double-click it.',
      'The show will not find its photos and videos if you open it from inside the zip.', '',
      '1 The show (no internet)',
      S.missing ? '   (The show page was not on the server when this was made.)' : `   Double-click Operation-Save-Christmas.html and open it in Chrome. ${S.voices} voice lines are built into the file;`,
      S.missing ? '' : `   ${S.media} photos and videos are in the show-media folder. Keep the file and the folder together, and copy`,
      S.missing ? '' : '   the whole "1 The show (no internet)" folder to the USB stick. No internet needed, except for the Wanaka call.', ''];
    if (part === 'full') L.push(
      `2 Voice Booth recordings: ${c.booth} takes. The newest take of each line, earlier takes in "earlier takes".`,
      `3 Wanaka drop box: ${c.drop} files, a folder for each video, as they were sent.`,
      `4 Keepsake album: ${c.keep} photos and videos, in album order. captions.txt lists the captions.`,
      '5 Settings (for restoring): the answers, hiding spots, voice settings and page text, in case the',
      '   server ever had to be set up again. You do not need to open these.',
      `6 Old family photos: ${c.old || 0} photos from the Date your photos page, named by year.`, '');
    return buf(`${top}/READ ME FIRST.txt`, L.join('\r\n'), new Date());
  }

  // ---------- the zip, streamed ----------
  function dos(d){ d = new Date(d); if (d.getFullYear() < 1980) d = new Date(1980, 0, 1); return { t: ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, d: (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF }; }
  function plan(E){ // works out every offset before a byte is sent, so Content-Length is exact
    let off = 0, n64 = 0;
    for (const e of E) { e.nameB = Buffer.from(e.name, 'utf8'); e.off = off; e.z64 = off >= LIMIT; if (e.z64) n64++; off += 30 + e.nameB.length + e.size + 16; }
    const cdOff = off, cdSize = E.reduce((s, e) => s + 46 + e.nameB.length + (e.z64 ? 12 : 0), 0);
    const z64end = cdOff >= LIMIT || cdOff + cdSize >= LIMIT || E.length >= 0xFFFF;
    return { cdOff, cdSize, z64end, total: cdOff + cdSize + (z64end ? 56 + 20 : 0) + 22 };
  }
  function send(req, res, part, fname, noLog){
    const now = new Date(); let ent;
    try { ent = entries(part, now); } catch (e) { console.error('backup', e); res.writeHead(500, { 'content-type': 'text/plain' }); return res.end('Could not make the backup: ' + e.message); }
    const E = ent.E;
    try { for (const e of E) if (e.build) { e.data = e.build(); e.size = e.data.length; delete e.estimate; } }
    catch (e) { console.error('backup', e); res.writeHead(500, { 'content-type': 'text/plain' }); return res.end('Could not make the show file: ' + e.message); }
    const P = plan(E);
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': P.total, 'content-disposition': `attachment; filename="${fname(ent.top)}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' });
    if (req.method === 'HEAD') return res.end();
    let i = 0, gone = false, sent = 0; res.on('close', () => { if (!res.writableFinished) gone = true; });
    const w = b => { sent += b.length; return res.write(b); };
    const next = () => {
      if (gone) return;
      if (i >= E.length) return finish();
      const e = E[i++], t = dos(e.mtime), h = Buffer.alloc(30);
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0808, 6); h.writeUInt16LE(t.t, 10); h.writeUInt16LE(t.d, 12); h.writeUInt16LE(e.nameB.length, 26);
      w(h); w(e.nameB);
      const done = (crc, n) => {
        if (n !== e.size) { console.error('backup: size changed', e.name, n, e.size); return res.destroy(); } // a file changed under us: stop rather than send a broken zip
        e.crc = (crc ^ 0xFFFFFFFF) >>> 0; const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(e.crc, 4); dd.writeUInt32LE(n, 8); dd.writeUInt32LE(n, 12);
        if (w(dd)) setImmediate(next); else res.once('drain', next);
      };
      if (e.data) { const c = crcUpd(0xFFFFFFFF, e.data); if (w(e.data)) done(c, e.data.length); else res.once('drain', () => done(c, e.data.length)); return; }
      let crc = 0xFFFFFFFF, n = 0; const st = fs.createReadStream(e.abs, { highWaterMark: 1 << 20 });
      st.on('data', b => { if (gone) return st.destroy(); crc = crcUpd(crc, b); n += b.length; if (!w(b)) { st.pause(); res.once('drain', () => st.resume()); } });
      st.on('error', err => { console.error('backup read', e.name, err.message); res.destroy(); });
      st.on('end', () => done(crc, n));
    };
    const finish = () => {
      const cd = [];
      for (const e of E) {
        const t = dos(e.mtime), c = Buffer.alloc(46 + (e.z64 ? 12 : 0));
        c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(e.z64 ? 45 : 20, 4); c.writeUInt16LE(e.z64 ? 45 : 20, 6); c.writeUInt16LE(0x0808, 8); c.writeUInt16LE(t.t, 12); c.writeUInt16LE(t.d, 14);
        c.writeUInt32LE(e.crc, 16); c.writeUInt32LE(e.size, 20); c.writeUInt32LE(e.size, 24); c.writeUInt16LE(e.nameB.length, 28); c.writeUInt16LE(e.z64 ? 12 : 0, 30);
        c.writeUInt32LE(e.z64 ? 0xFFFFFFFF : e.off, 42);
        if (e.z64) { c.writeUInt16LE(0x0001, 46); c.writeUInt16LE(8, 48); c.writeBigUInt64LE(BigInt(e.off), 50); }
        cd.push(c.subarray(0, 46), e.nameB); if (e.z64) cd.push(c.subarray(46));
      }
      const tail = [];
      if (P.z64end) {
        const z = Buffer.alloc(56); z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4); z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14);
        z.writeBigUInt64LE(BigInt(E.length), 24); z.writeBigUInt64LE(BigInt(E.length), 32); z.writeBigUInt64LE(BigInt(P.cdSize), 40); z.writeBigUInt64LE(BigInt(P.cdOff), 48);
        const l = Buffer.alloc(20); l.writeUInt32LE(0x07064b50, 0); l.writeBigUInt64LE(BigInt(P.cdOff + P.cdSize), 8); l.writeUInt32LE(1, 16); tail.push(z, l);
      }
      const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(Math.min(E.length, 0xFFFF), 8); end.writeUInt16LE(Math.min(E.length, 0xFFFF), 10);
      end.writeUInt32LE(P.z64end ? 0xFFFFFFFF : P.cdSize, 12); end.writeUInt32LE(P.z64end ? 0xFFFFFFFF : P.cdOff, 16); tail.push(end);
      for (const b of [...cd, ...tail]) w(b);
      if (sent !== P.total) console.error('backup: sent', sent, 'planned', P.total);
      res.end(() => { if (gone || noLog) return; const L = readLog(); L[part === 'show' ? 'show' : 'full'] = { at: Date.now(), bytes: P.total, files: E.length };
        try { const t = LOG + '.tmp'; fs.writeFileSync(t, JSON.stringify(L)); fs.renameSync(t, LOG); } catch (e) {} });
    };
    next();
  }

  // For the HQ page: what a backup would hold now, and what has arrived since the last one.
  function summary(){
    try {
      const now = new Date(), full = entries('full', now), show = entries('show', now), L = readLog();
      const size = E => E.reduce((s, e) => s + e.size, 0);
      const since = L.full ? new Set(full.E.filter(e => e.abs && +e.mtime > L.full.at).map(e => e.size + ':' + (+e.mtime))).size : null; // a drop box video in the show too counts once
      return { fullBytes: size(full.E), showBytes: size(show.E), counts: { media: full.counts.show.media || 0, voices: full.counts.show.voices || 0, booth: full.counts.booth, drop: full.counts.drop, keep: full.counts.keep }, missingShow: !!full.counts.show.missing, last: L.full, lastShow: L.show, since };
    } catch (e) { console.error('backup summary', e); return null; }
  }

  function family(req, res){ return send(req, res, 'family', top => `${top}.zip`, true); }
  function handle(req, res, u){
    const part = u.searchParams.get('part') === 'show' ? 'show' : 'full';
    return send(req, res, part, top => part === 'show' ? `Operation-Save-Christmas-show-for-USB-${top.slice(-10)}.zip` : `${top}.zip`, u.searchParams.get('check') === '1'); // check=1: a test download that does not count as a backup
  }
  return { handle, family, summary };
};
