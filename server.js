'use strict';

/* =====================================================================
 *  MC 파티 스테이지 — QR 실시간 동시접속 15종 게임 서버
 *  Node.js + Express + Socket.IO + qrcode(서버 자체 QR 생성)
 * ===================================================================== */

const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const DATA = require('./public/data/games_data.js');
const pkg = require('./package.json');

const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_HOST_PIN = String(process.env.HOST_PIN || '2580').replace(/[^0-9]/g, '').slice(0, 8) || '2580';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const MAX_ROOMS = 800;
const MAX_PARTICIPANTS = 1000;
const EMPTY_ROOM_TTL_MS = 30 * 60 * 1000;

const GAME_KEYS = DATA.GAME_LIST.map(g => g.key);
const PRESET_KEYS = Object.keys(DATA.PRESETS);
const TEAM_COLORS = ['#F5C451', '#FF5E7E', '#2CE5B5', '#7AA2FF', '#B78CFF', '#FF9F43', '#4DD0E1', '#FF6B6B'];
const DICE_KINDS = ['penalty', 'mission', 'cheers'];
const CHEER_KINDS = ['clap', 'fire', 'laugh', 'heart'];

/* ------------------------------------------------------------------ */
/*  유틸                                                               */
/* ------------------------------------------------------------------ */
const randInt = (min, max) => crypto.randomInt(min, max + 1); // inclusive
const pickOne = arr => arr[crypto.randomInt(0, arr.length)];
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function sample(arr, n) {
  return shuffle(arr).slice(0, Math.max(0, Math.min(n, arr.length)));
}
function clampInt(v, min, max, fallback) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
function cleanText(v, maxLen) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}
function normText(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
}
function isCorrectText(raw, q) {
  const n = normText(raw);
  if (!n) return false;
  const cand = [q.answer, ...(Array.isArray(q.accept) ? q.accept : [])];
  return cand.some(c => normText(c) === n);
}

/* ------------------------------------------------------------------ */
/*  Express 앱 · HTTP                                                  */
/* ------------------------------------------------------------------ */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

const PUBLIC_DIR = path.join(__dirname, 'public');
const rooms = new Map();

/* PC에서 localhost 로 열었을 때 QR에 그대로 localhost가 찍히면
 * 같은 와이파이의 폰에서 열 수 없으므로, 자동으로 PC의 LAN IP로 바꿔 준다. */
function lanIp() {
  try {
    const ifs = os.networkInterfaces();
    const cands = [];
    for (const name of Object.keys(ifs)) {
      for (const ni of ifs[name] || []) {
        if (ni.family === 'IPv4' && !ni.internal) cands.push(ni.address);
      }
    }
    const score = a => /^192\.168\./.test(a) ? 0 : /^10\./.test(a) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3;
    cands.sort((a, b) => score(a) - score(b));
    return cands.length ? cands[0] : null;
  } catch (e) { return null; }
}
function replaceLocalhostWithLan(host) {
  const m = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.exec(host);
  if (!m) return host;
  const ip = lanIp();
  if (!ip) return host;
  return ip + (m[2] || '');
}

function baseUrlFromReq(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  let host = String(req.headers['x-forwarded-host'] || req.headers.host || ('localhost:' + PORT)).split(',')[0].trim();
  host = replaceLocalhostWithLan(host);
  return proto + '://' + host;
}
function baseUrlFromSocket(socket) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const h = socket.handshake.headers || {};
  const proto = String(h['x-forwarded-proto'] || (socket.handshake.secure ? 'https' : 'http')).split(',')[0].trim();
  let host = String(h['x-forwarded-host'] || h.host || ('localhost:' + PORT)).split(',')[0].trim();
  host = replaceLocalhostWithLan(host);
  return proto + '://' + host;
}

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'mc-party-qr-server',
    version: pkg.version,
    uptimeSec: Math.round(process.uptime()),
    rooms: rooms.size,
    games: GAME_KEYS.length,
    time: new Date().toISOString()
  });
});

app.get('/api/qr', async (req, res) => {
  try {
    let url = String(req.query.url || '').trim();
    const code = String(req.query.room || req.query.code || '').trim();
    if (!url) {
      if (!/^\d{4}$/.test(code)) {
        return res.status(400).json({ ok: false, error: 'url 파라미터 또는 4자리 room 코드가 필요합니다.' });
      }
      url = baseUrlFromReq(req) + '/?room=' + code;
    }
    if (!/^https?:\/\//i.test(url) || url.length > 600) {
      return res.status(400).json({ ok: false, error: 'http(s) URL만 지원합니다.' });
    }
    const size = clampInt(req.query.size, 120, 1200, 480);
    const png = await QRCode.toBuffer(url, {
      type: 'png', width: size, margin: 2, errorCorrectionLevel: 'M',
      color: { dark: '#0F1322', light: '#FFFFFF' }
    });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    res.send(png);
  } catch (e) {
    console.error('[api/qr]', e);
    res.status(500).json({ ok: false, error: 'QR 생성에 실패했습니다.' });
  }
});

app.get('/api/rooms/:code', (req, res) => {
  const room = rooms.get(String(req.params.code || ''));
  if (!room) return res.status(404).json({ ok: false, exists: false });
  const ps = [...room.participants.values()];
  res.json({
    ok: true, exists: true, code: room.code, locked: room.locked, preset: room.preset,
    participants: ps.length, connected: ps.filter(p => p.connected).length,
    teams: room.teams.map(t => ({ id: t.id, name: t.name, score: t.score })),
    game: { type: room.game.type || null, phase: room.game.phase || 'idle' },
    hostConnected: room.hostSocketIds.size > 0,
    createdAt: room.createdAt
  });
});

app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'play.html')));
app.get('/play', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'play.html')));
app.get('/host', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'host.html')));
app.use(express.static(PUBLIC_DIR, { maxAge: 0, etag: true }));

/* ------------------------------------------------------------------ */
/*  방(Room) 관리                                                      */
/* ------------------------------------------------------------------ */
function makeCode() {
  for (let i = 0; i < 400; i++) {
    const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    if (!rooms.has(code)) return code;
  }
  throw new Error('방 코드를 발급할 수 없습니다');
}

function createRoom(pin, preset) {
  const code = makeCode();
  const room = {
    code,
    hostPin: pin || DEFAULT_HOST_PIN,
    preset: PRESET_KEYS.includes(preset) ? preset : 'all',
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    hostSocketIds: new Set(),
    locked: false,
    participants: new Map(),
    teams: [],
    winner: null,
    game: { type: null, phase: 'idle' },
    timers: [],
    throttleTimer: null,
    throttleHostOnly: false,
    joinUrl: '',
    qrDataUrl: '',
    oxQuestions: DATA.OX_QUIZ.map(q => ({ ...q })),
    choseongQuestions: DATA.CHOSEONG_QUIZ.map(q => ({ ...q, hints: (q.hints || []).slice() })),
    emojiQuestions: DATA.EMOJI_QUIZ.map(q => ({ ...q, hints: (q.hints || []).slice() })),
    cursors: { ox: 0, choseong: 0, emoji: 0, balance: 0 },
    secrets: {}
  };
  rooms.set(code, room);
  return room;
}

function setRoomTimer(room, fn, ms) {
  const id = setTimeout(() => {
    room.timers = room.timers.filter(t => t !== id);
    try { fn(); } catch (e) { console.error('[timer]', room.code, e); }
  }, Math.max(0, ms));
  room.timers.push(id);
  return id;
}
function clearRoomTimers(room) {
  for (const id of room.timers) clearTimeout(id);
  room.timers = [];
}
function destroyRoom(room) {
  clearRoomTimers(room);
  if (room.throttleTimer) { clearTimeout(room.throttleTimer); room.throttleTimer = null; }
  room.throttleHostOnly = false;
  rooms.delete(room.code);
}

function connectedParticipants(room) {
  return [...room.participants.values()].filter(p => p.connected);
}
function findTeam(room, teamId) {
  return room.teams.find(t => t.id === teamId) || null;
}
function addScore(room, p, pts) {
  if (!p || !pts) return;
  p.score += pts;
  if (p.teamId) {
    const t = findTeam(room, p.teamId);
    if (t) t.score += pts;
  }
}
function autoAssignTeam(room, p) {
  if (!room.teams.length) return;
  let best = room.teams[0], bestCount = Infinity;
  for (const t of room.teams) {
    const c = [...room.participants.values()].filter(x => x.teamId === t.id).length;
    if (c < bestCount) { best = t; bestCount = c; }
  }
  p.teamId = best.id;
}

/* ------------------------------------------------------------------ */
/*  상태 직렬화                                                        */
/* ------------------------------------------------------------------ */
function youView(room, p) {
  const team = findTeam(room, p.teamId);
  return {
    id: p.id, name: p.name, teamId: p.teamId,
    teamName: team ? team.name : null,
    teamColor: team ? team.color : null,
    score: p.score,
    secret: room.secrets[p.id] || null,
    secretChecked: !!(room.game && room.game.checked && room.game.checked[p.id])
  };
}

function publicGame(room) {
  const g = room.game || { type: null, phase: 'idle' };
  const conn = connectedParticipants(room);

  switch (g.type) {
    case 'lucky': {
      const lastIds = new Set(g.lastWinners.map(w => w.id));
      const poolLeft = conn.filter(p => !lastIds.has(p.id)).length;
      return {
        type: 'lucky', phase: g.phase, round: g.round, drawing: g.drawing,
        rollEndAt: g.rollEndAt, winnerCount: g.winnerCount,
        winners: g.drawing ? [] : g.winners,
        eligibleCount: g.eligibleCount, poolLeft
      };
    }
    case 'roulette':
      return {
        type: 'roulette', phase: g.phase, items: g.items,
        spinning: g.spinning, fromAngle: g.fromAngle, targetAngle: g.targetAngle,
        spinStartAt: g.spinStartAt, spinEndAt: g.spinEndAt,
        result: g.result, history: g.history.slice(-6)
      };
    case 'cards':
      return {
        type: 'cards', phase: g.phase, total: g.total, flippedCount: g.flippedCount,
        cards: g.cards.map(c => c.revealed
          ? { id: c.id, revealed: true, emoji: c.emoji, label: c.label, points: c.points, byId: c.byId, byName: c.byName }
          : { id: c.id, revealed: false })
      };
    case 'speedtap':
      return {
        type: 'speedtap', phase: g.phase, round: g.round,
        durationMs: g.durationMs, countdownMs: g.countdownMs,
        startsAt: g.startsAt, endsAt: g.endsAt, counts: g.counts,
        results: g.results
      };
    case 'traffic':
      return {
        type: 'traffic', phase: g.phase, round: g.round, startAt: g.startAt, greenAt: g.greenAt,
        fouls: Object.keys(g.fouls), finishedCount: Object.keys(g.results || {}).length,
        results: g.phase === 'result' ? g.results : null
      };
    case 'timer':
      return {
        type: 'timer', phase: g.phase, round: g.round, targetSec: g.targetSec,
        goAt: g.goAt, countdownMs: g.countdownMs, stoppedCount: Object.keys(g.results || {}).length,
        results: g.phase === 'result' ? g.results : null
      };
    case 'bomb':
      return {
        type: 'bomb', phase: g.phase, round: g.round,
        holderId: g.holderId, holderName: g.holderName,
        passCount: g.passCount, boomHolderId: g.boomHolderId, boomHolderName: g.boomHolderName
      };
    case 'ox': {
      const q = g.qIndex >= 0 ? room.oxQuestions[g.qIndex] : null;
      const isResult = g.phase === 'result';
      const answers = {};
      for (const [pid, a] of Object.entries(g.answers)) {
        answers[pid] = { ans: a.ans, ok: isResult && q ? a.ans === q.a : undefined };
      }
      return {
        type: 'ox', phase: g.phase, qIndex: g.qIndex, total: room.oxQuestions.length,
        question: q ? { q: q.q } : null,
        startAt: g.startAt, endAt: g.endAt, timeSec: g.timeSec,
        counts: g.counts, answeredCount: Object.keys(g.answers).length, answers,
        reveal: isResult && q ? {
          answer: q.a, note: q.note || '',
          correct: Object.entries(g.answers).filter(([, a]) => a.ans === q.a)
            .map(([pid]) => ({ pid, name: room.participants.get(pid)?.name || '?' }))
        } : null
      };
    }
    case 'choseong':
    case 'emoji': {
      const list = g.type === 'choseong' ? room.choseongQuestions : room.emojiQuestions;
      const q = g.qIndex >= 0 ? list[g.qIndex] : null;
      return {
        type: g.type, phase: g.phase, qIndex: g.qIndex, total: list.length,
        category: q ? q.category : null,
        prompt: q ? q.prompt : null,
        hints: q ? (q.hints || []).slice(0, g.hintsShown) : [],
        hintsTotal: q ? (q.hints || []).length : 0,
        hintsShown: g.hintsShown,
        answers: g.answers.map((a, i) => ({ pid: a.pid, name: a.name, text: a.text, ok: a.ok, order: i })),
        solved: g.solved,
        firstCorrectName: g.firstCorrect ? g.firstCorrect.name : null,
        startAt: g.startAt,
        reveal: g.phase === 'result' && q ? { answer: q.answer, accept: q.accept || [] } : null
      };
    }
    case 'balance': {
      const q = g.qIndex >= 0 ? DATA.BALANCE_QUIZ[g.qIndex] : null;
      const isResult = g.phase === 'result';
      const votes = {};
      if (isResult) {
        for (const [pid, ch] of Object.entries(g.votes)) {
          votes[pid] = { choice: ch, name: room.participants.get(pid)?.name || '?' };
        }
      }
      return {
        type: 'balance', phase: g.phase, qIndex: g.qIndex, total: DATA.BALANCE_QUIZ.length,
        question: q ? { a: q.a, b: q.b } : null,
        votedCount: Object.keys(g.votes).length, totalVoters: conn.length,
        counts: g.counts, votes: isResult ? votes : undefined
      };
    }
    case 'charades':
      return {
        type: 'charades', phase: g.phase, round: g.round,
        word: g.phase === 'running' ? g.currentWord : null,
        cat: g.phase === 'running' ? g.currentCat : null,
        score: g.score, durationSec: g.durationSec,
        startedAt: g.startedAt, endsAt: g.endsAt, cheer: g.cheer,
        deckLeft: Math.max(0, g.deck.length - g.deckIndex - 1)
      };
    case 'secret':
      return {
        type: 'secret', phase: g.phase, assigned: g.assigned,
        total: Object.keys(room.secrets).length,
        checked: g.checked, checkedCount: Object.keys(g.checked).length,
        summary: g.phase === 'result' ? g.summary : null
      };
    case 'telepathy': {
      const isResult = g.phase === 'result';
      return {
        type: 'telepathy', phase: g.phase, round: g.round,
        pickedCount: Object.keys(g.picks).length, total: conn.length,
        counts: isResult ? g.counts : null,
        top: isResult ? g.top : null,
        allSame: isResult ? g.allSame : false,
        picks: isResult ? Object.entries(g.picks).map(([pid, num]) => ({
          pid, num, name: room.participants.get(pid)?.name || '?'
        })) : null,
        awards: isResult ? g.awards : null
      };
    }
    case 'teambuild':
      return {
        type: 'teambuild', phase: g.phase,
        teamCount: room.teams.length, dice: g.dice || null
      };
    default:
      return { type: null, phase: 'idle' };
  }
}

function publicState(room) {
  const ps = [...room.participants.values()];
  // 팀별 memberIds를 한 번의 순회로 모아 1,000명 규모에서도 O(팀수 × 인원) 반복을 피한다.
  const membersByTeam = new Map();
  for (const p of ps) {
    if (!p.teamId) continue;
    let arr = membersByTeam.get(p.teamId);
    if (!arr) { arr = []; membersByTeam.set(p.teamId, arr); }
    arr.push(p.id);
  }
  return {
    code: room.code,
    preset: room.preset,
    locked: room.locked,
    serverNow: Date.now(),
    participants: ps.map(p => ({ id: p.id, name: p.name, teamId: p.teamId, connected: p.connected, score: p.score })),
    teams: room.teams.map(t => ({
      id: t.id, name: t.name, color: t.color, score: t.score,
      memberIds: membersByTeam.get(t.id) || []
    })),
    winner: room.winner,
    game: publicGame(room)
  };
}

/* ------------------------------------------------------------------ */
/*  Socket.IO 브로드캐스트                                             */
/* ------------------------------------------------------------------ */
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: true, credentials: true },
  pingInterval: 10000,
  pingTimeout: 8000,
  maxHttpBufferSize: 1e5
});

function broadcast(room) {
  room.lastActiveAt = Date.now();
  io.to('room:' + room.code).emit('room:update', publicState(room));
}
/* 진행자(MC) 화면에만 상태를 보낸다. 연타 게임처럼 참가자 전원이 동시에 입력하는
 * 구간에서 1,000명 팬아웃을 줄이기 위한 것 — 참가자 화면은 로컬 카운트로 이미
 * 즉시 갱신되고, 라운드 종료 시 broadcast()로 전체 상태를 받는다. */
function broadcastHosts(room) {
  if (!room.hostSocketIds.size) return;
  room.lastActiveAt = Date.now();
  io.to('host:' + room.code).emit('room:update', publicState(room));
}
/* 방 인원이 많을수록 스로틀 간격을 넓혀 초당 브로드캐스트 폭주를 막는다.
 * ~100명 이하 소규모 방은 기존 120ms 동작을 그대로 유지한다. */
function throttleIntervalMs(room) {
  const n = room.participants.size;
  if (n <= 100) return 120;
  if (n <= 300) return 200;
  if (n <= 600) return 280;
  return 350;
}
/* opts.hostOnly: 진행자 화면에만 보내는 예약.
 * 같은 타이머에 전체 브로드캐스트 예약이 함께 잡히면 전체 브로드캐스트가 우선한다. */
function broadcastThrottled(room, opts) {
  const hostOnly = !!(opts && opts.hostOnly);
  if (room.throttleTimer) {
    if (!hostOnly) room.throttleHostOnly = false;
    return;
  }
  room.throttleHostOnly = hostOnly;
  room.throttleTimer = setTimeout(() => {
    room.throttleTimer = null;
    const onlyHost = !!room.throttleHostOnly;
    room.throttleHostOnly = false;
    if (!rooms.has(room.code)) return;
    if (onlyHost) broadcastHosts(room); else broadcast(room);
  }, throttleIntervalMs(room));
}
function emitYou(room, p) {
  if (!p || !p.socketId) return;
  io.to(p.socketId).emit('you:update', youView(room, p));
}
function emitYouAll(room) {
  for (const p of room.participants.values()) emitYou(room, p);
}
function toast(room, pid, text, kind) {
  const p = room.participants.get(pid);
  if (p && p.socketId) io.to(p.socketId).emit('toast', { text, kind: kind || 'info' });
}
function celebrate(room, text) {
  io.to('room:' + room.code).emit('celebrate', { text: text || '', at: Date.now() });
}

/* ------------------------------------------------------------------ */
/*  게임 초기화                                                        */
/* ------------------------------------------------------------------ */
function dealCards(room, g, total) {
  total = clampInt(total, 4, 24, 16);
  const weightPool = [];
  for (const r of DATA.CARD_REWARDS) for (let i = 0; i < r.w; i++) weightPool.push(r);
  const pool = shuffle(weightPool);
  const deck = [];
  for (let i = 0; i < total; i++) {
    const r = pool[i % pool.length];
    deck.push({ emoji: r.emoji, label: r.label, points: r.points });
  }
  g.cards = shuffle(deck).map((c, i) => ({
    id: i, emoji: c.emoji, label: c.label, points: c.points,
    revealed: false, byId: null, byName: null, at: 0
  }));
  g.total = total;
  g.flippedCount = 0;
  g.phase = 'ready';
  return g;
}

function initGame(room, type) {
  clearRoomTimers(room);
  switch (type) {
    case 'lucky':
      return { type: 'lucky', phase: 'idle', round: 0, drawing: false, rollEndAt: 0, winnerCount: 1, winners: [], pendingWinners: [], lastWinners: [], eligibleCount: 0 };
    case 'roulette': {
      const tpl = DATA.ROULETTE_TEMPLATES[room.preset] || DATA.ROULETTE_TEMPLATES.all;
      return { type: 'roulette', phase: 'idle', items: tpl.slice(), spinning: false, rotation: 0, fromAngle: 0, targetAngle: 0, spinStartAt: 0, spinEndAt: 0, result: null, history: [] };
    }
    case 'cards':
      return dealCards(room, { type: 'cards', phase: 'ready', total: 16, cards: [], flippedCount: 0 }, 16);
    case 'speedtap':
      return { type: 'speedtap', phase: 'idle', round: 0, durationMs: 10000, countdownMs: 3500, startsAt: 0, endsAt: 0, counts: {}, results: null };
    case 'traffic':
      return { type: 'traffic', phase: 'idle', round: 0, startAt: 0, greenAt: 0, fouls: {}, results: null };
    case 'timer':
      return { type: 'timer', phase: 'idle', round: 0, targetSec: 10, goAt: 0, countdownMs: 3000, results: null };
    case 'bomb':
      return { type: 'bomb', phase: 'idle', round: 0, holderId: null, holderName: null, passCount: 0, boomHolderId: null, boomHolderName: null };
    case 'ox':
      return { type: 'ox', phase: 'idle', qIndex: -1, question: null, startAt: 0, endAt: 0, timeSec: 15, answers: {}, counts: { O: 0, X: 0 } };
    case 'choseong':
    case 'emoji':
      return { type, phase: 'idle', qIndex: -1, hintsShown: 0, answers: [], solved: false, firstCorrect: null, startAt: 0 };
    case 'balance':
      return { type: 'balance', phase: 'idle', qIndex: -1, votes: {}, counts: { A: 0, B: 0 } };
    case 'charades':
      return { type: 'charades', phase: 'idle', round: 0, deck: [], deckIndex: 0, currentWord: null, currentCat: null, score: { correct: 0, pass: 0 }, durationSec: 60, startedAt: 0, endsAt: 0, cheer: { clap: 0, fire: 0, laugh: 0, heart: 0 } };
    case 'secret':
      return { type: 'secret', phase: 'idle', assigned: 0, checked: {}, summary: null };
    case 'telepathy':
      return { type: 'telepathy', phase: 'idle', round: 0, picks: {}, counts: null, top: null, allSame: false, awards: null };
    case 'teambuild':
      return { type: 'teambuild', phase: 'idle', dice: null };
    default:
      return { type: null, phase: 'idle' };
  }
}

/* ------------------------------------------------------------------ */
/*  게임별 진행 로직                                                   */
/* ------------------------------------------------------------------ */
const games = {};

/* ---- 1. 럭키 추첨 ---- */
games.luckyDraw = function (room, g, payload) {
  const conn = connectedParticipants(room);
  if (!conn.length) return { ok: false, error: '접속한 참가자가 없어요.' };
  const lastIds = new Set(g.lastWinners.map(w => w.id));
  let pool = conn.filter(p => !lastIds.has(p.id));
  if (!pool.length) { g.lastWinners = []; pool = conn; }
  const count = clampInt(payload.count, 1, 10, g.winnerCount || 1);
  g.winnerCount = count;
  const rollMs = clampInt(payload.rollMs, 800, 8000, 3500);
  const winners = sample(pool, count).map(p => ({ id: p.id, name: p.name }));
  g.round += 1;
  g.phase = 'drawing';
  g.drawing = true;
  g.rollEndAt = Date.now() + rollMs;
  g.pendingWinners = winners;
  g.eligibleCount = pool.length;
  broadcast(room);
  setRoomTimer(room, () => {
    if (room.game !== g || !g.drawing) return;
    g.drawing = false;
    g.phase = 'result';
    g.winners = g.pendingWinners;
    for (const w of g.winners) if (!g.lastWinners.some(x => x.id === w.id)) g.lastWinners.push(w);
    g.pendingWinners = [];
    broadcast(room);
    celebrate(room, '🎉 당첨: ' + g.winners.map(w => w.name).join(', '));
    for (const w of g.winners) toast(room, w.id, '🎉 축하합니다! 당첨됐어요!', 'win');
  }, rollMs);
  return { ok: true };
};

/* ---- 2. 룰렛 ---- */
games.rouletteSpin = function (room, g, payload) {
  if (!Array.isArray(g.items) || g.items.length < 2) return { ok: false, error: '룰렛 항목이 2개 이상 필요해요.' };
  const n = g.items.length;
  const seg = 360 / n;
  const idx = randInt(0, n - 1);
  const center = (idx + 0.5) * seg; // 12시 방향 기준 시계방향
  const cur = ((g.rotation % 360) + 360) % 360;
  const need = ((360 - (center % 360)) % 360 - cur + 360) % 360;
  const extraSpins = 5 + randInt(0, 3);
  const spinMs = clampInt(payload.spinMs, 800, 10000, 4500);
  g.fromAngle = g.rotation;
  g.targetAngle = g.rotation + extraSpins * 360 + need;
  g.rotation = g.targetAngle;
  g.spinning = true;
  g.phase = 'spinning';
  g.result = null;
  g.spinStartAt = Date.now();
  g.spinEndAt = Date.now() + spinMs;
  broadcast(room);
  setRoomTimer(room, () => {
    if (room.game !== g || !g.spinning) return;
    g.spinning = false;
    g.phase = 'result';
    g.result = { index: idx, label: g.items[idx], at: Date.now() };
    g.history.push({ label: g.result.label, at: g.result.at });
    broadcast(room);
    celebrate(room, '🎡 룰렛 결과: ' + g.result.label);
  }, spinMs);
  return { ok: true };
};

/* ---- 3. 카드 뒤집기 ---- */
games.cardFlip = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'cards') return { ok: false, error: '지금은 카드 게임이 아니에요.' };
  if (g.phase !== 'ready') return { ok: false, error: '이미 모든 카드가 뒤집혔어요. 다시 섞어 주세요!' };
  const id = Number(payload.cardId);
  const card = g.cards.find(c => c.id === id);
  if (!card) return { ok: false, error: '없는 카드예요.' };
  if (card.revealed) return { ok: false, error: '이미 뒤집힌 카드예요.' };
  if (g.cards.some(c => c.byId === p.id)) return { ok: false, error: '이미 카드를 한 장 뒤집었어요.' };
  card.revealed = true;
  card.byId = p.id;
  card.byName = p.name;
  card.at = Date.now();
  g.flippedCount += 1;
  if (card.points) addScore(room, p, card.points);
  if (g.flippedCount >= g.cards.length) g.phase = 'done';
  broadcast(room);
  emitYou(room, p);
  const sign = card.points > 0 ? '+' : '';
  toast(room, p.id, `${card.emoji} ${card.label}${card.points ? ` (${sign}${card.points}점)` : ''}`, card.points < 0 ? 'bad' : 'info');
  return { ok: true, card: { emoji: card.emoji, label: card.label, points: card.points } };
};

/* ---- 4. 광속 연타 ---- */
games.speedtapStart = function (room, g, payload) {
  if (connectedParticipants(room).length === 0) return { ok: false, error: '접속한 참가자가 없어요.' };
  const durationMs = clampInt(payload.durationMs, 2000, 30000, 10000);
  const countdownMs = clampInt(payload.countdownMs, 500, 5000, 3500);
  g.round += 1;
  g.phase = 'countdown';
  g.durationMs = durationMs;
  g.countdownMs = countdownMs;
  g.counts = {};
  g.results = null;
  g.startsAt = Date.now() + countdownMs;
  g.endsAt = g.startsAt + durationMs;
  broadcast(room);
  setRoomTimer(room, () => {
    if (room.game !== g || g.phase !== 'countdown') return;
    g.phase = 'tapping';
    broadcast(room);
  }, countdownMs);
  setRoomTimer(room, () => {
    if (room.game !== g || (g.phase !== 'tapping' && g.phase !== 'countdown')) return;
    finalizeSpeedTap(room, g);
  }, countdownMs + durationMs + 250);
  return { ok: true };
};

function finalizeSpeedTap(room, g) {
  g.phase = 'result';
  const list = [...room.participants.values()].map(p => ({
    pid: p.id, name: p.name, teamId: p.teamId, count: g.counts[p.id] || 0
  }));
  list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  let rank = 0, prev = -1;
  list.forEach((r, i) => { if (r.count !== prev) { rank = i + 1; prev = r.count; } r.rank = rank; });
  const awardPts = [20, 15, 10];
  const awards = [];
  for (const r of list.slice(0, 3)) {
    if (r.count <= 0) continue;
    const p = room.participants.get(r.pid);
    const pts = awardPts[awards.length];
    addScore(room, p, pts);
    emitYou(room, p);
    awards.push({ pid: r.pid, name: r.name, pts, count: r.count });
  }
  const teamStats = room.teams.map(t => {
    const members = list.filter(r => r.teamId === t.id);
    const total = members.reduce((s, r) => s + r.count, 0);
    return {
      teamId: t.id, name: t.name, color: t.color, total,
      avg: members.length ? Math.round((total / members.length) * 10) / 10 : 0,
      members: members.map(m => ({ name: m.name, count: m.count }))
    };
  });
  g.results = { ranking: list, top10: list.slice(0, 10), teamStats, awards };
  broadcast(room);
  if (awards.length) {
    for (const a of awards) toast(room, a.pid, `🏅 연타 ${a.pts}점 획득!`, 'win');
    celebrate(room, `⚡ 연타왕: ${list[0].name} (${list[0].count}회)`);
  }
}

games.speedtapTap = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'speedtap') return { ok: false, error: '지금은 연타 게임이 아니에요.' };
  if (g.phase !== 'tapping' && g.phase !== 'countdown') return { ok: false, error: '지금은 터치할 수 없어요.' };
  const now = Date.now();
  if (now < g.startsAt - 80) return { ok: false, error: '아직 시작 전!' };
  if (now > g.endsAt + 300) return { ok: false, error: '시간 종료!' };
  const c = clampInt(payload.count, 0, 80, 0);
  if (!c) return { ok: true, accepted: 0 };
  g.counts[p.id] = (g.counts[p.id] || 0) + c;
  // 대규모 방에서는 연타 중 실시간 집계를 진행자 화면에만 보낸다.
  // 참가자 화면은 로컬 카운트(localCount)로 즉시 갱신되고, 결과 발표 때 전체 상태를 받는다.
  if (room.participants.size > 100) broadcastThrottled(room, { hostOnly: true });
  else broadcastThrottled(room);
  return { ok: true, accepted: c };
};

/* ---- 5. 신호등 반응속도 ---- */
games.trafficStart = function (room, g, payload) {
  if (connectedParticipants(room).length === 0) return { ok: false, error: '접속한 참가자가 없어요.' };
  g.round += 1;
  g.phase = 'waiting';
  g.startAt = Date.now() + 200;
  g.greenAt = 0;
  g.fouls = {};
  g.results = {};
  const delay = clampInt(payload.delayMs, 400, 10000, randInt(2000, 5500));
  broadcast(room);
  setRoomTimer(room, () => {
    if (room.game !== g || g.phase !== 'waiting') return;
    g.phase = 'go';
    g.greenAt = Date.now();
    broadcast(room);
    const finalizeIn = clampInt(payload.finalizeMs, 1500, 15000, 9000);
    setRoomTimer(room, () => {
      if (room.game !== g || g.phase !== 'go') return;
      finalizeTraffic(room, g);
    }, finalizeIn);
  }, 200 + delay);
  return { ok: true };
};

function finalizeTraffic(room, g) {
  g.phase = 'result';
  const valid = [];
  for (const [pid, r] of Object.entries(g.results || {})) {
    const p = room.participants.get(pid);
    if (p) valid.push({ pid, name: p.name, teamId: p.teamId, ms: r.ms });
  }
  valid.sort((a, b) => a.ms - b.ms || a.name.localeCompare(b.name));
  valid.forEach((r, i) => { r.rank = i + 1; });
  const awardPts = [20, 15, 10];
  const awards = [];
  for (const r of valid.slice(0, 3)) {
    const p = room.participants.get(r.pid);
    const pts = awardPts[awards.length];
    addScore(room, p, pts);
    emitYou(room, p);
    awards.push({ pid: r.pid, name: r.name, pts, ms: r.ms });
  }
  const foulNames = Object.keys(g.fouls).map(pid => room.participants.get(pid)?.name || '?');
  g.results = { ranking: valid, awards, fouls: foulNames };
  broadcast(room);
  if (valid.length) {
    for (const a of awards) toast(room, a.pid, `🏅 반응속도 ${a.pts}점 획득!`, 'win');
    celebrate(room, `🚦 반응속도 1위: ${valid[0].name} (${valid[0].ms}ms)`);
  }
}

games.trafficTap = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'traffic') return { ok: false, error: '지금은 반응속도 게임이 아니에요.' };
  const now = Date.now();
  if (g.phase === 'waiting') {
    if (!g.fouls[p.id]) {
      g.fouls[p.id] = true;
      broadcastThrottled(room);
    }
    return { ok: false, foul: true, error: '부정출발!' };
  }
  if (g.phase !== 'go') return { ok: false, error: '지금은 터치할 때가 아니에요.' };
  if (g.fouls[p.id]) return { ok: false, foul: true, error: '부정출발!' };
  if (g.results && g.results[p.id]) return { ok: true, already: true, ms: g.results[p.id].ms };
  let ms = Number(payload.ms);
  const serverMs = Math.max(0, now - g.greenAt);
  if (!Number.isFinite(ms) || ms < 0) ms = serverMs;
  // 비정상적으로 빠른 값(시계 조작 등)은 서버 기준값으로 보정
  ms = Math.min(ms, serverMs + 600);
  ms = Math.round(Math.max(0, Math.min(ms, 9999)));
  g.results[p.id] = { ms, at: now };
  broadcastThrottled(room);
  return { ok: true, ms };
};

/* ---- 6. N초 맞추기 ---- */
games.timerStart = function (room, g, payload) {
  if (connectedParticipants(room).length === 0) return { ok: false, error: '접속한 참가자가 없어요.' };
  const targetSec = clampInt(payload.targetSec, 3, 60, g.targetSec || 10);
  const countdownMs = clampInt(payload.countdownMs, 500, 5000, 3000);
  const limitMs = clampInt(payload.limitMs, 1000, 120000, targetSec * 1000 + 10000);
  g.targetSec = targetSec;
  g.countdownMs = countdownMs;
  g.round += 1;
  g.phase = 'countdown';
  g.goAt = Date.now() + countdownMs;
  g.results = {};
  broadcast(room);
  setRoomTimer(room, () => {
    if (room.game !== g || g.phase !== 'countdown') return;
    g.phase = 'running';
    broadcast(room);
  }, countdownMs);
  setRoomTimer(room, () => {
    if (room.game !== g || g.phase !== 'running') return;
    finalizeTimer(room, g);
  }, countdownMs + limitMs);
  return { ok: true };
};

function finalizeTimer(room, g) {
  g.phase = 'result';
  const targetMs = g.targetSec * 1000;
  const list = [];
  for (const p of room.participants.values()) {
    const r = g.results && g.results[p.id];
    if (!r) continue;
    list.push({
      pid: p.id, name: p.name, teamId: p.teamId, ms: r.ms,
      diffSec: Math.round((r.ms - targetMs)) / 1000,
      abs: Math.abs(r.ms - targetMs)
    });
  }
  list.sort((a, b) => a.abs - b.abs || a.name.localeCompare(b.name));
  list.forEach((r, i) => { r.rank = i + 1; });
  const awardPts = [20, 15, 10];
  const awards = [];
  for (const r of list.slice(0, 3)) {
    const p = room.participants.get(r.pid);
    const pts = awardPts[awards.length];
    addScore(room, p, pts);
    emitYou(room, p);
    awards.push({ pid: r.pid, name: r.name, pts, diffSec: r.diffSec });
  }
  const missed = [...room.participants.values()].filter(p => !(g.results && g.results[p.id])).map(p => p.name);
  g.results = { ranking: list, awards, missed, targetSec: g.targetSec };
  broadcast(room);
  if (list.length) {
    for (const a of awards) toast(room, a.pid, `🏅 N초 맞추기 ${a.pts}점 획득!`, 'win');
    const d = list[0].diffSec;
    celebrate(room, `⏱️ ${g.targetSec}초 최고 기록: ${list[0].name} (${d >= 0 ? '+' : ''}${d.toFixed(2)}초)`);
  }
}

games.timerStop = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'timer') return { ok: false, error: '지금은 N초 맞추기 게임이 아니에요.' };
  if (g.phase !== 'running' && g.phase !== 'countdown') return { ok: false, error: '지금은 멈출 수 없어요.' };
  const now = Date.now();
  if (now < g.goAt - 30) return { ok: false, error: '아직 시작 전!' };
  if (g.results && g.results[p.id]) {
    const prev = g.results[p.id];
    return { ok: true, already: true, ms: prev.ms, diffSec: (prev.ms - g.targetSec * 1000) / 1000 };
  }
  let ms = Number(payload.ms);
  if (!Number.isFinite(ms) || ms < 0) ms = now - g.goAt;
  const serverMs = now - g.goAt;
  ms = Math.min(ms, serverMs + 600);
  ms = Math.round(Math.max(0, Math.min(ms, 120000)));
  g.results[p.id] = { ms, at: now };
  broadcastThrottled(room);
  return { ok: true, ms, diffSec: Math.round(ms - g.targetSec * 1000) / 1000 };
};

/* ---- 7. 폭탄 돌리기 ---- */
games.bombStart = function (room, g, payload) {
  const conn = connectedParticipants(room);
  if (conn.length < 2) return { ok: false, error: '폭탄 돌리기는 2명 이상 접속해야 시작할 수 있어요.' };
  const fuseMs = clampInt(payload.fuseMs, 1500, 90000, randInt(15000, 40000));
  const holder = pickOne(conn);
  g.round += 1;
  g.phase = 'active';
  g.holderId = holder.id;
  g.holderName = holder.name;
  g.passCount = 0;
  g.boomHolderId = null;
  g.boomHolderName = null;
  broadcast(room);
  toast(room, holder.id, '💣 폭탄이 당신에게 왔어요! 얼른 넘기세요!', 'bad');
  setRoomTimer(room, () => {
    if (room.game !== g || g.phase !== 'active') return;
    const hp = room.participants.get(g.holderId);
    g.phase = 'boom';
    g.boomHolderId = g.holderId;
    g.boomHolderName = hp ? hp.name : g.holderName;
    broadcast(room);
    io.to('room:' + room.code).emit('bomb:boom', { holderId: g.boomHolderId, holderName: g.boomHolderName });
    celebrate(room, `💥 펑! ${g.boomHolderName} 님이 터졌습니다!`);
  }, fuseMs);
  return { ok: true };
};

games.bombPass = function (room, p) {
  const g = room.game;
  if (g.type !== 'bomb' || g.phase !== 'active') return { ok: false, error: '지금은 폭탄이 돌고 있지 않아요.' };
  if (g.holderId !== p.id) return { ok: false, error: '폭탄을 가진 사람만 넘길 수 있어요.' };
  const others = connectedParticipants(room).filter(x => x.id !== p.id);
  if (!others.length) return { ok: false, error: '넘길 사람이 없어요!' };
  const next = pickOne(others);
  g.holderId = next.id;
  g.holderName = next.name;
  g.passCount += 1;
  broadcast(room);
  io.to('room:' + room.code).emit('bomb:receive', { fromName: p.name, toId: next.id, toName: next.name });
  return { ok: true, toName: next.name };
};

function passBombIfHolderLeft(room, p) {
  const g = room.game;
  if (!g || g.type !== 'bomb' || g.phase !== 'active' || g.holderId !== p.id) return;
  const others = connectedParticipants(room).filter(x => x.id !== p.id);
  if (others.length) {
    const next = pickOne(others);
    g.holderId = next.id;
    g.holderName = next.name;
    g.passCount += 1;
  }
}

/* ---- 8. OX 퀴즈 ---- */
games.oxStart = function (room, g, payload) {
  const total = room.oxQuestions.length;
  let idx = clampInt(payload.index, 0, total - 1, -1);
  if (idx < 0) idx = room.cursors.ox % total;
  if (payload.index == null && payload.fromCursor == null && g.qIndex >= 0 && g.phase === 'idle') idx = room.cursors.ox % total;
  room.cursors.ox = (idx + 1) % total;
  const q = room.oxQuestions[idx];
  const timeSec = clampInt(payload.timeSec, 5, 60, 15);
  g.qIndex = idx;
  g.phase = 'question';
  g.startAt = Date.now();
  g.endAt = Date.now() + timeSec * 1000;
  g.timeSec = timeSec;
  g.answers = {};
  g.counts = { O: 0, X: 0 };
  broadcast(room);
  setRoomTimer(room, () => {
    if (room.game !== g || g.phase !== 'question') return;
    revealOx(room, g);
  }, timeSec * 1000 + 150);
  return { ok: true, qIndex: idx };
};

function revealOx(room, g) {
  if (room.game !== g || g.phase !== 'question') return;
  g.phase = 'result';
  const q = room.oxQuestions[g.qIndex];
  if (q) {
    for (const [pid, a] of Object.entries(g.answers)) {
      if (a.ans === q.a && !a.scored) {
        a.scored = true;
        const p = room.participants.get(pid);
        if (p) {
          addScore(room, p, 10);
          emitYou(room, p);
          toast(room, pid, '✅ 정답! +10점', 'win');
        }
      }
    }
  }
  broadcast(room);
};

games.oxAnswer = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'ox') return { ok: false, error: '지금은 OX 퀴즈가 아니에요.' };
  if (g.phase !== 'question') return { ok: false, error: '지금은 답할 수 없어요.' };
  const now = Date.now();
  if (now > g.endAt + 400) return { ok: false, error: '시간이 끝났어요.' };
  if (g.answers[p.id]) return { ok: true, already: true, ans: g.answers[p.id].ans };
  const ans = String(payload.ans || '').toUpperCase();
  if (ans !== 'O' && ans !== 'X') return { ok: false, error: 'O 또는 X만 선택할 수 있어요.' };
  g.answers[p.id] = { ans, at: now };
  g.counts[ans] += 1;
  broadcastThrottled(room);
  return { ok: true, ans };
};

/* ---- 9·10. 초성 / 이모지 ---- */
games.textStart = function (room, g, payload) {
  const list = g.type === 'choseong' ? room.choseongQuestions : room.emojiQuestions;
  const total = list.length;
  let idx = clampInt(payload.index, 0, total - 1, -1);
  if (idx < 0) idx = room.cursors[g.type] % total;
  room.cursors[g.type] = (idx + 1) % total;
  g.qIndex = idx;
  g.phase = 'question';
  g.hintsShown = 0;
  g.answers = [];
  g.solved = false;
  g.firstCorrect = null;
  g.startAt = Date.now();
  broadcast(room);
  return { ok: true, qIndex: idx };
};

games.textHint = function (room, g) {
  const list = g.type === 'choseong' ? room.choseongQuestions : room.emojiQuestions;
  const q = list[g.qIndex];
  if (!q) return { ok: false, error: '문제가 없어요.' };
  const maxHints = (q.hints || []).length;
  if (g.hintsShown >= maxHints) return { ok: false, error: '더 보여 줄 힌트가 없어요.' };
  g.hintsShown += 1;
  broadcast(room);
  return { ok: true, hintsShown: g.hintsShown };
};

games.textReveal = function (room, g) {
  if (g.phase !== 'question') return { ok: false, error: '공개할 문제가 없어요.' };
  g.phase = 'result';
  broadcast(room);
  return { ok: true };
};

games.textAnswer = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'choseong' && g.type !== 'emoji') return { ok: false, error: '지금은 정답 입력 게임이 아니에요.' };
  if (g.phase !== 'question') return { ok: false, error: '지금은 답할 수 없어요.' };
  const now = Date.now();
  if (now - (p.lastAnswerAt || 0) < 300) return { ok: false, slow: true, error: '너무 빨라요! 잠깐만요.' };
  p.lastAnswerAt = now;
  const raw = cleanText(payload.text, 40);
  if (!raw) return { ok: false, error: '정답을 입력해 주세요.' };
  if (g.answers.some(a => a.pid === p.id && a.ok)) {
    return { ok: true, already: true, correct: true };
  }
  const list = g.type === 'choseong' ? room.choseongQuestions : room.emojiQuestions;
  const q = list[g.qIndex];
  if (!q) return { ok: false, error: '문제가 없어요.' };
  const ok = isCorrectText(raw, q);
  if (g.answers.length < 120) {
    g.answers.push({ pid: p.id, name: p.name, text: raw, ok, at: now });
  }
  let pts = 0;
  if (ok) {
    const first = !g.solved;
    if (first) { g.solved = true; g.firstCorrect = { pid: p.id, name: p.name }; pts = 15; }
    else pts = 10;
    addScore(room, p, pts);
    emitYou(room, p);
    toast(room, p.id, first ? '🎯 정답! 가장 빨라요! +15점' : '✅ 정답! +10점', 'win');
  }
  broadcastThrottled(room);
  return { ok: true, correct: ok, first: ok && g.firstCorrect && g.firstCorrect.pid === p.id, pts };
};

/* ---- 11. 밸런스 ---- */
games.balanceStart = function (room, g, payload) {
  const total = DATA.BALANCE_QUIZ.length;
  let idx = clampInt(payload.index, 0, total - 1, -1);
  if (idx < 0) idx = room.cursors.balance % total;
  room.cursors.balance = (idx + 1) % total;
  g.qIndex = idx;
  g.phase = 'question';
  g.votes = {};
  g.counts = { A: 0, B: 0 };
  broadcast(room);
  return { ok: true, qIndex: idx };
};

games.balanceReveal = function (room, g) {
  if (g.phase !== 'question') return { ok: false, error: '공개할 투표가 없어요.' };
  g.phase = 'result';
  broadcast(room);
  return { ok: true };
};

games.balanceVote = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'balance') return { ok: false, error: '지금은 밸런스 게임이 아니에요.' };
  if (g.phase !== 'question') return { ok: false, error: '지금은 투표할 수 없어요.' };
  const ch = String(payload.choice || '').toUpperCase();
  if (ch !== 'A' && ch !== 'B') return { ok: false, error: 'A 또는 B를 선택해 주세요.' };
  if (g.votes[p.id]) return { ok: true, already: true, choice: g.votes[p.id] };
  g.votes[p.id] = ch;
  g.counts[ch] += 1;
  broadcastThrottled(room);
  return { ok: true, choice: ch };
};

/* ---- 12. 몸으로 말해요 ---- */
games.charadesStart = function (room, g, payload) {
  const durationSec = clampInt(payload.durationSec, 10, 180, 60);
  if (!g.deck || !g.deck.length || g.deckIndex >= g.deck.length) {
    g.deck = shuffle(DATA.CHARADES);
    g.deckIndex = 0;
  }
  g.round += 1;
  g.phase = 'running';
  g.durationSec = durationSec;
  g.startedAt = Date.now();
  g.endsAt = Date.now() + durationSec * 1000;
  g.score = { correct: 0, pass: 0 };
  g.cheer = { clap: 0, fire: 0, laugh: 0, heart: 0 };
  g.currentWord = g.deck[g.deckIndex].word;
  g.currentCat = g.deck[g.deckIndex].cat;
  broadcast(room);
  setRoomTimer(room, () => {
    if (room.game !== g || g.phase !== 'running') return;
    charadesEnd(room, g);
  }, durationSec * 1000);
  return { ok: true };
};

function charadesAdvance(room, g) {
  g.deckIndex += 1;
  if (g.deckIndex >= g.deck.length) {
    g.deck = shuffle(DATA.CHARADES);
    g.deckIndex = 0;
  }
  g.currentWord = g.deck[g.deckIndex].word;
  g.currentCat = g.deck[g.deckIndex].cat;
}

function charadesEnd(room, g) {
  if (room.game !== g) return;
  g.phase = 'result';
  broadcast(room);
  celebrate(room, `🤸 몸으로 말해요: 정답 ${g.score.correct}개 · 패스 ${g.score.pass}개`);
}

games.charadesCorrect = function (room, g) {
  if (g.phase !== 'running') return { ok: false, error: '지금은 진행 중이 아니에요.' };
  g.score.correct += 1;
  charadesAdvance(room, g);
  broadcast(room);
  return { ok: true };
};
games.charadesPass = function (room, g) {
  if (g.phase !== 'running') return { ok: false, error: '지금은 진행 중이 아니에요.' };
  g.score.pass += 1;
  charadesAdvance(room, g);
  broadcast(room);
  return { ok: true };
};
games.charadesEnd = function (room, g) {
  if (g.phase !== 'running') return { ok: false, error: '진행 중일 때만 종료할 수 있어요.' };
  clearRoomTimers(room);
  charadesEnd(room, g);
  return { ok: true };
};

games.charadesCheer = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'charades') return { ok: false, error: '지금은 응원할 수 없어요.' };
  if (g.phase !== 'running') return { ok: false, error: '게임이 진행 중일 때만 응원할 수 있어요.' };
  const kind = String(payload.kind || '');
  if (!CHEER_KINDS.includes(kind)) return { ok: false, error: '응원 종류가 올바르지 않아요.' };
  const now = Date.now();
  if (now - (p.lastCheerAt || 0) < 100) return { ok: false, slow: true };
  p.lastCheerAt = now;
  g.cheer[kind] = (g.cheer[kind] || 0) + 1;
  broadcastThrottled(room);
  return { ok: true };
};

/* ---- 13. 금기어 · 비밀 미션 ---- */
function assignSecretTo(room, p, poolState) {
  const pool = poolState || shuffle(DATA.SECRET_MISSIONS);
  const used = new Set(Object.values(room.secrets).map(m => m.text));
  let cand = pool.find(m => !used.has(m.text));
  if (!cand) cand = pickOne(DATA.SECRET_MISSIONS);
  room.secrets[p.id] = { type: cand.type, emoji: cand.emoji, text: cand.text };
}

games.secretAssign = function (room, g) {
  const conn = connectedParticipants(room);
  const ps = conn.length ? conn : [...room.participants.values()];
  if (!ps.length) return { ok: false, error: '접속한 참가자가 없어요.' };
  const pool = shuffle(DATA.SECRET_MISSIONS);
  let pi = 0;
  room.secrets = {};
  g.checked = {};
  for (const p of ps) {
    const m = pool[pi % pool.length];
    pi += 1;
    room.secrets[p.id] = { type: m.type, emoji: m.emoji, text: m.text };
  }
  g.phase = 'active';
  g.assigned = ps.length;
  g.summary = null;
  broadcast(room);
  emitYouAll(room);
  return { ok: true, assigned: ps.length };
};

games.secretAck = function (room, p) {
  const g = room.game;
  if (g.type !== 'secret' || g.phase !== 'active') return { ok: false, error: '지금은 비밀 미션 시간이 아니에요.' };
  if (!room.secrets[p.id]) return { ok: false, error: '배정된 미션이 없어요.' };
  g.checked[p.id] = true;
  emitYou(room, p);
  broadcastThrottled(room);
  return { ok: true };
};

games.secretRevealAll = function (room, g) {
  if (g.phase !== 'active') return { ok: false, error: '먼저 비밀 미션을 배정해 주세요.' };
  g.phase = 'result';
  g.summary = Object.entries(room.secrets).map(([pid, m]) => ({
    pid, name: room.participants.get(pid)?.name || '?',
    type: m.type, emoji: m.emoji, text: m.text,
    checked: !!g.checked[pid]
  })).sort((a, b) => a.name.localeCompare(b.name));
  broadcast(room);
  return { ok: true };
};

/* ---- 14. 텔레파시 ---- */
games.telepathyStart = function (room, g) {
  g.round += 1;
  g.phase = 'pick';
  g.picks = {};
  g.counts = null;
  g.top = null;
  g.allSame = false;
  g.awards = null;
  broadcast(room);
  return { ok: true };
};

games.telepathyPick = function (room, p, payload) {
  const g = room.game;
  if (g.type !== 'telepathy') return { ok: false, error: '지금은 텔레파시 게임이 아니에요.' };
  if (g.phase !== 'pick') return { ok: false, error: '지금은 선택할 수 없어요.' };
  const num = clampInt(payload.num, DATA.TELEPATHY_RANGE.min, DATA.TELEPATHY_RANGE.max, -1);
  if (num < 0) return { ok: false, error: '1~10 사이 숫자를 골라 주세요.' };
  if (g.picks[p.id]) return { ok: true, already: true, num: g.picks[p.id] };
  g.picks[p.id] = num;
  broadcastThrottled(room);
  return { ok: true, num };
};

games.telepathyReveal = function (room, g) {
  if (g.phase !== 'pick') return { ok: false, error: '공개할 선택이 없어요.' };
  const entries = Object.entries(g.picks);
  if (!entries.length) return { ok: false, error: '아직 아무도 선택하지 않았어요.' };
  const counts = {};
  for (let i = DATA.TELEPATHY_RANGE.min; i <= DATA.TELEPATHY_RANGE.max; i++) counts[i] = 0;
  for (const [, num] of entries) counts[num] += 1;
  const max = Math.max(...Object.values(counts));
  const top = Object.keys(counts).filter(k => counts[k] === max).map(Number);
  const connCount = connectedParticipants(room).length;
  const allSame = entries.length === connCount && top.length === 1;
  const awards = [];
  for (const [pid, num] of entries) {
    const p = room.participants.get(pid);
    if (!p) continue;
    let pts = 0;
    if (allSame) pts = 10;
    else if (top.includes(num)) pts = 5;
    if (pts) {
      addScore(room, p, pts);
      emitYou(room, p);
      toast(room, pid, `🧠 텔레파시 ${pts}점 획득!`, 'win');
    }
    awards.push({ pid, name: p.name, num, pts });
  }
  g.counts = counts;
  g.top = top;
  g.allSame = allSame;
  g.awards = awards;
  g.phase = 'result';
  broadcast(room);
  if (allSame) celebrate(room, `🧠 텔레파시 성공! 모두 ${top[0]}번!`);
  return { ok: true };
};

/* ---- 15. 랜덤 팀 빌딩 & 주사위 ---- */
function setupTeams(room, count) {
  count = clampInt(count, 0, 8, 0);
  if (count === 1) count = 2;
  if (count === 0) {
    room.teams = [];
    for (const p of room.participants.values()) p.teamId = null;
    return 0;
  }
  room.teams = [];
  for (let i = 0; i < count; i++) {
    room.teams.push({ id: 't' + (i + 1), name: (i + 1) + '팀', color: TEAM_COLORS[i % TEAM_COLORS.length], score: 0 });
  }
  for (const p of room.participants.values()) p.teamId = null;
  const conn = shuffle(connectedParticipants(room));
  conn.forEach((p, i) => { p.teamId = room.teams[i % count].id; });
  return room.teams.length;
}

games.teamsShuffle = function (room, payload) {
  const conn = connectedParticipants(room);
  if (conn.length < 2) return { ok: false, error: '팀을 나누려면 2명 이상 접속해야 해요.' };
  const count = clampInt(payload.teamCount, 2, 8, 2);
  const n = setupTeams(room, Math.min(count, conn.length));
  emitYouAll(room);
  broadcast(room);
  return { ok: true, teamCount: n };
};

games.diceRoll = function (room, g, payload) {
  const kind = String(payload.dice || payload.kind || '');
  if (!DICE_KINDS.includes(kind)) return { ok: false, error: '주사위 종류가 올바르지 않아요.' };
  const list = DATA.DICE[kind];
  const item = pickOne(list);
  g.dice = { kind, item, round: g.dice ? g.dice.round + 1 : 1, at: Date.now() };
  broadcast(room);
  return { ok: true, item };
};

/* ------------------------------------------------------------------ */
/*  진행자 액션 라우터                                                 */
/* ------------------------------------------------------------------ */
function handleHostAction(room, socket, action, payload) {
  payload = payload && typeof payload === 'object' ? payload : {};
  if (typeof action !== 'string') return { ok: false, error: '알 수 없는 요청이에요.' };
  if (room.locked && action !== 'host:unlock') {
    return { ok: false, error: '🔒 화면이 잠겨 있어요. PIN으로 잠금을 풀어 주세요.', locked: true };
  }
  room.lastActiveAt = Date.now();

  const selectGame = type => {
    if (type == null || type === '' || type === 'lobby' || type === 'none') {
      room.game = initGame(room, null);
    } else {
      if (!GAME_KEYS.includes(type)) return { ok: false, error: '알 수 없는 게임이에요.' };
      room.game = initGame(room, type);
    }
    emitYouAll(room);
    broadcast(room);
    return { ok: true, type: room.game.type };
  };

  const g = room.game;

  switch (action) {
    /* --- 기본 --- */
    case 'host:lock':
      room.locked = true;
      broadcast(room);
      return { ok: true };
    case 'host:unlock': {
      const pin = String(payload.pin || '');
      if (pin !== room.hostPin) return { ok: false, error: 'PIN이 올바르지 않아요.' };
      room.locked = false;
      broadcast(room);
      return { ok: true };
    }
    case 'host:setPin': {
      const pin = String(payload.pin || '');
      if (!/^\d{4,8}$/.test(pin)) return { ok: false, error: 'PIN은 숫자 4~8자리로 정해 주세요.' };
      room.hostPin = pin;
      return { ok: true };
    }
    case 'preset:set': {
      if (!PRESET_KEYS.includes(payload.preset)) return { ok: false, error: '알 수 없는 프리셋이에요.' };
      room.preset = payload.preset;
      if (room.game.type === 'roulette' && !room.game.spinning && !room.game.result) {
        room.game.items = (DATA.ROULETTE_TEMPLATES[room.preset] || DATA.ROULETTE_TEMPLATES.all).slice();
      }
      broadcast(room);
      return { ok: true };
    }
    case 'game:select':
      return selectGame(payload.type);
    case 'celebrate':
      celebrate(room, cleanText(payload.text, 60) || '🎉 축하합니다!');
      return { ok: true };

    /* --- 팀 · 점수판 --- */
    case 'teams:setup': {
      const conn = connectedParticipants(room);
      const want = clampInt(payload.count, 0, 8, 0);
      if (want > 0 && conn.length < 2) return { ok: false, error: '팀을 나누려면 2명 이상 접속해야 해요.' };
      const n = setupTeams(room, want === 0 ? 0 : Math.min(want, Math.max(2, conn.length)));
      if (room.game && room.game.type === 'teambuild') {
        room.game.phase = n ? 'teams' : 'idle';
      }
      emitYouAll(room);
      broadcast(room);
      return { ok: true, teamCount: n };
    }
    case 'teams:score': {
      const t = findTeam(room, String(payload.teamId || ''));
      if (!t) return { ok: false, error: '팀을 찾을 수 없어요.' };
      const delta = clampInt(payload.delta, -100, 100, 0);
      t.score = Math.max(0, t.score + delta);
      broadcast(room);
      return { ok: true, score: t.score };
    }
    case 'teams:resetScores': {
      for (const t of room.teams) t.score = 0;
      for (const p of room.participants.values()) p.score = 0;
      broadcast(room);
      emitYouAll(room);
      return { ok: true };
    }
    case 'teams:declareWinner': {
      if (!room.teams.length) return { ok: false, error: '아직 팀이 없어요. 먼저 팀을 만들어 주세요.' };
      let t = payload.teamId ? findTeam(room, String(payload.teamId)) : null;
      if (!t) t = room.teams.slice().sort((a, b) => b.score - a.score)[0];
      if (!t) return { ok: false, error: '팀을 찾을 수 없어요.' };
      room.winner = { teamId: t.id, name: t.name, color: t.color, score: t.score, at: Date.now() };
      broadcast(room);
      celebrate(room, `🏆 우승: ${t.name} (${t.score}점)!`);
      return { ok: true, winner: room.winner };
    }
    case 'teams:clearWinner':
      room.winner = null;
      broadcast(room);
      return { ok: true };

    /* --- 1. 럭키 --- */
    case 'lucky:draw':
      if (g.type !== 'lucky') return { ok: false, error: '먼저 럭키 추첨 게임을 선택해 주세요.' };
      if (g.drawing) return { ok: false, error: '이미 뽑는 중이에요!' };
      return games.luckyDraw(room, g, payload);
    case 'lucky:setCount': {
      if (g.type !== 'lucky') return { ok: false, error: '먼저 럭키 추첨 게임을 선택해 주세요.' };
      g.winnerCount = clampInt(payload.count, 1, 10, 1);
      broadcast(room);
      return { ok: true };
    }
    case 'lucky:reset': {
      if (g.type !== 'lucky') return { ok: false, error: '먼저 럭키 추첨 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      room.game = initGame(room, 'lucky');
      broadcast(room);
      return { ok: true };
    }

    /* --- 2. 룰렛 --- */
    case 'roulette:spin':
      if (g.type !== 'roulette') return { ok: false, error: '먼저 룰렛 게임을 선택해 주세요.' };
      if (g.spinning) return { ok: false, error: '룰렛이 이미 돌고 있어요!' };
      return games.rouletteSpin(room, g, payload);
    case 'roulette:setItems': {
      if (g.type !== 'roulette') return { ok: false, error: '먼저 룰렛 게임을 선택해 주세요.' };
      if (g.spinning) return { ok: false, error: '돌아가는 중에는 바꿀 수 없어요.' };
      const items = (Array.isArray(payload.items) ? payload.items : [])
        .map(s => cleanText(s, 24)).filter(Boolean).slice(0, 12);
      if (items.length < 2) return { ok: false, error: '항목을 2개 이상 입력해 주세요.' };
      g.items = items;
      g.phase = 'idle';
      g.result = null;
      broadcast(room);
      return { ok: true, items };
    }
    case 'roulette:template': {
      if (g.type !== 'roulette') return { ok: false, error: '먼저 룰렛 게임을 선택해 주세요.' };
      if (g.spinning) return { ok: false, error: '돌아가는 중에는 바꿀 수 없어요.' };
      const key = PRESET_KEYS.includes(payload.preset) ? payload.preset : room.preset;
      g.items = (DATA.ROULETTE_TEMPLATES[key] || DATA.ROULETTE_TEMPLATES.all).slice();
      g.phase = 'idle';
      g.result = null;
      broadcast(room);
      return { ok: true, items: g.items };
    }
    case 'roulette:reset': {
      if (g.type !== 'roulette') return { ok: false, error: '먼저 룰렛 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      const items = g.items.slice();
      room.game = initGame(room, 'roulette');
      room.game.items = items;
      broadcast(room);
      return { ok: true };
    }

    /* --- 3. 카드 --- */
    case 'cards:deal': {
      if (g.type !== 'cards') return { ok: false, error: '먼저 카드 게임을 선택해 주세요.' };
      dealCards(room, g, payload.total || 16);
      broadcast(room);
      return { ok: true };
    }
    case 'cards:reset': {
      if (g.type !== 'cards') return { ok: false, error: '먼저 카드 게임을 선택해 주세요.' };
      dealCards(room, g, g.total || 16);
      broadcast(room);
      return { ok: true };
    }

    /* --- 4. 연타 --- */
    case 'speedtap:start':
      if (g.type !== 'speedtap') return { ok: false, error: '먼저 연타 배틀을 선택해 주세요.' };
      return games.speedtapStart(room, g, payload);
    case 'speedtap:reset': {
      if (g.type !== 'speedtap') return { ok: false, error: '먼저 연타 배틀을 선택해 주세요.' };
      clearRoomTimers(room);
      const durationMs = g.durationMs;
      room.game = initGame(room, 'speedtap');
      room.game.durationMs = durationMs;
      broadcast(room);
      return { ok: true };
    }

    /* --- 5. 신호등 --- */
    case 'traffic:start':
      if (g.type !== 'traffic') return { ok: false, error: '먼저 신호등 게임을 선택해 주세요.' };
      return games.trafficStart(room, g, payload);
    case 'traffic:reset': {
      if (g.type !== 'traffic') return { ok: false, error: '먼저 신호등 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      room.game = initGame(room, 'traffic');
      broadcast(room);
      return { ok: true };
    }

    /* --- 6. N초 --- */
    case 'timer:setTarget': {
      if (g.type !== 'timer') return { ok: false, error: '먼저 N초 맞추기 게임을 선택해 주세요.' };
      if (g.phase === 'countdown' || g.phase === 'running') return { ok: false, error: '진행 중에는 바꿀 수 없어요.' };
      g.targetSec = clampInt(payload.targetSec, 3, 60, 10);
      g.phase = 'idle';
      broadcast(room);
      return { ok: true, targetSec: g.targetSec };
    }
    case 'timer:start':
      if (g.type !== 'timer') return { ok: false, error: '먼저 N초 맞추기 게임을 선택해 주세요.' };
      if (g.phase === 'countdown' || g.phase === 'running') return { ok: false, error: '이미 진행 중이에요!' };
      return games.timerStart(room, g, payload);
    case 'timer:reset': {
      if (g.type !== 'timer') return { ok: false, error: '먼저 N초 맞추기 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      const targetSec = g.targetSec;
      room.game = initGame(room, 'timer');
      room.game.targetSec = targetSec;
      broadcast(room);
      return { ok: true };
    }

    /* --- 7. 폭탄 --- */
    case 'bomb:start':
      if (g.type !== 'bomb') return { ok: false, error: '먼저 폭탄 돌리기 게임을 선택해 주세요.' };
      if (g.phase === 'active') return { ok: false, error: '폭탄이 이미 돌고 있어요!' };
      return games.bombStart(room, g, payload);
    case 'bomb:reset': {
      if (g.type !== 'bomb') return { ok: false, error: '먼저 폭탄 돌리기 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      room.game = initGame(room, 'bomb');
      broadcast(room);
      return { ok: true };
    }

    /* --- 8. OX --- */
    case 'ox:start': {
      if (g.type !== 'ox') return { ok: false, error: '먼저 OX 퀴즈를 선택해 주세요.' };
      return games.oxStart(room, g, payload);
    }
    case 'ox:next': {
      if (g.type !== 'ox') return { ok: false, error: '먼저 OX 퀴즈를 선택해 주세요.' };
      return games.oxStart(room, g, { timeSec: payload.timeSec });
    }
    case 'ox:reveal': {
      if (g.type !== 'ox') return { ok: false, error: '먼저 OX 퀴즈를 선택해 주세요.' };
      if (g.phase !== 'question') return { ok: false, error: '진행 중인 문제가 없어요.' };
      clearRoomTimers(room);
      revealOx(room, g);
      return { ok: true };
    }
    case 'ox:addQuestion': {
      if (g.type !== 'ox') return { ok: false, error: '먼저 OX 퀴즈를 선택해 주세요.' };
      const q = cleanText(payload.q, 120);
      const a = String(payload.a || '').toUpperCase();
      if (!q) return { ok: false, error: '문제 내용을 입력해 주세요.' };
      if (a !== 'O' && a !== 'X') return { ok: false, error: '정답은 O 또는 X로 골라 주세요.' };
      room.oxQuestions.push({ q, a, note: cleanText(payload.note, 120), custom: true });
      broadcast(room);
      return { ok: true, total: room.oxQuestions.length };
    }
    case 'ox:reset': {
      if (g.type !== 'ox') return { ok: false, error: '먼저 OX 퀴즈를 선택해 주세요.' };
      clearRoomTimers(room);
      room.cursors.ox = 0;
      room.game = initGame(room, 'ox');
      broadcast(room);
      return { ok: true };
    }

    /* --- 9·10. 초성 / 이모지 --- */
    case 'text:start': {
      if (g.type !== 'choseong' && g.type !== 'emoji') return { ok: false, error: '먼저 초성·이모지 퀴즈를 선택해 주세요.' };
      return games.textStart(room, g, payload);
    }
    case 'text:next': {
      if (g.type !== 'choseong' && g.type !== 'emoji') return { ok: false, error: '먼저 초성·이모지 퀴즈를 선택해 주세요.' };
      return games.textStart(room, g, {});
    }
    case 'text:hint': {
      if (g.type !== 'choseong' && g.type !== 'emoji') return { ok: false, error: '먼저 초성·이모지 퀴즈를 선택해 주세요.' };
      if (g.phase !== 'question') return { ok: false, error: '진행 중인 문제가 없어요.' };
      return games.textHint(room, g);
    }
    case 'text:reveal': {
      if (g.type !== 'choseong' && g.type !== 'emoji') return { ok: false, error: '먼저 초성·이모지 퀴즈를 선택해 주세요.' };
      return games.textReveal(room, g);
    }
    case 'text:reset': {
      if (g.type !== 'choseong' && g.type !== 'emoji') return { ok: false, error: '먼저 초성·이모지 퀴즈를 선택해 주세요.' };
      clearRoomTimers(room);
      room.cursors[g.type] = 0;
      room.game = initGame(room, g.type);
      broadcast(room);
      return { ok: true };
    }

    /* --- 11. 밸런스 --- */
    case 'balance:start': {
      if (g.type !== 'balance') return { ok: false, error: '먼저 밸런스 게임을 선택해 주세요.' };
      return games.balanceStart(room, g, payload);
    }
    case 'balance:next': {
      if (g.type !== 'balance') return { ok: false, error: '먼저 밸런스 게임을 선택해 주세요.' };
      return games.balanceStart(room, g, {});
    }
    case 'balance:reveal': {
      if (g.type !== 'balance') return { ok: false, error: '먼저 밸런스 게임을 선택해 주세요.' };
      return games.balanceReveal(room, g);
    }
    case 'balance:reset': {
      if (g.type !== 'balance') return { ok: false, error: '먼저 밸런스 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      room.cursors.balance = 0;
      room.game = initGame(room, 'balance');
      broadcast(room);
      return { ok: true };
    }

    /* --- 12. 몸으로 말해요 --- */
    case 'charades:start':
      if (g.type !== 'charades') return { ok: false, error: '먼저 몸으로 말해요를 선택해 주세요.' };
      if (g.phase === 'running') return { ok: false, error: '이미 진행 중이에요!' };
      return games.charadesStart(room, g, payload);
    case 'charades:correct':
      if (g.type !== 'charades') return { ok: false, error: '먼저 몸으로 말해요를 선택해 주세요.' };
      return games.charadesCorrect(room, g);
    case 'charades:pass':
      if (g.type !== 'charades') return { ok: false, error: '먼저 몸으로 말해요를 선택해 주세요.' };
      return games.charadesPass(room, g);
    case 'charades:end':
      if (g.type !== 'charades') return { ok: false, error: '먼저 몸으로 말해요를 선택해 주세요.' };
      return games.charadesEnd(room, g);
    case 'charades:reset': {
      if (g.type !== 'charades') return { ok: false, error: '먼저 몸으로 말해요를 선택해 주세요.' };
      clearRoomTimers(room);
      room.game = initGame(room, 'charades');
      broadcast(room);
      return { ok: true };
    }

    /* --- 13. 비밀 미션 --- */
    case 'secret:assign':
      if (g.type !== 'secret') return { ok: false, error: '먼저 비밀 미션 게임을 선택해 주세요.' };
      return games.secretAssign(room, g);
    case 'secret:revealAll':
      if (g.type !== 'secret') return { ok: false, error: '먼저 비밀 미션 게임을 선택해 주세요.' };
      return games.secretRevealAll(room, g);
    case 'secret:reset': {
      if (g.type !== 'secret') return { ok: false, error: '먼저 비밀 미션 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      room.secrets = {};
      room.game = initGame(room, 'secret');
      broadcast(room);
      emitYouAll(room);
      return { ok: true };
    }

    /* --- 14. 텔레파시 --- */
    case 'telepathy:start':
      if (g.type !== 'telepathy') return { ok: false, error: '먼저 텔레파시 게임을 선택해 주세요.' };
      if (g.phase === 'pick') return { ok: false, error: '이미 선택 중이에요!' };
      return games.telepathyStart(room, g);
    case 'telepathy:next':
      if (g.type !== 'telepathy') return { ok: false, error: '먼저 텔레파시 게임을 선택해 주세요.' };
      return games.telepathyStart(room, g);
    case 'telepathy:reveal':
      if (g.type !== 'telepathy') return { ok: false, error: '먼저 텔레파시 게임을 선택해 주세요.' };
      return games.telepathyReveal(room, g);
    case 'telepathy:reset': {
      if (g.type !== 'telepathy') return { ok: false, error: '먼저 텔레파시 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      room.game = initGame(room, 'telepathy');
      broadcast(room);
      return { ok: true };
    }

    /* --- 15. 팀 빌딩 · 주사위 --- */
    case 'teambuild:shuffle': {
      if (g.type !== 'teambuild') return { ok: false, error: '먼저 팀 빌딩 게임을 선택해 주세요.' };
      const r = games.teamsShuffle(room, payload);
      if (!r.ok) return r;
      game_teambuild_mark(room);
      return r;
    }
    case 'teambuild:roll': {
      if (g.type !== 'teambuild') return { ok: false, error: '먼저 팀 빌딩 게임을 선택해 주세요.' };
      return games.diceRoll(room, g, payload);
    }
    case 'teambuild:reset': {
      if (g.type !== 'teambuild') return { ok: false, error: '먼저 팀 빌딩 게임을 선택해 주세요.' };
      clearRoomTimers(room);
      room.game = initGame(room, 'teambuild');
      room.game.phase = room.teams.length ? 'teams' : 'idle';
      broadcast(room);
      return { ok: true };
    }

    default:
      return { ok: false, error: '알 수 없는 진행자 동작이에요: ' + action };
  }
}

function game_teambuild_mark(room) {
  const g = room.game;
  if (g && g.type === 'teambuild') {
    g.phase = room.teams.length ? 'teams' : 'idle';
    broadcast(room);
  }
}

/* ------------------------------------------------------------------ */
/*  Socket.IO 연결 처리                                                */
/* ------------------------------------------------------------------ */
function baseInfo(room, base) {
  return {
    code: room.code,
    joinUrl: room.joinUrl,
    pin: room.hostPin,
    qrDataUrl: room.qrDataUrl
  };
}

async function ensureQr(room, base) {
  const url = base + '/?room=' + room.code;
  if (room.joinUrl !== url || !room.qrDataUrl) {
    room.joinUrl = url;
    room.qrDataUrl = await QRCode.toDataURL(url, {
      margin: 2, width: 720, errorCorrectionLevel: 'M',
      color: { dark: '#0F1322', light: '#FFFFFF' }
    });
  }
  return room.qrDataUrl;
}

io.on('connection', socket => {
  /* --- 시계 동기화 (클라이언트 반응속도·스톱워치 계산용) --- */
  socket.on('sync:ping', (payload, cb) => {
    const res = { t0: payload && payload.t0, t1: Date.now() };
    if (typeof cb === 'function') cb(res);
    else socket.emit('sync:pong', res);
  });

  /* --- 진행자: 방 생성 --- */
  socket.on('host:create', async (payload, cb) => {
    if (typeof payload === 'function') { cb = payload; payload = {}; }
    const respond = typeof cb === 'function' ? cb : () => {};
    try {
      payload = payload || {};
      if (rooms.size >= MAX_ROOMS) {
        cleanupRooms();
        if (rooms.size >= MAX_ROOMS) return respond({ ok: false, error: '방이 너무 많아요. 잠시 후 다시 시도해 주세요.' });
      }
      let pin = String(payload.pin || '').trim();
      if (pin && !/^\d{4,8}$/.test(pin)) return respond({ ok: false, error: 'PIN은 숫자 4~8자리로 정해 주세요.' });
      const room = createRoom(pin || DEFAULT_HOST_PIN, payload.preset);
      socket.data.hostOf = room.code;
      socket.data.roomCode = null;
      socket.data.pid = null;
      socket.join('host:' + room.code);
      socket.join('room:' + room.code);
      room.hostSocketIds.add(socket.id);
      await ensureQr(room, baseUrlFromSocket(socket));
      broadcast(room);
      respond({ ok: true, ...baseInfo(room, baseUrlFromSocket(socket)), state: publicState(room) });
    } catch (e) {
      console.error('[host:create]', e);
      respond({ ok: false, error: '방 생성에 실패했어요.' });
    }
  });

  /* --- 진행자: 방 재접속 --- */
  socket.on('host:resume', async (payload, cb) => {
    if (typeof payload === 'function') { cb = payload; payload = {}; }
    const respond = typeof cb === 'function' ? cb : () => {};
    try {
      payload = payload || {};
      const code = String(payload.code || '').trim();
      const pin = String(payload.pin || '').trim();
      const room = rooms.get(code);
      if (!room) return respond({ ok: false, error: '방을 찾을 수 없어요. 새 방을 만들어 주세요.' });
      if (pin !== room.hostPin) return respond({ ok: false, error: 'PIN이 올바르지 않아요.', code: 'BAD_PIN' });
      socket.data.hostOf = room.code;
      socket.data.roomCode = null;
      socket.data.pid = null;
      socket.join('host:' + room.code);
      socket.join('room:' + room.code);
      room.hostSocketIds.add(socket.id);
      room.lastActiveAt = Date.now();
      await ensureQr(room, baseUrlFromSocket(socket));
      broadcast(room);
      respond({ ok: true, ...baseInfo(room, baseUrlFromSocket(socket)), state: publicState(room) });
    } catch (e) {
      console.error('[host:resume]', e);
      respond({ ok: false, error: '재접속에 실패했어요.' });
    }
  });

  /* --- 진행자: 액션 --- */
  socket.on('host:action', (payload, cb) => {
    if (typeof payload === 'function') { cb = payload; payload = {}; }
    const respond = typeof cb === 'function' ? cb : () => {};
    try {
      payload = payload || {};
      const code = socket.data.hostOf;
      const room = code ? rooms.get(code) : null;
      if (!room) return respond({ ok: false, error: '진행자 방을 찾을 수 없어요. 화면을 새로고침해 주세요.' });
      const res = handleHostAction(room, socket, payload.action, payload.payload);
      respond(res && typeof res === 'object' ? res : { ok: true });
    } catch (e) {
      console.error('[host:action]', e);
      respond({ ok: false, error: '서버 오류가 발생했어요.' });
    }
  });

  /* --- 참가자: 입장 / 재접속 --- */
  socket.on('player:join', (payload, cb) => {
    if (typeof payload === 'function') { cb = payload; payload = {}; }
    const respond = typeof cb === 'function' ? cb : () => {};
    try {
      payload = payload || {};
      const code = String(payload.code || '').trim();
      const room = rooms.get(code);
      if (!room) return respond({ ok: false, error: '방을 찾을 수 없어요. QR을 다시 찍어 주세요.' });

      const pid = String(payload.pid || '').trim();
      let name = cleanText(payload.name, 12);
      let p = null;

      if (pid && room.participants.has(pid)) {
        p = room.participants.get(pid);
        if (name && name !== p.name && !nameTaken(room, name, p.id)) p.name = name;
        if (p.socketId && p.socketId !== socket.id) {
          const old = io.sockets.sockets.get(p.socketId);
          if (old) {
            old.emit('kick', { reason: '다른 창에서 같은 닉네임으로 접속했어요.' });
            old.leave('room:' + code);
            old.data.roomCode = null;
            old.data.pid = null;
          }
        }
        p.connected = true;
        p.socketId = socket.id;
        if (!p.teamId && room.teams.length) autoAssignTeam(room, p);
      } else {
        if (!name) return respond({ ok: false, error: '닉네임을 입력해 주세요.' });
        if (nameTaken(room, name)) return respond({ ok: false, error: '이미 사용 중인 닉네임이에요. 다른 이름으로 해 주세요.', code: 'NAME_TAKEN' });
        if (room.participants.size >= MAX_PARTICIPANTS) return respond({ ok: false, error: '참가 정원이 가득 찼어요.' });
        p = {
          id: crypto.randomBytes(6).toString('hex'),
          name, teamId: null, score: 0, connected: true, socketId: socket.id,
          joinedAt: Date.now(), lastAnswerAt: 0, lastCheerAt: 0
        };
        room.participants.set(p.id, p);
        const wantTeam = String(payload.teamId || '');
        if (room.teams.some(t => t.id === wantTeam)) p.teamId = wantTeam;
        else if (room.teams.length) autoAssignTeam(room, p);
      }

      socket.leave('room:' + code);
      socket.data.hostOf = null;
      socket.data.roomCode = code;
      socket.data.pid = p.id;
      socket.join('room:' + code);

      if (room.game.type === 'secret' && room.game.phase === 'active' && !room.secrets[p.id]) {
        assignSecretTo(room, p);
      }
      room.lastActiveAt = Date.now();
      broadcastThrottled(room);
      emitYou(room, p);
      respond({
        ok: true, pid: p.id,
        state: publicState(room), you: youView(room, p),
        joinUrl: room.joinUrl
      });
    } catch (e) {
      console.error('[player:join]', e);
      respond({ ok: false, error: '입장에 실패했어요. 다시 시도해 주세요.' });
    }
  });

  /* --- 참가자 액션 (공통 래퍼) --- */
  const playerEvent = (name, fn) => {
    socket.on(name, (payload, cb) => {
      if (typeof payload === 'function') { cb = payload; payload = {}; }
      const respond = typeof cb === 'function' ? cb : () => {};
      try {
        const code = socket.data.roomCode;
        const room = code ? rooms.get(code) : null;
        if (!room) return respond({ ok: false, error: '방을 찾을 수 없어요.' });
        const p = room.participants.get(socket.data.pid);
        if (!p || p.socketId !== socket.id) return respond({ ok: false, error: '다시 입장해 주세요.' });
        if (room.locked) { /* 잠금은 진행자 화면 보호용이며 참가자 입력은 계속 허용 */ }
        room.lastActiveAt = Date.now();
        const res = fn(room, p, payload || {}, socket);
        respond(res && typeof res === 'object' ? res : { ok: true });
      } catch (e) {
        console.error('[' + name + ']', e);
        respond({ ok: false, error: '서버 오류가 발생했어요.' });
      }
    });
  };

  playerEvent('card:flip', games.cardFlip);
  playerEvent('speedtap:tap', games.speedtapTap);
  playerEvent('traffic:tap', games.trafficTap);
  playerEvent('timer:stop', games.timerStop);
  playerEvent('bomb:pass', (room, p) => games.bombPass(room, p));
  playerEvent('ox:answer', games.oxAnswer);
  playerEvent('text:answer', games.textAnswer);
  playerEvent('balance:vote', games.balanceVote);
  playerEvent('charades:cheer', games.charadesCheer);
  playerEvent('secret:ack', (room, p) => games.secretAck(room, p));
  playerEvent('telepathy:pick', games.telepathyPick);

  /* --- 접속 해제 --- */
  socket.on('disconnect', () => {
    try {
      const code = socket.data.roomCode;
      if (code) {
        const room = rooms.get(code);
        if (room) {
          const p = room.participants.get(socket.data.pid);
          if (p && p.socketId === socket.id) {
            p.connected = false;
            p.socketId = null;
            passBombIfHolderLeft(room, p);
            broadcastThrottled(room);
          }
        }
      }
      const hcode = socket.data.hostOf;
      if (hcode) {
        const r = rooms.get(hcode);
        if (r) r.hostSocketIds.delete(socket.id);
      }
    } catch (e) {
      console.error('[disconnect]', e);
    }
  });
});

function nameTaken(room, name, exceptId) {
  for (const p of room.participants.values()) {
    if (p.id !== exceptId && p.name === name) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/*  빈 방 정리 타이머                                                  */
/* ------------------------------------------------------------------ */
function cleanupRooms() {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    const hasConn = [...room.participants.values()].some(p => p.connected);
    const hasHost = room.hostSocketIds.size > 0;
    if (!hasConn && !hasHost && now - room.lastActiveAt > EMPTY_ROOM_TTL_MS) {
      destroyRoom(room);
    } else if (!hasConn && !hasHost && room.participants.size === 0 && now - room.createdAt > 10 * 60 * 1000) {
      destroyRoom(room);
    }
  }
}
const cleanupTimer = setInterval(cleanupRooms, 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();

/* ------------------------------------------------------------------ */
/*  서버 기동                                                          */
/* ------------------------------------------------------------------ */
if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log('==============================================================');
    console.log(' 🎉 MC 파티 스테이지 — QR 실시간 동시접속 15종 게임 서버');
    console.log(` ▶ 진행자(MC) 화면 : http://localhost:${PORT}/host`);
    console.log(` ▶ 참가자 화면     : http://localhost:${PORT}/  (QR 스캔 시 ?room=코드 자동 입력)`);
    console.log(` ▶ 헬스 체크       : http://localhost:${PORT}/api/health`);
    console.log(` ▶ 기본 진행자 PIN : ${DEFAULT_HOST_PIN}`);
    console.log('==============================================================');
  });
}

module.exports = { app, server, io, rooms, createRoom, destroyRoom, publicState, handleHostAction };
