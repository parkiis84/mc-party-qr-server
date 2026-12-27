/* =====================================================================
 *  나눔 스크립트 — 폭죽(confetti), 토스트, 사운드, 공용 유틸
 *  window.PartyFX 로 노출 (진행자 화면·참가자 화면 공용)
 * ===================================================================== */
(function () {
  'use strict';
  const PartyFX = {};

  PartyFX.COLORS = ['#F5C451', '#FF5E7E', '#2CE5B5', '#7AA2FF', '#FFD36E', '#FFFFFF', '#B78CFF'];
  PartyFX.GOLD_COLORS = ['#F5C451', '#FFD36E', '#FFF1B8', '#FFB800', '#FFFFFF'];

  /* ---------- HTML 이스케이프 ---------- */
  PartyFX.esc = function (s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };

  /* ---------- 폭죽 (전체 화면 캔버스) ---------- */
  PartyFX.confetti = function (canvas, opts) {
    if (!canvas) return;
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = window.innerWidth;
    const H = window.innerHeight;
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = opts.colors || PartyFX.COLORS;
    const count = Math.min(opts.count || 200, 450);
    const duration = opts.duration || 3800;
    const cx = opts.x != null ? opts.x : W / 2;
    const cy = opts.y != null ? opts.y : H * 0.38;
    const pieces = [];
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = (opts.power || 8) * (0.35 + Math.random() * 1.1);
      pieces.push({
        x: cx + (Math.random() - 0.5) * W * (opts.spread || 0.3),
        y: cy + (Math.random() - 0.5) * H * 0.08,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 4 - Math.random() * 4,
        g: 0.16 + Math.random() * 0.1,
        w: 6 + Math.random() * 8,
        h: 4 + Math.random() * 6,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.35,
        color: colors[i % colors.length]
      });
    }
    const start = performance.now();
    if (canvas._fxRaf) cancelAnimationFrame(canvas._fxRaf);
    function frame(now) {
      const t = now - start;
      ctx.clearRect(0, 0, W, H);
      for (const p of pieces) {
        p.vy += p.g;
        p.vx *= 0.995;
        p.vy *= 0.993;
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        const alpha = Math.max(0, 1 - t / duration);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (t < duration) canvas._fxRaf = requestAnimationFrame(frame);
      else { ctx.clearRect(0, 0, W, H); canvas._fxRaf = null; }
    }
    canvas._fxRaf = requestAnimationFrame(frame);
  };

  /* ---------- 토스트 ---------- */
  PartyFX.toast = function (text, kind) {
    let layer = document.getElementById('toast-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'toast-layer';
      layer.className = 'toast-layer';
      document.body.appendChild(layer);
    }
    const el = document.createElement('div');
    el.className = 'toast-item ' + (kind || 'info');
    el.textContent = text;
    layer.appendChild(el);
    setTimeout(function () { el.classList.add('out'); }, 2300);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2750);
  };

  /* ---------- 사운드 (WebAudio) ---------- */
  let actx = null;
  const audio = {
    unlock: function () {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!actx) actx = new AC();
        if (actx.state === 'suspended') actx.resume();
      } catch (e) { /* ignore */ }
    },
    beep: function (freq, dur, type, vol) {
      try {
        if (!actx) return;
        const o = actx.createOscillator();
        const g = actx.createGain();
        o.type = type || 'sine';
        o.frequency.value = freq || 880;
        const v = vol == null ? 0.14 : vol;
        o.connect(g);
        g.connect(actx.destination);
        const t = actx.currentTime;
        g.gain.setValueAtTime(v, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + (dur || 0.12));
        o.start(t);
        o.stop(t + (dur || 0.12) + 0.03);
      } catch (e) { /* ignore */ }
    },
    tick: function () { audio.beep(660, 0.09, 'square', 0.08); },
    go: function () { audio.beep(1180, 0.22, 'triangle', 0.16); },
    win: function () {
      audio.beep(784, 0.14, 'triangle', 0.14);
      setTimeout(function () { audio.beep(1046, 0.16, 'triangle', 0.14); }, 130);
      setTimeout(function () { audio.beep(1318, 0.28, 'triangle', 0.14); }, 280);
    },
    boom: function () {
      audio.beep(110, 0.45, 'sawtooth', 0.25);
      setTimeout(function () { audio.beep(70, 0.5, 'sawtooth', 0.25); }, 70);
    },
    buzz: function () { audio.beep(180, 0.3, 'square', 0.16); }
  };
  PartyFX.audio = audio;

  /* ---------- 클라이언트 시계 보정 ---------- */
  PartyFX.clock = {
    offset: 0, // server - local (ms)
    now: function () { return Date.now() + this.offset; },
    sync: function (socket) {
      const self = this;
      const samples = [];
      function one(i) {
        if (i <= 0) {
          if (samples.length) {
            samples.sort(function (a, b) { return a.rtt - b.rtt; });
            self.offset = samples[0].offset;
          }
          return;
        }
        const t0 = Date.now();
        socket.emit('sync:ping', { t0: t0 }, function (res) {
          if (res) {
            const t1 = Date.now();
            const rtt = t1 - t0;
            samples.push({ rtt: rtt, offset: res.t1 + rtt / 2 - t1 });
          }
          setTimeout(function () { one(i - 1); }, 60);
        });
      }
      one(5);
    }
  };

  window.PartyFX = PartyFX;
})();
