// "Date your photos": the host's private page for old family photos (/admin/<token>/photos/). Each photo gets a year
// (typed by the host, read from the camera's printed date, or matched to another photo from the same night), an
// optional note, and can be sent straight into the show's "Decades of Christmas Eves" slots with the year as caption.
// Files live on the persistent disk (DATA_DIR/photos). Nothing personal is in this file.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const MAX = 25 * 1048576;
const DEC = ['Where it all began', 'The 1980s', 'The 1990s', 'The 2000s', 'The 2010s', 'The 2020s'];
const slotFor = y => !y ? null : y < 1980 ? 'dec0' : y >= 2020 ? 'dec5' : 'dec' + (Math.floor((y - 1980) / 10) + 1);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

module.exports = function makePhotos({ SHOW, dataDir }){
  const ROOT = path.join(dataDir, 'photos'), FILES = path.join(ROOT, 'files'), DB = path.join(ROOT, 'items.json');
  fs.mkdirSync(FILES, { recursive: true });
  let items = []; try { items = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch (e) {}
  const save = () => { const t = DB + '.tmp'; fs.writeFileSync(t, JSON.stringify(items)); fs.renameSync(t, DB); };
  const H = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' };
  const json = (res, c, o) => { res.writeHead(c, { ...H, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  const body = (req, cap) => new Promise((ok, no) => { const ch = []; let n = 0; req.on('data', d => { n += d.length; if (n > cap) { no(new Error('too big')); req.destroy(); } else ch.push(d); }); req.on('end', () => ok(Buffer.concat(ch))); req.on('error', no); });
  const txt = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
  const yearOk = y => y === null || (Number.isInteger(y) && y >= 1900 && y <= 2030);
  const inShow = () => { const m = SHOW.view().media || {}, o = {}; for (const [k, v] of Object.entries(m)) if (v && v.fromPhoto) o[v.fromPhoto] = k; return o; };
  const pub = it => ({ id: it.id, name: it.name, w: it.w, h: it.h, size: it.size, year: it.year, approx: !!it.approx, md: it.md || '', how: it.how || '', hint: it.hint || '', note: it.note || '', group: it.group || '', batch: it.batch || '', added: it.added });
  const caption = it => it.md === '12-24' ? `Christmas Eve ${it.year}` : it.md === '12-25' ? `Christmas Day ${it.year}` : it.approx ? `Christmas, about ${it.year}` : `Christmas ${it.year}`;

  async function handle(req, res, sub, base){
    const M = req.method, a = sub[0] || '';
    if (a === '' && M === 'GET') { res.writeHead(200, { ...H, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(PAGE); }
    if (a === 'list' && M === 'GET') { const s = inShow(); return json(res, 200, { items: items.map(it => ({ ...pub(it), show: s[it.id] || '' })), decades: DEC, slots: Object.fromEntries(Object.entries(SHOW.view().media || {}).filter(([k]) => /^dec\d$/.test(k)).map(([k, v]) => [k, { fromPhoto: v.fromPhoto || '', caption: v.caption || '' }])) }); }
    if (a === 'f' && sub[1] && (M === 'GET' || M === 'HEAD')) {
      const it = items.find(x => x.id === sub[1]); if (!it) return json(res, 404, { error: 'missing' });
      const abs = path.join(FILES, it.file); let st; try { st = fs.statSync(abs); } catch (e) { return json(res, 404, { error: 'missing' }); }
      res.writeHead(200, { ...H, 'content-type': TYPES[it.ext], 'content-length': st.size, 'cache-control': 'private, max-age=86400' }); return M === 'HEAD' ? res.end() : fs.createReadStream(abs).pipe(res);
    }
    if (a === 'item' && !sub[1] && M === 'PUT') { // new photo: raw image body, ?name=&w=&h=&ext=
      const u = new URL(req.url, 'http://x'), ext = (u.searchParams.get('ext') || '').toLowerCase().replace('jpeg', 'jpg');
      if (!TYPES[ext]) return json(res, 415, { error: 'Only JPEG, PNG or WebP photos' });
      if (items.length >= 1500) return json(res, 400, { error: 'too many photos' });
      const b = await body(req, MAX); if (b.length < 100) return json(res, 400, { error: 'empty' });
      const id = 'p' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), file = id + '.' + ext; fs.writeFileSync(path.join(FILES, file), b);
      const num = k => Math.max(0, Math.min(20000, parseInt(u.searchParams.get(k), 10) || 0));
      const it = { id, file, ext, name: txt(u.searchParams.get('name'), 80).replace(/\.[a-z0-9]{2,5}$/i, '') || 'photo', w: num('w'), h: num('h'), size: b.length, year: null, batch: txt(u.searchParams.get('batch'), 30), added: Date.now() };
      items.push(it); save(); return json(res, 200, { ok: true, item: pub(it) });
    }
    const it = a === 'item' && sub[1] ? items.find(x => x.id === sub[1]) : null;
    if (a === 'item' && sub[1] && !it) return json(res, 404, { error: 'not found' });
    if (it && !sub[2] && M === 'PATCH') {
      let o; try { o = JSON.parse((await body(req, 8000)).toString('utf8')); } catch (e) { return json(res, 400, { error: 'bad' }); }
      if ('year' in o) { const y = o.year === '' || o.year === null ? null : +o.year; if (!yearOk(y)) return json(res, 400, { error: 'Use a year like 1987' }); it.year = y; it.how = y === null ? '' : (['stamp', 'match', 'you'].includes(o.how) ? o.how : 'you'); }
      if ('approx' in o) it.approx = !!o.approx;
      if ('md' in o) it.md = /^\d\d-\d\d$/.test(o.md) ? o.md : '';
      for (const k of ['note', 'hint', 'group']) if (k in o) it[k] = txt(o[k], k === 'hint' ? 240 : 120);
      // the same night: when the host dates one photo of a group, the others in it that have no year yet follow
      let also = [];
      if ('year' in o && it.group && it.year && it.how === 'you') for (const x of items) if (x !== it && x.group === it.group && (!x.year || x.how === 'match')) { x.year = it.year; x.approx = it.approx; x.how = 'match'; also.push(x.id); }
      save(); return json(res, 200, { ok: true, item: pub(it), also });
    }
    if (it && !sub[2] && M === 'DELETE') { items = items.filter(x => x !== it); save(); fs.rm(path.join(FILES, it.file), { force: true }, () => {}); return json(res, 200, { ok: true }); }
    if (it && sub[2] === 'use' && M === 'POST') { // put this photo in a show slot, captioned with its year
      const u = new URL(req.url, 'http://x'), slot = u.searchParams.get('slot') || slotFor(it.year);
      if (!/^dec[0-5]$/.test(slot || '')) return json(res, 400, { error: 'Give the photo a year first' });
      const r = SHOW.useFile(slot, path.join(FILES, it.file), it.ext, { w: it.w, h: it.h, name: it.name, caption: it.year ? caption(it) : '', fromPhoto: it.id });
      return json(res, 200, { ok: true, slot, media: r });
    }
    return json(res, 404, { error: 'not found' });
  }
  function summary(){ const n = items.length, d = items.filter(x => x.year).length, c = items.filter(x => x.year && x.how === 'match').length; return { n, dated: d, toConfirm: c }; }
  const files = () => items.map(it => ({ abs: path.join(FILES, it.file), ext: it.ext, name: it.name, year: it.year, approx: it.approx, note: it.note || '' }));
  return { handle, summary, slotFor, files };
};

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Date your photos</title><style>
:root{--bg:#0a0f30;--card:#1a2047;--ink:#eef2ff;--dim:#a9b2d8;--gold:#ffcc4d;--green:#3ef0a8;--red:#ff8a8a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.4 system-ui,sans-serif}
header{position:sticky;top:0;z-index:5;background:rgba(10,15,48,.96);backdrop-filter:blur(6px);padding:12px 16px 10px;border-bottom:1px solid rgba(255,255,255,.08)}
h1{margin:0;font-size:22px;color:var(--gold)}.top{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
a.back{color:var(--dim);text-decoration:none;font-size:14px}.count{color:var(--dim);font-size:14px;margin:4px 0 8px}
.tabs{display:flex;gap:6px;flex-wrap:wrap}.tabs button{border:0;border-radius:999px;padding:7px 12px;font:700 14px system-ui;background:rgba(255,255,255,.08);color:var(--ink);cursor:pointer}.tabs button.on{background:var(--gold);color:#241800}
.add{background:var(--green);color:#04261a;border:0;border-radius:10px;padding:9px 14px;font:800 15px system-ui;cursor:pointer}
main{padding:14px 16px 80px;max-width:1200px;margin:auto}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px}
.card{background:var(--card);border-radius:14px;overflow:hidden;display:flex;flex-direction:column}.card.done{outline:2px solid rgba(62,240,168,.35)}
.ph{background:#000;aspect-ratio:4/3;position:relative;cursor:zoom-in;overflow:hidden}.ph img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.bd{padding:10px 12px 12px;display:flex;flex-direction:column;gap:7px}.nm{font-size:13px;color:var(--dim);display:flex;justify-content:space-between}
.hint{font-size:14px;border-radius:8px;padding:6px 9px;background:rgba(255,255,255,.06)}.hint.stamp{background:#123f2a}.hint.match{background:#14305a}.hint.guess{background:#4a3a0c}.hint.you{background:#123f2a}
.yr{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.yr input[type=text]{width:96px;font:800 22px system-ui;padding:6px 8px;border-radius:9px;border:2px solid #3a4380;background:#0d1236;color:var(--ink);text-align:center}
.yr input.bad{border-color:var(--red)}.yr label{font-size:14px;color:var(--dim);display:flex;gap:5px;align-items:center}
.note{width:100%;padding:7px 9px;border-radius:8px;border:1px solid #3a4380;background:#0d1236;color:var(--ink);font:15px system-ui}
.row2{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13px;min-height:22px}.saved{color:var(--green);font-weight:700}.err{color:var(--red);font-weight:700}
.use{border:0;border-radius:8px;padding:6px 10px;font:700 13px system-ui;background:var(--gold);color:#241800;cursor:pointer}.inshow{color:var(--green);font-weight:800;font-size:13px}
.del{background:none;border:0;color:var(--dim);cursor:pointer;font-size:13px;text-decoration:underline}
h2{color:var(--gold);margin:22px 0 4px}.dsub{color:var(--dim);margin:0 0 10px;font-size:14px}
#zoom{position:fixed;inset:0;background:rgba(0,0,0,.92);display:none;align-items:center;justify-content:center;z-index:20;cursor:zoom-out}#zoom img{max-width:96vw;max-height:92vh}
.toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:#123f2a;color:#fff;padding:10px 16px;border-radius:12px;font-weight:700;z-index:30;max-width:92vw}
.empty{color:var(--dim);text-align:center;padding:40px 10px}@media (max-width:700px){header{position:static}}
</style></head><body>
<header><div class="top"><h1>📅 Date your photos</h1><span><a class="back" href="../">← North Pole HQ</a></span></div>
<p class="count" id="count">Loading…</p>
<div class="top"><div class="tabs" id="tabs"></div><button class="add" id="addb">＋ Add photos</button></div>
<input type="file" id="pick" accept="image/*" multiple hidden></header>
<main id="main"></main><div id="zoom"><img alt=""></div>
<script>
var S={items:[],tab:'need',slots:{},dec:[]};var main=document.getElementById('main');
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function toast(t){var d=document.createElement('div');d.className='toast';d.textContent=t;document.body.appendChild(d);setTimeout(function(){d.remove();},3200);}
function slotFor(y){return !y?null:y<1980?'dec0':y>=2020?'dec5':'dec'+(Math.floor((y-1980)/10)+1);}
function decName(s){return S.dec[+s.slice(3)]||s;}
var MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function hintOf(it){if(it.how==='stamp')return[(it.md&&it.md.slice(0,2)!=='12')?'guess':'stamp','📅 Printed on the photo: '+(it.md?MON[+it.md.slice(0,2)-1]+' '+(+it.md.slice(3))+', ':'')+it.year+(it.hint?'. '+it.hint:'')];
 if(it.how==='match')return['match','🔗 '+(it.hint||'Same night as another dated photo')+' Check it.'];
 if(it.how==='you')return['you','✓ Dated by you'+(it.hint?'. Earlier hint: '+it.hint:'')];
 if(it.hint)return['guess','🤔 '+it.hint];return null;}
function groups(){return{need:S.items.filter(function(i){return!i.year;}),check:S.items.filter(function(i){return i.year&&i.how==='match';}),all:S.items};}
function tabs(){var g=groups();var T=[['need','Needs a year',g.need.length],['check','Check my dates',g.check.length],['all','All',g.all.length],['dec','By decade','']];
 document.getElementById('tabs').innerHTML=T.map(function(t){return'<button data-tab="'+t[0]+'" class="'+(S.tab===t[0]?'on':'')+'">'+t[1]+(t[2]!==''?' ('+t[2]+')':'')+'</button>';}).join('');
 var d=S.items.filter(function(i){return i.year;}).length;document.getElementById('count').textContent=S.items.length?d+' of '+S.items.length+' photos have a year'+(g.check.length?' · '+g.check.length+' dated by me for you to check':''):'No photos yet. Add some with the button.';}
function card(it){var h=hintOf(it),sl=slotFor(it.year);
 return '<div class="card'+(it.year&&it.how!=='match'?' done':'')+'" data-id="'+it.id+'"><div class="ph" data-zoom="'+it.id+'"><img loading="lazy" src="f/'+it.id+'" alt=""></div><div class="bd">'
 +'<div class="nm"><span>'+esc(it.name)+'</span>'+(it.show?'<span class="inshow">★ In the show: '+esc(decName(it.show))+'</span>':'')+'</div>'
 +(h?'<div class="hint '+h[0]+'">'+esc(h[1])+'</div>':'')
 +'<div class="yr"><input type="text" inputmode="numeric" maxlength="4" placeholder="Year" value="'+(it.year||'')+'" data-k="year" aria-label="Year"><label><input type="checkbox" data-k="approx"'+(it.approx?' checked':'')+'> roughly</label>'
 +(it.year&&it.how==='match'?'<button class="use" data-ok="1">✓ Right</button>':'')+'</div>'
 +'<input class="note" data-k="note" placeholder="Who is in it? (optional)" value="'+esc(it.note)+'" maxlength="120">'
 +'<div class="row2"><span class="st"></span><span>'+(sl&&it.show!==sl?'<button class="use" data-use="'+sl+'">Use for '+esc(decName(sl))+'</button> ':'')+'<button class="del" data-del="1">Remove</button></span></div></div></div>';}
function render(){tabs();var g=groups();
 if(S.tab==='dec'){var by={};S.items.forEach(function(i){var s=slotFor(i.year);if(s)(by[s]=by[s]||[]).push(i);});
  main.innerHTML=S.dec.map(function(t,n){var s='dec'+n,a=(by[s]||[]).sort(function(x,y){return x.year-y.year;}),cur=S.slots[s];
   return'<h2>'+esc(t)+(n===0?' (before 1980)':'')+'</h2><p class="dsub">'+(a.length?a.length+' photo'+(a.length>1?'s':''):'No dated photos yet')+' · '+(cur?(cur.fromPhoto?'in the show: the one marked ★':'the show has a photo here from Media Studio')+(cur.caption?' ('+esc(cur.caption)+')':''):'<b>the show has no photo here yet</b>')+'</p><div class="grid">'+a.map(card).join('')+'</div>';}).join('')
   +'<p class="dsub" style="margin-top:20px">Photos go in the show as “Check me” in Media Studio, with the year as the caption. Fit and approve them there.</p>';return;}
 var a=g[S.tab]||g.all;main.innerHTML=a.length?'<div class="grid">'+a.map(card).join('')+'</div>':'<p class="empty">'+(S.tab==='need'?'🎉 Every photo has a year.':S.tab==='check'?'Nothing left to check.':'No photos yet.')+'</p>';}
function load(){return fetch('list',{cache:'no-store'}).then(function(r){return r.json();}).then(function(d){S.items=d.items;S.slots=d.slots;S.dec=d.decades;render();});}
function find(id){return S.items.find(function(i){return i.id===id;});}
function patch(id,o,st){st&&(st.className='st',st.textContent='Saving…');return fetch('item/'+id,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(o)}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'error');return j;});})
 .then(function(j){var it=find(id);Object.assign(it,j.item);if(j.also&&j.also.length){j.also.forEach(function(x){var o2=find(x);if(o2){o2.year=it.year;o2.approx=it.approx;o2.how='match';refreshCard(x);}});toast(j.also.length+' more photo'+(j.also.length>1?'s':'')+' from the same night got '+it.year+' too.');}
 if(st){st.className='st saved';st.textContent='Saved ✓';}refreshCard(id);tabs();return j;}).catch(function(e){if(st){st.className='st err';st.textContent=e.message;}});}
function refreshCard(id){var it=find(id),el=main.querySelector('.card[data-id="'+id+'"]');if(!it||!el)return;var tmp=document.createElement('div');tmp.innerHTML=card(it);var nw=tmp.firstChild;
 if(el.contains(document.activeElement)){el.className=nw.className;var h1=el.querySelector('.hint'),h2=nw.querySelector('.hint');if(h1&&h2)h1.replaceWith(h2);else if(h2)el.querySelector('.nm').after(h2);else if(h1)h1.remove();
  var ok1=el.querySelector('[data-ok]');if(ok1&&!nw.querySelector('[data-ok]'))ok1.remove();var u1=el.querySelector('.row2 span:last-child'),u2=nw.querySelector('.row2 span:last-child');if(u1&&u2)u1.replaceWith(u2);}
 else{var st=el.querySelector('.st');el.replaceWith(nw);if(st&&st.textContent)nw.querySelector('.st').replaceWith(st);}}
var timers={};
main.addEventListener('input',function(e){var t=e.target,c=t.closest('.card');if(!c)return;var id=c.dataset.id,st=c.querySelector('.st');
 if(t.dataset.k==='year'){var v=t.value.replace(/\\D/g,'');if(t.value!==v)t.value=v;t.classList.remove('bad');clearTimeout(timers[id]);if(v.length===4){var y=+v;if(y<1900||y>2030){t.classList.add('bad');st.className='st err';st.textContent='Use a year like 1987';return;}timers[id]=setTimeout(function(){patch(id,{year:y,how:'you'},st);},350);}else if(!v){timers[id]=setTimeout(function(){patch(id,{year:null},st);},350);}}
 if(t.dataset.k==='note'){clearTimeout(timers[id+'n']);timers[id+'n']=setTimeout(function(){patch(id,{note:t.value},st);},600);}});
main.addEventListener('change',function(e){var t=e.target,c=t.closest('.card');if(c&&t.dataset.k==='approx')patch(c.dataset.id,{approx:t.checked},c.querySelector('.st'));});
main.addEventListener('click',function(e){var t=e.target,c=t.closest('.card');var z=t.closest('[data-zoom]');if(z){var Z=document.getElementById('zoom');Z.querySelector('img').src='f/'+z.dataset.zoom;Z.style.display='flex';return;}if(!c)return;var id=c.dataset.id,st=c.querySelector('.st');
 if(t.dataset.ok){var it=find(id);patch(id,{year:it.year,how:'you'},st);}
 if(t.dataset.use){t.disabled=true;st.className='st';st.textContent='Putting it in the show…';fetch('item/'+id+'/use?slot='+t.dataset.use,{method:'POST'}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'error');return j;});}).then(function(j){toast('In the show as '+decName(j.slot)+'. Check and approve it in Media Studio.');return load();}).catch(function(e){t.disabled=false;st.className='st err';st.textContent=e.message;});}
 if(t.dataset.del&&confirm('Remove this photo from this page? (It stays in the show if it is in it.)'))fetch('item/'+id,{method:'DELETE'}).then(load);});
document.getElementById('zoom').onclick=function(){this.style.display='none';};
document.getElementById('tabs').onclick=function(e){var b=e.target.closest('button');if(b){S.tab=b.dataset.tab;render();scrollTo(0,0);}};
document.getElementById('addb').onclick=function(){document.getElementById('pick').click();};
function shrink(f){return createImageBitmap(f).then(function(b){var k=Math.min(1,2400/Math.max(b.width,b.height)),w=Math.round(b.width*k),h=Math.round(b.height*k);
 if(k===1&&/^image\\/(jpeg|png|webp)$/.test(f.type))return{blob:f,w:w,h:h,ext:f.type.split('/')[1]};var c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(b,0,0,w,h);
 return new Promise(function(ok){c.toBlob(function(x){ok({blob:x,w:w,h:h,ext:'jpg'});},'image/jpeg',.9);});});}
document.getElementById('pick').onchange=async function(){var fs=[].slice.call(this.files);this.value='';var n=0,bad=0;var bt='Batch '+new Date().toLocaleDateString();
 for(var i=0;i<fs.length;i++){document.getElementById('count').textContent='Adding '+(i+1)+' of '+fs.length+'…';
  try{var p=await shrink(fs[i]);var r=await fetch('item?name='+encodeURIComponent(fs[i].name)+'&w='+p.w+'&h='+p.h+'&ext='+p.ext+'&batch='+encodeURIComponent(bt),{method:'PUT',body:p.blob});if(!r.ok)throw 0;n++;}catch(e){bad++;}}
 await load();S.tab='need';render();toast(n+' photo'+(n===1?'':'s')+' added'+(bad?' · '+bad+' could not be read (try JPEG)':'')+'.');};
load();
</script></body></html>`;
