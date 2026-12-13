/* Voice effects for Operation Save Christmas.
   Recordings are never changed: the effect is applied when a line plays, so it can be changed any time.
   Pitch and speed are independent (WSOLA time-stretch + resample), then tone, echo, robot and radio colour
   are added with the Web Audio API. Shared by the show, Media Studio and the Voice Booth. */
var VoiceFX = (function(){
  'use strict';
  var SR = 24000;
  var PRESETS = {
    none:     { label: 'Natural (no effect)', pitch: 0,   speed: 1,    bass: 0, bright: 0, echo: 0,    robot: 0, radio: 0 },
    elf:      { label: 'Little elf',          pitch: 5,   speed: 1.06, bass: 0, bright: 3, echo: 0,    robot: 0, radio: 0 },
    chipmunk: { label: 'Chipmunk',            pitch: 9,   speed: 1.12, bass: 0, bright: 2, echo: 0,    robot: 0, radio: 0 },
    santa:    { label: 'Jolly Santa',         pitch: -4,  speed: 0.96, bass: 5, bright: 0, echo: 0.08, robot: 0, radio: 0 },
    trailer:  { label: 'Movie trailer',       pitch: -6,  speed: 0.93, bass: 6, bright: 0, echo: 0.28, robot: 0, radio: 0 },
    giant:    { label: 'Giant',               pitch: -10, speed: 0.9,  bass: 6, bright: 0, echo: 0.14, robot: 0, radio: 0 },
    robot:    { label: 'Robot',               pitch: -1,  speed: 0.97, bass: 2, bright: 0, echo: 0.06, robot: 1, radio: 0 },
    radio:    { label: 'Walkie-talkie',       pitch: 0,   speed: 1,    bass: 0, bright: 0, echo: 0,    robot: 0, radio: 1 }
  };
  var WHO = { G: 'Gary', S: 'Santa', A: 'Announcer' };
  var CHARS = ['Gary', 'Santa', 'Announcer'];

  function settingsFor(who, cfg){
    var c = (cfg && cfg[who]) || {}, p = PRESETS[c.preset] || PRESETS.none, s = {};
    for (var k in PRESETS.none) if (k !== 'label') s[k] = (typeof c[k] === 'number' && isFinite(c[k])) ? c[k] : p[k];
    s.pitch = Math.max(-12, Math.min(12, s.pitch)); s.speed = Math.max(0.75, Math.min(1.35, s.speed)); s.echo = Math.max(0, Math.min(0.6, s.echo));
    return s;
  }
  function isPlain(s){ return !s || (Math.abs(s.pitch) < 0.05 && Math.abs(s.speed - 1) < 0.005 && !s.bass && !s.bright && !s.echo && !s.robot && !s.radio); }

  /* ---- WSOLA time stretch: output is `stretch` times longer, same pitch ---- */
  function wsola(x, stretch){
    var N = 720, Hs = 360, tol = 240, Ha = Hs / stretch, P = N + tol, i, k;
    var win = new Float32Array(N); for (i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    var xp = new Float32Array(x.length + 2 * P + N); xp.set(x, P);
    var frames = Math.ceil(x.length / Ha) + 1, y = new Float32Array(frames * Hs + N), w = new Float32Array(frames * Hs + N);
    var prev = P;
    for (k = 0; k < frames; k++) {
      var nom = P + Math.round(k * Ha), best = nom;
      if (k > 0) {
        var nat = prev + Hs, bestC = -Infinity;
        for (var d = -tol; d <= tol; d += 2) {
          var q = nom + d; if (q < 0 || q + N >= xp.length) continue;
          var c = 0; for (i = 0; i < N; i += 4) c += xp[nat + i] * xp[q + i];
          if (c > bestC) { bestC = c; best = q; }
        }
      }
      if (best + N >= xp.length) break;
      var o = k * Hs; for (i = 0; i < N; i++) { y[o + i] += xp[best + i] * win[i]; w[o + i] += win[i]; }
      prev = best;
    }
    var len = Math.round(x.length * stretch), out = new Float32Array(len);
    for (i = 0; i < len; i++) { var ww = w[i]; out[i] = ww > 1e-3 ? y[i] / ww : 0; }
    return out;
  }
  function resample(x, f){ // read f times faster: pitch up by f, length / f
    var n = Math.floor(x.length / f), out = new Float32Array(n);
    for (var i = 0; i < n; i++) { var t = i * f, j = Math.floor(t), a = t - j; out[i] = (x[j] || 0) * (1 - a) + (x[j + 1] || 0) * a; }
    return out;
  }
  function shift(x, s){
    var f = Math.pow(2, s.pitch / 12), st = f / s.speed;
    if (Math.abs(st - 1) < 0.003 && Math.abs(f - 1) < 0.003) return x;
    var y = Math.abs(st - 1) < 0.003 ? x : wsola(x, st);
    return Math.abs(f - 1) < 0.003 ? y : resample(y, f);
  }

  /* ---- tone, echo, robot, radio ---- */
  function colour(x, s){
    var tail = s.echo ? Math.round(SR * (0.25 + s.echo * 2)) : Math.round(SR * 0.05);
    var Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var ctx = new Ctx(1, x.length + tail, SR), buf = ctx.createBuffer(1, x.length, SR); buf.getChannelData(0).set(x);
    var src = ctx.createBufferSource(); src.buffer = buf; var node = src;
    var link = function(n){ node.connect(n); node = n; };
    if (s.radio) { var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 350; link(hp);
      var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3000; link(lp);
      var sh = ctx.createWaveShaper(), cv = new Float32Array(1024); for (var i = 0; i < 1024; i++) { var v = i / 511.5 - 1; cv[i] = Math.tanh(3 * v) / Math.tanh(3); } sh.curve = cv; link(sh); }
    if (s.bass) { var ls = ctx.createBiquadFilter(); ls.type = 'lowshelf'; ls.frequency.value = 220; ls.gain.value = s.bass; link(ls); }
    if (s.bright) { var hs = ctx.createBiquadFilter(); hs.type = 'highshelf'; hs.frequency.value = 3200; hs.gain.value = s.bright; link(hs); }
    var mix = ctx.createGain(); mix.gain.value = 1;
    if (s.robot) { var ring = ctx.createGain(); ring.gain.value = 0; var osc = ctx.createOscillator(); osc.frequency.value = 52; osc.connect(ring.gain); osc.start();
      var dry = ctx.createGain(); dry.gain.value = 0.35; node.connect(ring); ring.connect(mix); node.connect(dry); dry.connect(mix);
      var comb = ctx.createDelay(0.05); comb.delayTime.value = 0.009; var cg = ctx.createGain(); cg.gain.value = 0.45; mix.connect(comb); comb.connect(cg); cg.connect(mix); }
    else node.connect(mix);
    mix.connect(ctx.destination);
    if (s.echo) { var dl = ctx.createDelay(1); dl.delayTime.value = 0.12 + s.echo * 0.3; var fb = ctx.createGain(); fb.gain.value = Math.min(0.6, s.echo * 1.1); var wet = ctx.createGain(); wet.gain.value = Math.min(0.7, s.echo * 1.4);
      mix.connect(dl); dl.connect(fb); fb.connect(dl); dl.connect(wet); wet.connect(ctx.destination); }
    src.start();
    return ctx.startRendering().then(function(b){ return b.getChannelData(0); });
  }
  function wav(x){
    var peak = 0, i; for (i = 0; i < x.length; i++) { var a = Math.abs(x[i]); if (a > peak) peak = a; }
    var g = peak > 0 ? 0.95 / peak : 1, n = x.length, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    var str = function(o, t){ for (var j = 0; j < t.length; j++) v.setUint8(o + j, t.charCodeAt(j)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
    for (i = 0; i < n; i++) { var s = Math.max(-1, Math.min(1, x[i] * g)); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true); }
    return new Blob([b], { type: 'audio/wav' });
  }
  function decode(src){
    var get = src instanceof Blob ? src.arrayBuffer() : fetch(src).then(function(r){ if (!r.ok) throw new Error('fetch ' + r.status); return r.arrayBuffer(); });
    return get.then(function(ab){ var Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext, c = new Ctx(1, 1, SR);
      return new Promise(function(ok, no){ var p = c.decodeAudioData(ab, ok, no); if (p && p.then) p.then(ok, no); }); })
      .then(function(b){ if (b.numberOfChannels === 1) return b.getChannelData(0).slice(); var m = new Float32Array(b.length); for (var ch = 0; ch < b.numberOfChannels; ch++) { var d = b.getChannelData(ch); for (var i = 0; i < d.length; i++) m[i] += d[i] / b.numberOfChannels; } return m; });
  }
  var cache = {}, order = [];
  var ids = typeof WeakMap === 'function' ? new WeakMap() : null, nextId = 1;
  function keyOf(src, s){ var k; if (typeof src === 'string') k = src.length > 400 ? src.slice(0, 120) + '#' + src.length + '#' + src.slice(-120) : src; else { if (ids && !ids.has(src)) ids.set(src, nextId++); k = 'blob' + (ids ? ids.get(src) : src.size); } return k + JSON.stringify(s); }
  // -> Promise<object URL of the processed line>
  function process(src, s){
    var k = keyOf(src, s); if (cache[k]) return cache[k];
    var p = decode(src).then(function(x){ return colour(shift(x, s), s); }).then(function(y){ return URL.createObjectURL(wav(y)); });
    cache[k] = p; order.push(k); p.catch(function(){ delete cache[k]; });
    while (order.length > 140) { var old = order.shift(); var op = cache[old]; delete cache[old]; if (op) op.then(function(u){ URL.revokeObjectURL(u); }, function(){}); }
    return p;
  }
  function whoOf(id){ return WHO[String(id).charAt(0)] || ''; }
  function parseCfg(v){ if (v && typeof v === 'object') return v; try { return JSON.parse(v || '{}') || {}; } catch (e) { return {}; } }
  return { PRESETS: PRESETS, CHARS: CHARS, settingsFor: settingsFor, isPlain: isPlain, process: process, whoOf: whoOf, parseCfg: parseCfg };
})();
