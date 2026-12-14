// The "what's missing" board at the top of North Pole HQ: one look at what has arrived and what is still to come,
// with a ready-written reminder for each person who still owes something. It counts against the show's own list
// (photo slots, voice lines, answers), which the show sends to the server each time it opens (show/manifest.json).
// No family names live here: titles, labels and lines all come from the disk or the environment.
'use strict';

const SHOW_AT = Date.parse(process.env.SHOW_AT || '2026-12-28T20:30:00Z');       // Mon Dec 28, 3:30 pm in Ontario
const DUE_AT = Date.parse(process.env.DUE_AT || '2026-12-21T04:59:00Z');         // end of Sun Dec 20, Ontario time
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pl = (n, w, p) => `${n} ${n === 1 ? w : (p || w + 's')}`;
const list = a => a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
const bullets = a => a.map(x => '• ' + x).join('\n');

module.exports = function makeBoard({ SHOW, VS, REC, DROP }){
  function data(links){
    const M = SHOW.manifest(), V = SHOW.view(), due = (DROP.conf().due || 'Sunday, December 20');
    const rows = [];

    // ---- each Voice Booth reader
    const readerIds = new Set();
    for (const [g, G] of Object.entries(REC)) {
      const ids = Object.keys(G.lines || {}); ids.forEach(i => readerIds.add(i));
      const files = VS.list(g), have = ids.filter(i => V.voices[i]), miss = ids.filter(i => !V.voices[i]);
      const last = files.reduce((m, f) => Math.max(m, +f.mtime), 0), phones = new Set(files.map(f => f.cid)).size;
      const mins = Math.max(1, Math.round(miss.length * 25 / 60)), link = links[g];
      const msg = !have.length
        ? `Hi! A friendly reminder about your lines for the Christmas show: ${pl(ids.length, 'short line')}, about ${pl(Math.max(1, Math.round(ids.length * 25 / 60)), 'minute')} of recording. Open this on your phone, allow the microphone and read each one. It saves as you go:\n\n${link}\n\nPlease finish by ${due}. Thank you! 🎄`
        : `Hi! Thank you for the lines so far, they sound great! ${have.length} of ${ids.length} ${have.length === 1 ? 'is' : 'are'} in, so ${pl(miss.length, 'line')} to go (about ${pl(mins, 'minute')}). Same page as before, it remembers where you got to:\n\n${link}\n\nPlease finish by ${due}. Thank you! 🎄`;
      rows.push({ key: 'r-' + g, icon: '🎙', title: G.title || g, have: have.length, total: ids.length,
        detail: files.length ? `${pl(phones, 'phone')} · last take <time data-t="${last}"></time>` : 'Not started yet',
        missing: miss, missLabel: 'Still to record', msg: miss.length ? msg : '', msgLabel: 'Send a reminder…' });
    }

    // ---- Wanaka: the videos the show has a place for, from the drop box config
    const conf = DROP.conf(), sum = DROP.summary(), nOf = id => ((sum.items.find(i => i.id === id) || {}).n || 0);
    const wItems = (conf.items || []).filter(i => i.slot), wSlots = new Set(wItems.map(i => i.slot));
    if (wItems.length) {
      const got = wItems.filter(i => V.media[i.slot] || nOf(i.id)), miss = wItems.filter(i => !(V.media[i.slot] || nOf(i.id)));
      const msg = got.length
        ? `Hi Wanaka team! A quick check-in from the North Pole. We've got:\n${bullets(got.map(i => i.title))}\n\nStill to come:\n${bullets(miss.map(i => i.title))}\n\nSame page as before, it carries on if the internet drops:\n\n${links.__drop}\n\nPlease send them by ${due}. Thank you! 🎄`
        : `Hi Wanaka team! A friendly reminder from the North Pole about your videos for the Christmas show:\n${bullets(miss.map(i => i.title))}\n\nEverything you need (the lines, tips and the upload buttons) is on this page. Open it on the phone that has the videos, on Wi-Fi:\n\n${links.__drop}\n\nPlease send them by ${due}. Thank you! 🎄`;
      rows.push({ key: 'wanaka', icon: '🥝', title: 'Wanaka videos', have: got.length, total: wItems.length,
        detail: sum.files ? `${pl(sum.files, 'file')} received${sum.waiting ? ` · ${sum.waiting} part-way` : ''} · last one <time data-t="${sum.last}"></time>` : 'Nothing sent yet',
        missing: miss.map(i => i.title), missLabel: 'Still to come', msg: miss.length && links.__drop ? msg : '', msgLabel: 'Send a reminder to Wanaka…' });
    }

    if (M) {
      // ---- the show's photos (Wanaka's go in their own row)
      const slots = M.slots.filter(s => !s.opt && !wSlots.has(s.id)), have = slots.filter(s => V.media[s.id]), miss = slots.filter(s => !V.media[s.id]);
      const check = have.filter(s => V.media[s.id].status !== 'approved');
      const groups = {}; miss.forEach(s => (groups[s.group] = groups[s.group] || []).push(s.label));
      const msg = `Hi! For the Christmas show I'm still looking for a few photos:\n\n${Object.entries(groups).map(([g, a]) => g.replace(/^Round \d+ · /, '') + ':\n' + bullets(a)).join('\n\n')}\n\nIf you have any of these, could you send them to me? Old photos are perfect, even a photo of a printed photo. Thank you! 🎄`;
      rows.push({ key: 'photos', icon: '📷', title: 'Show photos', have: have.length, total: slots.length,
        detail: check.length ? `${check.length} in and waiting for your check in Media Studio` : have.length ? 'All in are approved' : 'None added yet',
        missing: miss.map(s => s.label), missLabel: 'Still needed', msg: miss.length ? msg : '', msgLabel: 'Ask the family for photos…', open: 'Add them in Media Studio' });

      // ---- lines no Voice Booth reader covers (other than Wanaka's, which are in their videos)
      const other = Object.entries(M.lines).filter(([k, w]) => !readerIds.has(k) && w !== 'Wanaka');
      if (other.length) { const h = other.filter(([k]) => V.voices[k]); rows.push({ key: 'other', icon: '🗣', title: 'Other voice lines', have: h.length, total: other.length, detail: 'Not on a Voice Booth page: record them in Media Studio', missing: other.filter(([k]) => !V.voices[k]).map(([k]) => k), missLabel: 'Still to record', msg: '' }); }

      // ---- answers and hiding spots (typed in the show: Media Studio → Show day)
      const st = k => { const v = String((V.cfg || {})[k] || ''); return !v.trim() || /to come/i.test(v) ? 'todo' : v === (M.defaults || {})[k] ? 'example' : 'set'; };
      const todo = M.cfg.filter(([k]) => st(k) === 'todo'), ex = M.cfg.filter(([k]) => st(k) === 'example');
      rows.push({ key: 'answers', icon: '🔑', title: 'Answers & hiding spots', have: M.cfg.length - todo.length, total: M.cfg.length,
        detail: [todo.length ? `${todo.length} to fill in yourself` : 'All filled in', ex.length ? `${ex.length} still ${ex.length === 1 ? 'shows' : 'show'} the example text (fine if ${ex.length === 1 ? 'it is' : 'they are'} right)` : ''].filter(Boolean).join(' · '),
        missing: todo.map(([, l]) => l), missLabel: 'Not filled in', also: ex.map(([, l]) => l), alsoLabel: 'Still the example', msg: '', open: 'Fill them in on the Show day tab of Media Studio' });
    }
    return { rows, manifest: !!M };
  }

  function render(links){
    let D; try { D = data(links); } catch (e) { console.error('board', e); return ''; }
    const tot = D.rows.reduce((a, r) => [a[0] + r.have, a[1] + r.total], [0, 0]), pct = tot[1] ? Math.round(tot[0] / tot[1] * 100) : 0;
    const row = r => { const done = r.have >= r.total, p = r.total ? Math.round(r.have / r.total * 100) : 100;
      const chips = (a, cls) => a.length ? `<div class="ids">${a.slice(0, 40).map(x => `<span class="${cls}">${esc(x)}</span>`).join('')}${a.length > 40 ? `<span>+${a.length - 40} more</span>` : ''}</div>` : '';
      return `<div class="brow${done ? ' bdone' : ''}"><div class="bhead"><b>${r.icon} ${esc(r.title)}</b><span class="bnum">${done ? '✓ ' : ''}${r.have} of ${r.total}</span></div>
      <div class="bbar"><i style="width:${p}%"></i></div><p class="bdet">${r.detail}</p>
      ${!done && r.missing.length ? `<details><summary>${esc(r.missLabel)} (${r.missing.length})</summary>${chips(r.missing, 'm')}</details>` : ''}${r.also && r.also.length ? `<details><summary>${esc(r.alsoLabel)} (${r.also.length})</summary>${chips(r.also, 'e')}</details>` : ''}
      ${r.msg || r.open ? `<p class="bact">${r.msg ? `<button class="btn sm" data-act="msg" data-text="${esc(r.msg)}" data-link="-">${esc(r.msgLabel)}</button> ` : ''}${r.open ? `<a class="bopen" href="show/">${esc(r.open)} →</a>` : ''} <span class="done"></span></p>` : ''}</div>`; };
    return `<section class="board"><h2>🎯 What's missing</h2>
    <p class="bcount" data-due="${DUE_AT}" data-show="${SHOW_AT}"></p>
    <div class="ball"><div class="bbar big"><i style="width:${pct}%"></i></div><span><b>${pct}%</b> ready · ${tot[0]} of ${tot[1]} things in</span></div>
    ${D.manifest ? '' : '<p class="warn" style="background:#4a3a0c">Open the show once (button above) so this board can count the photos and answers too.</p>'}
    ${D.rows.map(row).join('')}</section>`;
  }
  return { render, data };
};
