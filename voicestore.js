// Voice Booth storage: every take a reader records is uploaded here as soon as it is made, so nothing is lost if a
// phone clears its storage. Files live on Render's persistent disk (DATA_DIR, default /var/data). Without a disk they
// go to a temporary folder that is wiped on every restart or deploy, and the admin page says so in red.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');

const MAX_BYTES = 4 * 1024 * 1024, MAX_READERS = 30;
const TYPES = { 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'video/mp4': 'm4a', 'video/webm': 'webm' };
const MIME = { m4a: 'audio/mp4', webm: 'audio/webm', ogg: 'audio/ogg' };

function pickDir(){
  const want = process.env.DATA_DIR || '/var/data';
  try { const d = path.join(want, 'voice-booth'); fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); const t = path.join(d, '.probe'); fs.writeFileSync(t, 'ok'); fs.unlinkSync(t); return { dir: d, persistent: true }; }
  catch (e) { const d = path.join(os.tmpdir(), 'voice-booth'); fs.mkdirSync(d, { recursive: true }); return { dir: d, persistent: false }; }
}
const STORE = pickDir();
console.log(`voice booth storage: ${STORE.dir} (${STORE.persistent ? 'PERMANENT disk' : 'TEMPORARY: add a Render disk'})`);

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(files){ // [{name, data:Buffer, mtime:Date}] -> Buffer (stored; audio is already compressed)
  const parts = [], central = []; let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), d = f.mtime || new Date(), crc = crc32(f.data);
    const dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(dt, 10); h.writeUInt16LE(dd, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(f.data.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(dt, 12); c.writeUInt16LE(dd, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(f.data.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, name, f.data); central.push(c, name); off += 30 + name.length + f.data.length;
  }
  const cs = central.reduce((s, b) => s + b.length, 0), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cs, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, ...central, e]);
}

const gdir = g => path.join(STORE.dir, g);
// file name: <LINE>__<readerId>.<ext>   e.g. G12__k3j9x8a2b1c4.m4a
function list(g){
  let names = []; try { names = fs.readdirSync(gdir(g)); } catch (e) {}
  return names.map(n => { const m = n.match(/^([A-Z]\d{1,2})__([a-z0-9]{8,24})\.(m4a|webm|ogg)$/); if (!m) return null; const st = fs.statSync(path.join(gdir(g), n)); return { id: m[1], cid: m[2], ext: m[3], file: n, size: st.size, mtime: st.mtime }; }).filter(Boolean);
}
const send = (res, code, body, type) => { res.writeHead(code, { 'content-type': type || 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Reader API: /rec/<token>/<group>/sync?c=  ·  /rec/<token>/<group>/take/<ID>?c=  (PUT / GET / DELETE)
function handleReader(req, res, u, group, lines){
  const sub = u.pathname.split('/').slice(4); const cid = u.searchParams.get('c') || '';
  if (!/^[a-z0-9]{8,24}$/.test(cid)) return send(res, 400, { error: 'bad reader id' });
  if (sub[0] === 'sync' && req.method === 'GET') {
    const all = list(group), mine = all.filter(f => f.cid === cid).map(f => f.id), others = {};
    for (const f of all) if (f.cid !== cid) (others[f.cid] = others[f.cid] || []).push(f.id);
    return send(res, 200, { persistent: STORE.persistent, mine, others });
  }
  if (sub[0] !== 'take' || !sub[1] || !Object.prototype.hasOwnProperty.call(lines, sub[1])) return send(res, 404, { error: 'not found' });
  const id = sub[1], src = u.searchParams.get('from') || cid;
  if (req.method === 'GET') {
    if (!/^[a-z0-9]{8,24}$/.test(src)) return send(res, 400, { error: 'bad reader id' });
    const f = list(group).find(x => x.id === id && x.cid === src); if (!f) return send(res, 404, { error: 'not found' });
    return send(res, 200, fs.readFileSync(path.join(gdir(group), f.file)), MIME[f.ext]);
  }
  if (req.method === 'DELETE') { for (const f of list(group)) if (f.id === id && f.cid === cid) fs.unlinkSync(path.join(gdir(group), f.file)); return send(res, 200, { ok: true }); }
  if (req.method === 'PUT') {
    const ext = TYPES[String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()];
    if (!ext) return send(res, 415, { error: 'audio only' });
    const all = list(group); if (!all.some(f => f.cid === cid) && new Set(all.map(f => f.cid)).size >= MAX_READERS) return send(res, 429, { error: 'too many readers' });
    const chunks = []; let n = 0, dead = false;
    req.on('data', c => { n += c.length; if (n > MAX_BYTES) { dead = true; send(res, 413, { error: 'too big' }); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (dead) return; const data = Buffer.concat(chunks); if (data.length < 500) return send(res, 400, { error: 'empty' });
      fs.mkdirSync(gdir(group), { recursive: true });
      for (const f of all) if (f.id === id && f.cid === cid) fs.unlinkSync(path.join(gdir(group), f.file));
      const tmp = path.join(gdir(group), `.${id}__${cid}.part`); fs.writeFileSync(tmp, data); fs.renameSync(tmp, path.join(gdir(group), `${id}__${cid}.${ext}`));
      send(res, 200, { ok: true, persistent: STORE.persistent });
    });
    return;
  }
  send(res, 405, { error: 'method' });
}

// Sean's private page: /admin/<adminToken>   ·  /admin/<adminToken>/<group>.zip   ·  /admin/<adminToken>/<group>-every-take.zip
function handleAdmin(req, res, u, REC, links){
  const sub = u.pathname.split('/').slice(3);
  const z = sub[0] && sub[0].match(/^([a-z]{1,12})(-every-take)?\.zip$/);
  if (z && REC[z[1]]) {
    const g = z[1], who = String(REC[g].who || 'voice').replace(/[^A-Za-z]/g, ''); let files = list(g);
    if (!z[2]) { const best = {}; for (const f of files) if (!best[f.id] || f.mtime > best[f.id].mtime) best[f.id] = f; files = Object.values(best); }
    files.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }) || a.mtime - b.mtime);
    const out = zip(files.map(f => ({ name: z[2] ? `${f.id}-${who}-${f.cid.slice(0, 4)}.${f.ext}` : `${f.id}-${who}.${f.ext}`, data: fs.readFileSync(path.join(gdir(g), f.file)), mtime: f.mtime })));
    res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${g}${z[2] || ''}-${files.length}-lines.zip"`, 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
    return res.end(out);
  }
  if (sub.length && sub[0] !== '') return send(res, 404, 'Not found', 'text/plain');
  // What the show will actually play: Media Studio's voices (ElevenLabs or a booth take), not just what was recorded here.
  const V = links.__voices || {}, inRec = new Set(), cls = id => { const v = V[id]; return v ? (v.status === 'approved' ? 'y' : 'e') : ''; };
  const how = ids => { const n = { el: 0, booth: 0, other: 0, ok: 0 }; for (const i of ids) { const v = V[i]; if (!v) continue; if (v.status === 'approved') n.ok++; if (v.fromBooth) n.booth++; else if (/elevenlabs/i.test(v.name || '')) n.el++; else n.other++; } return n; };
  const src = n => [n.el && `${n.el} ElevenLabs`, n.booth && `${n.booth} from the booth`, n.other && `${n.other} uploaded`].filter(Boolean).join(' · ');
  const rows = Object.entries(REC).map(([g, G]) => {
    const files = list(g), ids = Object.keys(G.lines), got = new Set(files.map(f => f.id)), readers = new Set(files.map(f => f.cid)).size;
    ids.forEach(i => inRec.add(i)); const inShow = ids.filter(i => V[i]).length, n = how(ids), wait = inShow - n.ok;
    const last = files.reduce((m, f) => f.mtime > m ? f.mtime : m, new Date(0));
    return `<section><h2>${esc(G.title)}</h2><p><b>${inShow} of ${ids.length}</b> lines in the show${inShow ? ` (${esc(src(n))})` : ''}${wait ? ` · <b>${wait}</b> to check and ✓ in Media Studio` : inShow ? ' · all approved' : ''}</p>
      <div class="ids">${ids.map(i => `<span class="${cls(i)}${got.has(i) ? ' r' : ''}">${esc(i)}</span>`).join('')}</div>
      <p class="sub">Voice Booth: ${got.size} of ${ids.length} recorded by phone${readers ? ` · ${readers} phone${readers === 1 ? '' : 's'}` : ''}${got.size ? ` · last take ${esc(last.toUTCString())}` : ''}. The show uses the voice chosen in Media Studio; booth takes stay here as a spare.</p>
      <p><a class="btn" href="${esc(g)}.zip">Download ${esc(g)} zip (newest take of each line)</a> <a href="${esc(g)}-every-take.zip">every take from every phone</a></p>
      <p class="link">Reader link: <code>${esc(links[g])}</code></p>
      <p><button class="btn sm" data-link="${esc(links[g])}" data-act="copy">Copy link</button> <button class="btn sm" data-link="${esc(links[g])}" data-act="send">Send to a reader…</button> <span class="done"></span></p></section>`;
  }).join('') + (() => { const ids = Object.keys(V).filter(i => !inRec.has(i)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })); if (!ids.length) return '';
    const n = how(ids), wait = ids.length - n.ok;
    return `<section><h2>More show lines</h2><p><b>${ids.length}</b> more lines in the show that are not in the booth (${esc(src(n))})${wait ? ` · <b>${wait}</b> to check and ✓ in Media Studio` : ' · all approved'}</p>
      <div class="ids">${ids.map(i => `<span class="${cls(i)}">${esc(i)}</span>`).join('')}</div></section>`; })();
  send(res, 200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>North Pole HQ</title>
<style>body{font:16px/1.45 system-ui,sans-serif;background:#0a0f30;color:#eef2ff;margin:0;padding:20px;max-width:760px;margin:auto}h1{margin:0 0 6px}h2{margin:0 0 4px;color:#ffcc4d}section{background:rgba(255,255,255,.07);border-radius:16px;padding:16px;margin:14px 0}.ids{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0}.ids span{font:700 12px system-ui;padding:3px 6px;border-radius:6px;background:rgba(255,255,255,.1);color:#a9b2d8}.ids span.y{background:#1f9d55;color:#fff}.ids span.r{box-shadow:inset 0 -3px 0 #8f7bff}.sub{color:#a9b2d8;font-size:14px}.legend{color:#a9b2d8;font-size:14px;display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center}.legend .ids{display:inline-flex;margin:0 4px 0 0}a{color:#3ef0a8}.btn{display:inline-block;background:#ffcc4d;color:#241800;padding:8px 14px;border-radius:10px;font-weight:800;text-decoration:none}.warn{background:#5a1422;padding:12px 14px;border-radius:12px;font-weight:700}.ok{background:#123f2a;padding:12px 14px;border-radius:12px}code{word-break:break-all;font-size:13px}.link{color:#a9b2d8;font-size:14px}button.btn{border:0;font:800 15px system-ui;cursor:pointer}.btn.sm{background:#3ef0a8;color:#04261a;margin:2px 4px 2px 0}.done{color:#3ef0a8;font-weight:700}.dbar{display:flex;height:14px;border-radius:7px;background:#1a2366;overflow:hidden;margin:8px 0}.dbar i{display:block;height:100%;min-width:2px}.dleg{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:13px;font-weight:700;color:#a9b2d8}.dleg span{display:inline-flex;align-items:center;gap:6px}.dleg i{width:10px;height:10px;border-radius:3px;display:inline-block}details summary{cursor:pointer;font-weight:800;color:#3ef0a8;margin:6px 0}.dfl{margin:6px 0;padding-left:18px;display:grid;gap:4px;font-size:14px}.dfl span{color:#a9b2d8}.tip{background:rgba(255,204,77,.12);border:1px solid rgba(255,204,77,.4);padding:10px 14px;border-radius:12px;font-size:15px}.steps{padding-left:20px;margin:8px 0}.steps li{margin:5px 0}.board{border:2px solid rgba(255,204,77,.45)}.bcount{font-weight:800;font-size:18px;margin:4px 0 10px}.bcount .late{color:#ff8a8a}.ball{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 12px}.ball .bbar{flex:1 1 180px;margin:0}.bbar{height:10px;border-radius:6px;background:rgba(255,255,255,.12);overflow:hidden;margin:6px 0}.bbar.big{height:16px}.bbar i{display:block;height:100%;background:linear-gradient(90deg,#ffcc4d,#3ef0a8);border-radius:6px}.brow{background:rgba(255,255,255,.05);border-radius:12px;padding:10px 12px;margin:8px 0}.brow.bdone{opacity:.75}.brow.bdone .bbar i{background:#3ef0a8}.bhead{display:flex;justify-content:space-between;gap:8px;align-items:baseline}.bnum{font-weight:800;white-space:nowrap}.bdone .bnum{color:#3ef0a8}.bdet{margin:2px 0;color:#a9b2d8;font-size:14px}.brow details{margin:4px 0}.brow summary{cursor:pointer;color:#ffcc4d;font-weight:700;font-size:14px}.ids span.m{background:#5a1422;color:#ffd6dc}.ids span.e{background:#4a3a0c;color:#ffe9a8}.bact{margin:6px 0 0}.bopen{color:#3ef0a8;font-weight:700;margin-left:4px}.bact .done{display:block;font-size:14px;margin-top:4px}</style>
<h1>North Pole HQ</h1><p class="tip">⭐ <b>Bookmark this page</b> (or Share → Add to Home Screen on your phone). It's your one place for the show and every reader link. Keep it private: don't send this page's address to anyone.</p><p><a class="btn" href="show/">▶ Open the show</a> <span style="color:#a9b2d8">(on the laptop, in Chrome)</span></p><p><a class="btn" href="certs/">🎖️ Honorary Elf certificates</a> <span style="color:#a9b2d8">(add each kid’s photo, then print, before the 28th)</span></p><p><a class="btn" href="remote/">📱 Phone remote</a> <span style="color:#a9b2d8">(on your phone: Next, Back and what Gary says next, so you can run the show from the couch)</span></p>${links.__boardFn ? links.__boardFn(links) : ''}${links.__photos ? `<section><h2>📅 Date your photos</h2><p>Old family photos with a year box under each one. ${links.__photos.n ? `<b>${links.__photos.dated} of ${links.__photos.n}</b> have a year${links.__photos.toConfirm ? ` · ${links.__photos.toConfirm} for you to check` : ''}.` : 'No photos yet.'} Send the best one for each decade straight into the show.</p><p><a class="btn" href="photos/">📅 Open Date your photos</a></p></section>` : ''}${links.__disk && links.__disk.total ? (() => { const k = links.__disk, M = n => n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : Math.max(n ? 1 : 0, Math.round(n / 1048576)) + ' MB';
  const segs = [['Album', k.parts.album, '#ffcc4d'], ['Show media & voices', k.parts.show, '#3ef0a8'], ['Voice Booth', k.parts.booth, '#8f7bff'], ['Wanaka drop box', k.parts.drop || 0, '#4fb3ff'], ['System', k.parts.other, '#5d6699']];
  const pct = Math.round(k.used / k.total * 100);
  return `<section><h2>💾 Server storage</h2><p><b>${M(k.used)} of ${M(k.total)} used</b> · ${M(k.free)} free</p>
  <div class="dbar">${segs.filter(x => x[1] > 0).map(([n, v, c]) => `<i style="width:${(v / k.total * 100).toFixed(2)}%;background:${c}" title="${n}: ${M(v)}"></i>`).join('')}</div>
  <div class="dleg">${segs.map(([n, v, c]) => `<span><i style="background:${c}"></i>${n} ${M(v)}</span>`).join('')}</div>
  ${k.free < 200 * 1048576 ? '<p class="warn">Almost full. Make the disk bigger in Render (your service → Disks). Nothing saved is lost.</p>' : pct > 70 ? '<p class="warn" style="background:#4a3a0c">Getting full. A bigger disk in Render fixes it.</p>' : ''}</section>`; })() : ''}${links.__backup ? (() => { const B = links.__backup, c = B.counts, M = n => n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : Math.max(1, Math.round(n / 1048576)) + ' MB';
  const st = !B.last ? '<p class="warn" style="background:#4a3a0c">No backup yet.</p>' : B.since ? `<p class="warn" style="background:#4a3a0c">Last backup <time data-t="${B.last.at}"></time>. <b>${B.since} new file${B.since > 1 ? 's' : ''}</b> since then: time for a fresh one.</p>` : `<p class="ok">✓ Backed up <time data-t="${B.last.at}"></time>. Nothing new since.</p>`;
  return `<section><h2>🛟 Back up everything</h2>${st}
  <p>One zip of the whole North Pole, about <b>${M(B.fullBytes)}</b>: the show that runs with no internet (${c.media} photos &amp; videos, ${c.voices} voice lines), ${c.booth} Voice Booth take${c.booth === 1 ? '' : 's'}, ${c.drop} Wanaka file${c.drop === 1 ? '' : 's'}, ${c.keep} in the keepsake album, and every answer and setting.</p>
  ${B.missingShow ? '<p class="warn">The show page is not on the server yet, so the zip has no show in it.</p>' : ''}
  <p><a class="btn" href="backup.zip" download>⬇ Back up everything (${M(B.fullBytes)})</a></p>
  <p><a class="btn sm" href="backup.zip?part=show" download>⬇ Just the show, for the USB stick (${M(B.showBytes)})</a>${B.lastShow ? ` <span style="color:#a9b2d8">last saved <time data-t="${B.lastShow.at}"></time></span>` : ''}</p>
  <ul class="steps"><li><b>When:</b> once the Wanaka videos and voice lines are in (about Dec 21), and a last one on Dec 27.</li><li><b>Then:</b> unzip it (Windows: right-click → Extract All). Copy the folder <i>1 The show (no internet)</i> to a USB stick.</li><li><b>On the night, if the internet is slow:</b> open <i>Operation-Save-Christmas.html</i> from that folder in Chrome. Everything plays from the laptop; only the Wanaka call needs internet.</li></ul>
  <p class="tip" style="margin:0">Big downloads take a few minutes on home internet. Your browser shows the progress in its downloads list.</p></section>`; })() : ''}${links.__drop && links.__dropSum && links.__dropSum.items.length ? (() => { const D = links.__dropSum; const got = D.items.filter(i => i.n).length;
  return `<section><h2>📥 Wanaka drop box</h2><p>Their private page for sending videos and photos straight here. Everything lands in the show's Media Studio by itself, ready for you to check. <b>${got} of ${D.items.length}</b> items have something${D.waiting ? ` · ${D.waiting} upload${D.waiting > 1 ? 's' : ''} part-way` : ''}${D.last ? ` · last one ${esc(new Date(D.last).toUTCString().slice(0, 22))} UTC` : ''}.</p>
  <div class="ids">${D.items.map(i => `<span class="${i.n ? 'y' : ''}">${esc(i.title)}${i.n > 1 ? ` ×${i.n}` : ''}</span>`).join('')}</div>
  ${D.files_list.length ? `<details><summary>${D.files ? D.files + ' file' + (D.files > 1 ? 's' : '') + ' received' : ''}: see and download</summary><ul class="dfl">${D.files_list.map(f => `<li><a href="drop/f/${esc(f.id)}?dl=1">${esc(f.name)}</a> <span>${esc(f.item)} · ${(f.size / 1048576).toFixed(1)} MB</span></li>`).join('')}</ul><p><a class="btn" href="drop/all.zip">Download everything (zip)</a></p></details>` : ''}
  <p class="link">Drop box link: <code>${esc(links.__drop)}</code></p>
  <p><button class="btn sm" data-link="${esc(links.__drop)}" data-act="copy">Copy link</button> <button class="btn sm" data-link="${esc(links.__drop)}" data-act="dshare">Send to Wanaka…</button> <span class="done"></span></p></section>`; })() : ''}${links.__keep ? `<section><h2>📸 Take tonight home</h2><p>The keepsake album the family opens from the QR code at the end of the show: photos, videos, the Family Awards. Anyone with the family link can look and save copies; only you can add or delete. <b>${links.__keepN}</b> in the album now.</p>
<p><a class="btn" href="keep/">＋ Add photos and videos</a></p><p class="link">Family link: <code>${esc(links.__keep)}</code></p>
<p><button class="btn sm" data-link="${esc(links.__keep)}" data-act="copy">Copy link</button> <button class="btn sm" data-link="${esc(links.__keep)}" data-act="share">Send to the family…</button> <span class="done"></span></p></section>` : ''}<h2 style="margin-top:18px">🎙️ Voice lines &amp; Voice Booth</h2>${STORE.persistent ? '<p class="ok">Storage: permanent disk. Takes survive restarts and updates.</p>' : '<p class="warn">Storage: TEMPORARY. Takes are wiped whenever the server restarts. Add a disk in Render (Settings → Disks, mount path /var/data).</p>'}
<p class="legend"><span class="ids"><span class="y">G1</span></span> in the show and approved <span class="ids"><span class="e">G1</span></span> in the show, check it in Media Studio <span class="ids"><span>G1</span></span> no voice yet <span class="ids"><span class="r">G1</span></span> also recorded by phone</p>${rows}<script>
var DMSG="Hi! Here is your private page for sending the Wanaka videos and photos straight to the North Pole. Open it on the phone that has the videos, on Wi-Fi, and keep it open while it sends. If the internet drops it carries on by itself. Please send everything by Sunday, December 20. Thank you! \\u{1F384}\\n\\n";
var KMSG="Merry Christmas! Here are the photos and videos from Operation Save Christmas. Look, play and save your favourites \\u{1F384}\\n\\n";
var MSG="Hi! Here's your page for recording your lines for the Christmas show. Open it on your phone or computer, allow the microphone, and read each line. It saves as you go. Please finish by Sunday, December 20. Thank you! \\u{1F384}\\n\\n";
(function(){var c=document.querySelector('.bcount');if(!c)return;var now=new Date(),due=new Date(+c.dataset.due-1),sh=new Date(+c.dataset.show);function day0(d){return new Date(d.getFullYear(),d.getMonth(),d.getDate());}function days(t){return Math.round((day0(t)-day0(now))/864e5);}function n(k){return k+(k===1?' day':' days');}var ds=days(sh),dd=days(due);var a=ds<0?'The show has happened. Merry Christmas!':ds===0?'🎄 Today is show day!':ds===1?'The show is tomorrow!':n(ds)+' to the show';var b=dd>0?n(dd)+' to the Dec 20 deadline':dd===0?'<span class="late">The deadline is today</span>':'<span class="late">Deadline passed '+(dd===-1?'yesterday':n(-dd)+' ago')+'</span>';c.innerHTML='⏳ '+(ds>0&&dd>-4?b+' · ':'')+a;})();
document.querySelectorAll('time[data-t]').forEach(function(t){var d=new Date(+t.dataset.t);t.textContent=d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'})+' at '+d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});});
function copyText(t){if(navigator.clipboard&&window.isSecureContext)return navigator.clipboard.writeText(t);var a=document.createElement('textarea');a.value=t;a.setAttribute('readonly','');a.style.position='fixed';a.style.opacity='0';document.body.appendChild(a);a.select();a.setSelectionRange(0,t.length);var ok=document.execCommand('copy');a.remove();return ok?Promise.resolve():Promise.reject();}
document.addEventListener('click',function(e){var b=e.target.closest('button[data-link]');if(!b)return;var link=b.dataset.link,out=b.parentNode.querySelector('.done');function say(t){out.textContent=t;clearTimeout(b._t);b._t=setTimeout(function(){out.textContent='';},4000);}
if(b.dataset.act==='msg'){var m=b.dataset.text;if(navigator.share){navigator.share({text:m}).catch(function(){});return;}return copyText(m).then(function(){say('Reminder copied. Paste it into a text or email.');},function(){prompt('Copy this:',m);});}
if(b.dataset.act==='send'&&navigator.share){navigator.share({text:MSG+link}).catch(function(){});return;}
if(b.dataset.act==='dshare'||b.dataset.act==='share'){var t=(b.dataset.act==='dshare'?DMSG:KMSG)+link;if(navigator.share){navigator.share({text:t}).catch(function(){});return;}return copyText(t).then(function(){say('Message and link copied. Paste it into a text or email.');},function(){prompt('Copy this:',t);});}
copyText(b.dataset.act==='send'?MSG+link:link).then(function(){say(b.dataset.act==='send'?'Message and link copied. Paste it into a text or email.':'Copied!');},function(){prompt('Copy this:',link);});});
</script>`, 'text/html; charset=utf-8');
}

module.exports = { handleReader, handleAdmin, STORE, list };
