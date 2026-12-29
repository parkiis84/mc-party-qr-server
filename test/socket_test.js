'use strict';

/* =====================================================================
 *  MC 파티 스테이지 — 자동 통합 테스트 (HTTP + QR + Socket.IO 20종)
 *  실행: npm test   (서버를 자식 프로세스로 띄워 테스트 후 종료)
 * ===================================================================== */

const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = Number(process.env.TEST_PORT) || 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const DATA = require('../public/data/games_data.js');

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed += 1; return; }
  throw new Error('ASSERT FAIL: ' + msg);
}
function section(name) { console.log('\n■ ' + name); }

const sleep = ms => new Promise(r => setTimeout(r, ms));

function httpGet(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(BASE + urlPath, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => { req.destroy(new Error('timeout ' + urlPath)); });
  });
}

async function waitFor(fn, label, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (fn()) return true; } catch (e) { /* retry */ }
    await sleep(15);
  }
  throw new Error('WAIT TIMEOUT: ' + label);
}

function connect() {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { transports: ['websocket'], forceNew: true, reconnection: false });
    s.state = null;
    s.you = null;
    s.celebrates = [];
    s.booms = [];
    s.toasts = [];
    s.contentUpdates = [];
    s.on('room:update', st => { s.state = st; });
    s.on('content:update', c => { s.contentUpdates.push(c); });
    s.on('you:update', y => { s.you = y; });
    s.on('celebrate', ev => { s.celebrates.push(ev); });
    s.on('bomb:boom', ev => { s.booms.push(ev); });
    s.on('toast', t => { s.toasts.push(t); });
    const t = setTimeout(() => reject(new Error('socket connect timeout')), 5000);
    s.on('connect', () => { clearTimeout(t); resolve(s); });
    s.on('connect_error', e => { clearTimeout(t); reject(e); });
  });
}
function emitAck(sock, event, payload) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('ack timeout: ' + event)), 5000);
    sock.emit(event, payload, res => { clearTimeout(t); resolve(res); });
  });
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), HOST_PIN: '2580' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', d => { out += d.toString(); });
    child.stderr.on('data', d => { out += d.toString(); process.stderr.write('[server stderr] ' + d.toString()); });
    child.on('exit', code => { if (code && code !== 0 && !child._killed) console.error('server exited early', code, out); });
    resolve(child);
  });
}

async function main() {
  const server = await startServer();
  const sockets = [];
  const track = s => { sockets.push(s); return s; };

  try {
    /* ---------- 서버 기동 대기 ---------- */
    let health = null;
    for (let i = 0; i < 100; i++) {
      try {
        const r = await httpGet('/api/health');
        if (r.status === 200) { health = JSON.parse(r.body.toString()); break; }
      } catch (e) { /* retry */ }
      await sleep(100);
    }
    ok(health && health.ok === true, 'health ok');
    ok(health.games === 20, 'health reports 20 games');

    /* ================= HTTP · QR ================= */
    section('1) HTTP · 서버 QR 생성');
    const rPlay = await httpGet('/');
    ok(rPlay.status === 200 && rPlay.body.toString().includes('파티 입장') && rPlay.body.toString().includes('/play.js'), 'GET / play.html');
    const rHost = await httpGet('/host');
    ok(rHost.status === 200 && rHost.body.toString().includes('MC 파티 스테이지') && rHost.body.toString().includes('/host.js'), 'GET /host host.html');
    const rCss = await httpGet('/shared.css');
    ok(rCss.status === 200 && rCss.body.toString().includes('#0F1322') && rCss.body.toString().includes('#F5C451'), 'shared.css colors');
    const rData = await httpGet('/data/games_data.js');
    ok(rData.status === 200 && rData.body.toString().includes('OX_QUIZ'), 'games_data.js served');
    const rQr1 = await httpGet('/api/qr?room=1234');
    ok(rQr1.status === 200 && /image\/png/.test(rQr1.headers['content-type']), '/api/qr returns image/png');
    ok(rQr1.body.length > 500 && rQr1.body[0] === 0x89 && rQr1.body[1] === 0x50 && rQr1.body[2] === 0x4E && rQr1.body[3] === 0x47, '/api/qr PNG signature');
    const rQr2 = await httpGet('/api/qr?url=' + encodeURIComponent('https://mc-party.onrender.com/?room=4321') + '&size=300');
    ok(rQr2.status === 200 && rQr2.body[0] === 0x89, '/api/qr?url= returns PNG');
    ok(!rQr1.body.equals(rQr2.body), 'different URLs produce different QR images');
    const rQrBad = await httpGet('/api/qr');
    ok(rQrBad.status === 400, '/api/qr without params → 400');
    console.log('  ✓ /, /host, /shared.css, /data/games_data.js, /api/health, /api/qr(PNG 2종)');
    console.log('  ✓ QR PNG 크기: room=1234 → ' + rQr1.body.length + ' bytes, url(300px) → ' + rQr2.body.length + ' bytes');

    /* ================= 방 생성 ================= */
    section('2) 방 생성 · QR DataURL · 참가자 입장 · 닉네임 중복');
    const host = track(await connect());
    const badPin = await emitAck(host, 'host:create', { pin: '12' });
    ok(badPin.ok === false, 'invalid PIN rejected');
    const created = await emitAck(host, 'host:create', { pin: '2468', preset: 'yearend' });
    ok(created.ok === true && /^\d{4}$/.test(created.code), 'room code 4 digits');
    ok(created.pin === '2468', 'custom PIN saved');
    ok(created.joinUrl.endsWith('/?room=' + created.code), 'joinUrl has ?room=code');
    ok(String(created.qrDataUrl).startsWith('data:image/png;base64,'), 'qrDataUrl is PNG data URL');
    const code = created.code;
    ok(created.state.game.type === null, 'initial game is lobby');
    await waitFor(() => host.state && host.state.code === code, 'host state');

    const pA = track(await connect());
    const pB = track(await connect());
    const joinA = await emitAck(pA, 'player:join', { code, name: '일송' });
    ok(joinA.ok === true && joinA.pid, 'player A joined');
    await sleep(40);
    const joinB = await emitAck(pB, 'player:join', { code, name: '영탁' });
    ok(joinB.ok === true && joinB.pid, 'player B joined');
    const pidA = joinA.pid, pidB = joinB.pid;

    const pDup = track(await connect());
    const joinDup = await emitAck(pDup, 'player:join', { code, name: '일송' });
    ok(joinDup.ok === false && joinDup.code === 'NAME_TAKEN', 'duplicate nickname rejected');
    const joinBadRoom = await emitAck(pDup, 'player:join', { code: '9999', name: '아무개' });
    ok(joinBadRoom.ok === false, 'unknown room rejected');
    await waitFor(() => host.state.participants.length === 2, '2 participants in host state');
    await waitFor(() => pA.state && pA.state.participants.length === 2, 'participant state sync');
    console.log(`  ✓ 방 코드 ${code} · 참가자 2명(일송/영탁) · 중복 닉네임 차단 · QR dataURL ${created.qrDataUrl.length}자`);

    /* ================= 팀 생성 ================= */
    section('3) 팀 생성 · 점수판');
    const teamsRes = await emitAck(host, 'host:action', { action: 'teams:setup', payload: { count: 2 } });
    ok(teamsRes.ok === true && teamsRes.teamCount === 2, 'teams:setup 2 teams');
    await waitFor(() => host.state.teams.length === 2, '2 teams in state');
    const assigned = host.state.participants.filter(p => p.teamId).length;
    ok(assigned === 2, '2 participants auto-assigned to teams');
    ok(pA.you && pA.you.teamName, 'player A received team via you:update');
    console.log('  ✓ 2팀 자동 배정: ' + host.state.teams.map(t => t.name + '(' + t.memberIds.length + '명)').join(', '));

    /* ================= 8) OX 퀴즈 ================= */
    section('4) [게임 8] OX 퀴즈 — 실시간 투표 집계 · 정답 점수 가산');
    let res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'ox' } });
    ok(res.ok && res.type === 'ox', 'select ox');
    await waitFor(() => pA.state.game.type === 'ox' && pB.state.game.type === 'ox', 'players synced to ox');
    res = await emitAck(host, 'host:action', { action: 'ox:start', payload: { index: 0, timeSec: 20 } });
    ok(res.ok && res.qIndex === 0, 'ox:start index 0');
    await waitFor(() => pA.state.game.phase === 'question' && pB.state.game.question, 'question broadcast');
    ok(pA.state.game.question.q === '펭귄은 날 수 있는 새이다.', 'question text');
    ok(pA.state.game.answers && Object.keys(pA.state.game.answers).length === 0, 'no answers yet');
    const ansA = await emitAck(pA, 'ox:answer', { ans: 'X' });
    ok(ansA.ok === true && ansA.ans === 'X', 'A answered X');
    const ansB = await emitAck(pB, 'ox:answer', { ans: 'O' });
    ok(ansB.ok === true, 'B answered O');
    const ansB2 = await emitAck(pB, 'ox:answer', { ans: 'X' });
    ok(ansB2.ok === true && ansB2.already === true, 'B cannot re-answer');
    await waitFor(() => host.state.game.answeredCount === 2 && host.state.game.counts.O === 1 && host.state.game.counts.X === 1, 'live OX counts 1/1');
    res = await emitAck(host, 'host:action', { action: 'ox:reveal', payload: {} });
    ok(res.ok, 'ox:reveal');
    await waitFor(() => pA.state.game.phase === 'result' && pA.state.game.reveal, 'ox result broadcast');
    ok(pA.state.game.reveal.answer === 'X', 'correct answer X');
    ok(pA.state.game.reveal.correct.length === 1 && pA.state.game.reveal.correct[0].name === '일송', 'only A correct');
    await waitFor(() => (pA.state.participants.find(p => p.id === pidA) || {}).score === 10, 'A score +10');
    ok(pA.state.participants.find(p => p.id === pidB).score === 0, 'B score 0');
    ok(pA.state.teams.some(t => t.memberIds.includes(pidA) && t.score === 10), 'A team score +10');
    // MC 직접 문제 추가
    res = await emitAck(host, 'host:action', { action: 'ox:addQuestion', payload: { q: '테스트 문제입니다.', a: 'O', note: '테스트 해설' } });
    ok(res.ok && res.total === DATA.OX_QUIZ.length + 1, 'ox:addQuestion adds question');
    await waitFor(() => pA.state.game.total === DATA.OX_QUIZ.length + 1, 'total updated on players');
    res = await emitAck(host, 'host:action', { action: 'ox:next', payload: { timeSec: 20 } });
    ok(res.ok && res.qIndex === 1, 'ox:next continues from cursor');
    await waitFor(() => pB.state.game.phase === 'question' && pB.state.game.qIndex === 1, 'next question live');
    await emitAck(host, 'host:action', { action: 'ox:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'ox reset');
    console.log('  ✓ 2명 답변(O/X) 실시간 집계 1:1 → 정답 X 공개 → 일송 +10점(팀 점수에도 반영) · 문제 추가 OK');

    /* ================= 4) 광속 연타 ================= */
    section('5) [게임 4] 10초 광속 연타 배틀 — 카운트다운 · 실시간 랭킹 · 팀 통계');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'speedtap' } });
    ok(res.ok && res.type === 'speedtap', 'select speedtap');
    await waitFor(() => pA.state.game.type === 'speedtap' && pA.state.game.phase === 'idle', 'speedtap idle');
    res = await emitAck(host, 'host:action', { action: 'speedtap:start', payload: { durationMs: 1500, countdownMs: 500 } });
    ok(res.ok, 'speedtap:start');
    await waitFor(() => pA.state.game.phase === 'countdown', 'speedtap countdown');
    await waitFor(() => pA.state.game.phase === 'tapping', 'speedtap tapping', 3000);
    const tooEarly = await emitAck(pA, 'speedtap:tap', { count: 5 }); // during tapping (already open)
    ok(tooEarly.ok === true, 'tap accepted in tapping window');
    await emitAck(pA, 'speedtap:tap', { count: 10 });
    await emitAck(pA, 'speedtap:tap', { count: 10 });
    await emitAck(pB, 'speedtap:tap', { count: 4 });
    await emitAck(pB, 'speedtap:tap', { count: 3 });
    await emitAck(pB, 'speedtap:tap', { count: 3 });
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'speedtap result', 5000);
    await waitFor(() => pA.state.game.phase === 'result', 'players receive speedtap result');
    const st = host.state.game.results;
    ok(st.ranking.length === 2, 'ranking has 2 players');
    ok(st.ranking[0].name === '일송' && st.ranking[0].count === 25 && st.ranking[0].rank === 1, 'A 25 taps rank 1');
    ok(st.ranking[1].name === '영탁' && st.ranking[1].count === 10 && st.ranking[1].rank === 2, 'B 10 taps rank 2');
    ok(st.top10.length === 2, 'top10 list');
    ok(st.awards.length === 2 && st.awards[0].pts === 20 && st.awards[1].pts === 15, 'awards 20/15');
    ok(st.teamStats.length === 2 && st.teamStats.reduce((s, t) => s + t.total, 0) === 35, 'teamStats totals sum 35');
    await waitFor(() => (pA.state.participants.find(p => p.id === pidA) || {}).score === 30, 'A score 10+20=30');
    ok(pA.celebrates.length >= 1, 'celebrate event received by player');
    await emitAck(host, 'host:action', { action: 'speedtap:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'speedtap reset');
    console.log('  ✓ 일송 25회 1위(+20), 영탁 10회 2위(+15) · 팀 평균/합계 산출 · 폭죽 이벤트 수신');

    /* ================= 5) 신호등 ================= */
    section('6) [게임 5] 신호등 반응속도 — 부정출발 감지 · ms 리더보드');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'traffic' } });
    ok(res.ok, 'select traffic');
    await waitFor(() => pA.state.game.type === 'traffic' && pA.state.game.phase === 'idle', 'traffic idle');
    res = await emitAck(host, 'host:action', { action: 'traffic:start', payload: { delayMs: 600, finalizeMs: 1500 } });
    ok(res.ok, 'traffic:start');
    await waitFor(() => pA.state.game.phase === 'waiting', 'traffic waiting');
    const foulRes = await emitAck(pA, 'traffic:tap', {});
    ok(foulRes.ok === false && foulRes.foul === true, 'early tap = foul');
    await waitFor(() => host.state.game.fouls.includes(pidA), 'foul recorded for A');
    await waitFor(() => pA.state.game.phase === 'go' && pB.state.game.phase === 'go', 'green light', 4000);
    const greenAt = pA.state.game.greenAt;
    await sleep(60);
    const tapB = await emitAck(pB, 'traffic:tap', { ms: Math.max(1, Date.now() - greenAt) });
    ok(tapB.ok === true && typeof tapB.ms === 'number', 'B valid tap ms=' + tapB.ms);
    const foulAfter = await emitAck(pA, 'traffic:tap', { ms: 10 });
    ok(foulAfter.ok === false && foulAfter.foul === true, 'fouled player locked out');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'traffic result', 5000);
    const tr = host.state.game.results;
    ok(tr.ranking.length === 1 && tr.ranking[0].name === '영탁' && tr.ranking[0].rank === 1, 'only B ranked');
    ok(tr.fouls.length === 1 && tr.fouls[0] === '일송', 'fouls list has A');
    ok(tr.awards.length === 1 && tr.awards[0].pts === 20, 'B awarded 20');
    await emitAck(host, 'host:action', { action: 'traffic:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'traffic reset');
    console.log('  ✓ 빨간불 터치 → 부정출발(일송) · 초록불 후 영탁 ' + tapB.ms + 'ms 1위(+20)');

    /* ================= 6) N초 맞추기 ================= */
    section('7) [게임 6] 정확히 5초 맞추기 — 블라인드 스톱워치 오차 순위');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'timer' } });
    ok(res.ok, 'select timer');
    await waitFor(() => pA.state.game.type === 'timer', 'timer game');
    res = await emitAck(host, 'host:action', { action: 'timer:setTarget', payload: { targetSec: 5 } });
    ok(res.ok && res.targetSec === 5, 'timer:setTarget 5');
    res = await emitAck(host, 'host:action', { action: 'timer:start', payload: { targetSec: 5, countdownMs: 500, limitMs: 1000 } });
    ok(res.ok, 'timer:start');
    await waitFor(() => pA.state.game.phase === 'running', 'timer running', 3000);
    const goAt = pA.state.game.goAt;
    await sleep(250);
    const stopA = await emitAck(pA, 'timer:stop', { ms: Math.max(0, Date.now() - goAt) });
    ok(stopA.ok === true, 'A stop');
    await sleep(350);
    const stopB = await emitAck(pB, 'timer:stop', { ms: Math.max(0, Date.now() - goAt) });
    ok(stopB.ok === true, 'B stop');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'timer result', 4000);
    const tm = host.state.game.results;
    ok(tm.targetSec === 5, 'result targetSec 5');
    ok(tm.ranking.length === 2, 'both ranked');
    ok(tm.ranking[0].name === '영탁', 'B closer to 5s (larger elapsed)');
    ok(tm.ranking[0].abs < tm.ranking[1].abs, 'B abs diff smaller');
    ok(tm.ranking[0].diffSec < 0 && tm.ranking[1].diffSec < 0, 'diffs negative (under 5s)');
    ok(tm.awards.length === 2 && tm.awards[0].pts === 20, 'timer award 20');
    await emitAck(host, 'host:action', { action: 'timer:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'timer reset');
    console.log('  ✓ 영탁 ' + tm.ranking[0].diffSec.toFixed(2) + '초 / 일송 ' + tm.ranking[1].diffSec.toFixed(2) + '초 → 오차 순위 자동 산출');

    /* ================= 7) 폭탄 ================= */
    section('8) [게임 7] 폭탄 돌리기 — 랜덤 보유자 · 패스 · 폭발');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'bomb' } });
    ok(res.ok, 'select bomb');
    await waitFor(() => pA.state.game.type === 'bomb', 'bomb game');
    res = await emitAck(host, 'host:action', { action: 'bomb:start', payload: { fuseMs: 1600 } });
    ok(res.ok, 'bomb:start');
    await waitFor(() => pA.state.game.phase === 'active', 'bomb active');
    const holder1 = host.state.game.holderId;
    ok(holder1 === pidA || holder1 === pidB, 'holder is one of players');
    const holderSock = holder1 === pidA ? pA : pB;
    const otherSock = holder1 === pidA ? pB : pA;
    const otherId = holder1 === pidA ? pidB : pidA;
    const notHolderPass = await emitAck(otherSock, 'bomb:pass', {});
    ok(notHolderPass.ok === false, 'non-holder cannot pass');
    const pass1 = await emitAck(holderSock, 'bomb:pass', {});
    ok(pass1.ok === true && pass1.toName, 'holder pass ok');
    await waitFor(() => host.state.game.holderId === otherId && host.state.game.passCount === 1, 'holder switched');
    const pass2 = await emitAck(otherSock, 'bomb:pass', {});
    ok(pass2.ok === true, 'pass back ok');
    await waitFor(() => host.state.game.holderId === holder1 && host.state.game.passCount === 2, 'holder switched back');
    await waitFor(() => host.state.game.phase === 'boom', 'bomb explodes', 5000);
    ok(host.state.game.boomHolderId === holder1, 'boomHolder is current holder');
    await waitFor(() => pA.booms.length >= 1 && pB.booms.length >= 1, 'bomb:boom event broadcast');
    ok(pA.booms.length >= 1 && pB.booms.length >= 1, 'bomb:boom event broadcast');
    await emitAck(host, 'host:action', { action: 'bomb:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'bomb reset');
    console.log('  ✓ 보유자 이동 2회(패스 2회) → 1.6초 후 💥 폭발 · 폭발 이벤트 2명 수신');

    /* ================= 3) 카드 ================= */
    section('9) [게임 3] 행운의 카드 뒤집기 — 공용 보드 · 동시 터치 중복 방지');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'cards' } });
    ok(res.ok, 'select cards');
    await waitFor(() => pA.state.game.type === 'cards' && pA.state.game.phase === 'ready', 'cards dealt');
    ok(pA.state.game.cards.length === 16, '16 cards');
    ok(pA.state.game.cards.every(c => c.revealed === false && c.label === undefined && c.points === undefined), 'hidden card info not leaked');
    const scoreA0 = pA.state.participants.find(p => p.id === pidA).score;
    const scoreB0 = pA.state.participants.find(p => p.id === pidB).score;
    const flipA = await emitAck(pA, 'card:flip', { cardId: 0 });
    ok(flipA.ok === true && flipA.card && flipA.card.label, 'A flips card 0');
    const flipRaceB = await emitAck(pB, 'card:flip', { cardId: 0 });
    ok(flipRaceB.ok === false, 'B cannot flip already revealed card');
    const flipA2 = await emitAck(pA, 'card:flip', { cardId: 1 });
    ok(flipA2.ok === false, 'A limited to 1 card');
    const flipB = await emitAck(pB, 'card:flip', { cardId: 1 });
    ok(flipB.ok === true, 'B flips card 1');
    await waitFor(() => host.state.game.flippedCount === 2 && host.state.game.cards[0].byName === '일송' && host.state.game.cards[1].byName === '영탁', 'board shows both flips');
    await waitFor(() => (pA.state.participants.find(p => p.id === pidA) || {}).score === scoreA0 + flipA.card.points, 'A score changed by card points');
    ok(pA.state.participants.find(p => p.id === pidB).score === scoreB0 + flipB.card.points, 'B score changed by card points');
    res = await emitAck(host, 'host:action', { action: 'cards:deal', payload: {} });
    ok(res.ok, 'cards:deal reshuffle');
    await waitFor(() => host.state.game.flippedCount === 0 && host.state.game.cards.every(c => !c.revealed), 'cards reshuffled');
    console.log(`  ✓ 카드 0(일송): ${flipA.card.label}, 카드 1(영탁): ${flipB.card.label} · 중복 터치/2장 뒤집기 차단 · 다시 섞기 OK`);

    /* ================= 1) 럭키 추첨 ================= */
    section('10) [게임 1] 럭키 추첨 — 자동 응모 · 연출 후 공개 · 폭죽 이벤트');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'lucky' } });
    ok(res.ok, 'select lucky');
    await waitFor(() => pA.state.game.type === 'lucky', 'lucky game');
    await emitAck(host, 'host:action', { action: 'lucky:setCount', payload: { count: 1 } });
    res = await emitAck(host, 'host:action', { action: 'lucky:draw', payload: { rollMs: 700 } });
    ok(res.ok, 'lucky:draw');
    await waitFor(() => host.state.game.phase === 'drawing', 'lucky drawing');
    ok(host.state.game.winners.length === 0, 'winners hidden during drawing');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.winners.length === 1, 'lucky result', 4000);
    const winner = host.state.game.winners[0];
    ok(winner.id === pidA || winner.id === pidB, 'winner is participant');
    await waitFor(() => pA.state.game.phase === 'result', 'players get lucky result');
    ok(pA.celebrates.length >= 2, 'celebrate event fired for lucky');
    await emitAck(host, 'host:action', { action: 'lucky:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle' && pA.state.game.round === 0, 'lucky reset');
    console.log(`  ✓ 당첨자: ${winner.name} · drawing 중 결과 은닉 → 0.7초 후 공개 · celebrate 수신`);

    /* ================= 2) 룰렛 ================= */
    section('11) [게임 2] 황금 룰렛 — 프리셋 템플릿 · 회전 후 결과 각도 정합성');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'roulette' } });
    ok(res.ok, 'select roulette');
    await waitFor(() => pA.state.game.type === 'roulette' && pA.state.game.phase === 'idle', 'roulette idle');
    ok(pA.state.game.items.length === 8 && pA.state.game.items.includes('🥂 건배사 등단'), 'yearend preset template loaded');
    res = await emitAck(host, 'host:action', { action: 'roulette:setItems', payload: { items: ['1등', '2등', '3등', '4등'] } });
    ok(res.ok && res.items.length === 4, 'custom items 4');
    res = await emitAck(host, 'host:action', { action: 'roulette:spin', payload: { spinMs: 700 } });
    ok(res.ok, 'roulette:spin');
    await waitFor(() => host.state.game.spinning === true && host.state.game.phase === 'spinning', 'roulette spinning');
    ok(host.state.game.targetAngle > host.state.game.fromAngle, 'target angle > from');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.result, 'roulette result', 4000);
    const rr = host.state.game.result;
    ok(rr.index >= 0 && rr.index < 4 && rr.label === ['1등', '2등', '3등', '4등'][rr.index], 'result label matches index');
    const seg = 360 / 4;
    const expectedMod = ((360 - (rr.index + 0.5) * seg) % 360 + 360) % 360;
    const actualMod = ((host.state.game.targetAngle % 360) + 360) % 360;
    ok(Math.abs(expectedMod - actualMod) < 0.001, `pointer alignment: expected ${expectedMod} got ${actualMod}`);
    res = await emitAck(host, 'host:action', { action: 'roulette:template', payload: { preset: 'dol' } });
    ok(res.ok && res.items.length === 8 && res.items.includes('🧸 아기 장난감'), 'dol template applied');
    await emitAck(host, 'host:action', { action: 'roulette:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'roulette reset');
    console.log(`  ✓ 4칸 커스텀 룰렛 → 결과 "${rr.label}" · 포인터 정렬 각도 검증 통과 · 돌잔치 템플릿 적용 OK`);

    /* ================= 9·10) 초성 / 이모지 ================= */
    section('12) [게임 9·10] 초성·노래 제목 / 이모지 퀴즈 — 단계별 힌트 · 빠른 정답 점수');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'choseong' } });
    ok(res.ok, 'select choseong');
    await waitFor(() => pA.state.game.type === 'choseong' && pA.state.game.total === 57, 'choseong total 57');
    res = await emitAck(host, 'host:action', { action: 'text:start', payload: { index: 0 } });
    ok(res.ok && res.qIndex === 0, 'text:start 0');
    await waitFor(() => pB.state.game.phase === 'question' && pB.state.game.prompt === 'ㅅㄱㅅ', 'choseong question shown');
    ok(pB.state.game.hints.length === 0 && pB.state.game.hintsTotal === 3, 'no hints shown initially');
    res = await emitAck(host, 'host:action', { action: 'text:hint', payload: {} });
    ok(res.ok && res.hintsShown === 1, 'hint 1 revealed');
    await waitFor(() => pB.state.game.hints.length === 1 && pB.state.game.hints[0].includes('구이'), 'hint broadcast');
    const tA = await emitAck(pA, 'text:answer', { text: '삼겹살' });
    ok(tA.ok === true && tA.correct === true && tA.first === true && tA.pts === 15, 'A first correct +15');
    const tB1 = await emitAck(pB, 'text:answer', { text: '비빔밥' });
    ok(tB1.ok === true && tB1.correct === false, 'B wrong');
    await sleep(350); // rate limit
    const tB2 = await emitAck(pB, 'text:answer', { text: '삼겹살' });
    ok(tB2.ok === true && tB2.correct === true && tB2.first === false && tB2.pts === 10, 'B correct +10');
    await waitFor(() => pA.state.game.solved === true && pA.state.game.firstCorrectName === '일송', 'solved banner');
    res = await emitAck(host, 'host:action', { action: 'text:reveal', payload: {} });
    ok(res.ok, 'text:reveal');
    await waitFor(() => pA.state.game.phase === 'result' && pA.state.game.reveal && pA.state.game.reveal.answer === '삼겹살', 'answer revealed');
    res = await emitAck(host, 'host:action', { action: 'text:next', payload: {} });
    ok(res.ok && res.qIndex === 1, 'text:next → qIndex 1');
    await waitFor(() => pA.state.game.phase === 'question' && pA.state.game.qIndex === 1 && pA.state.game.hintsShown === 0, 'next question reset hints');
    await emitAck(host, 'host:action', { action: 'text:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'text reset');

    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'emoji' } });
    ok(res.ok && res.type === 'emoji', 'select emoji');
    await waitFor(() => pA.state.game.type === 'emoji' && pA.state.game.total === 38, 'emoji total 38');
    res = await emitAck(host, 'host:action', { action: 'text:start', payload: { index: 0 } });
    ok(res.ok, 'emoji start');
    await waitFor(() => pB.state.game.phase === 'question' && pB.state.game.prompt === '🕷️🧑', 'emoji prompt');
    const e1 = await emitAck(pA, 'text:answer', { text: '스파이더 맨' }); // 띄어쓰기 변형
    ok(e1.ok === true && e1.correct === true && e1.pts === 15, 'emoji accepts spaced variant');
    res = await emitAck(host, 'host:action', { action: 'text:reveal', payload: {} });
    await waitFor(() => host.state.game.reveal && host.state.game.reveal.answer === '스파이더맨', 'emoji answer revealed');
    console.log('  ✓ 초성 "ㅅㄱㅅ": 힌트 1단계 공개 → 일송 정답(+15) → 영탁 정답(+10) · 이모지 🕷️🧑("스파이더 맨" 변형 허용) 정답');

    /* ================= 11) 밸런스 ================= */
    section('13) [게임 11] 극과 극 밸런스 — A/B 투표 · 공개 전 비밀 · 실시간 게이지');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'balance' } });
    ok(res.ok, 'select balance');
    await waitFor(() => pA.state.game.type === 'balance' && pA.state.game.total === 30, 'balance total 30');
    res = await emitAck(host, 'host:action', { action: 'balance:start', payload: { index: 0 } });
    ok(res.ok, 'balance:start');
    await waitFor(() => pB.state.game.phase === 'question' && pB.state.game.question && pB.state.game.question.a === '민트초코', 'balance question');
    const vA = await emitAck(pA, 'balance:vote', { choice: 'A' });
    ok(vA.ok === true && vA.choice === 'A', 'A votes A');
    const vB = await emitAck(pB, 'balance:vote', { choice: 'A' });
    ok(vB.ok === true, 'B votes A');
    const vB2 = await emitAck(pB, 'balance:vote', { choice: 'B' });
    ok(vB2.ok === true && vB2.already === true && vB2.choice === 'A', 'vote locked');
    await waitFor(() => host.state.game.counts.A === 2 && host.state.game.counts.B === 0 && host.state.game.votedCount === 2, 'live gauge counts');
    ok(pA.state.game.votes === undefined, 'individual votes hidden before reveal');
    res = await emitAck(host, 'host:action', { action: 'balance:reveal', payload: {} });
    ok(res.ok, 'balance:reveal');
    await waitFor(() => pA.state.game.phase === 'result' && pA.state.game.votes, 'balance result with votes');
    ok(Object.keys(pA.state.game.votes).length === 2, '2 votes revealed');
    res = await emitAck(host, 'host:action', { action: 'balance:next', payload: {} });
    ok(res.ok && res.qIndex === 1, 'balance:next qIndex 1');
    await emitAck(host, 'host:action', { action: 'balance:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'balance reset');
    console.log('  ✓ 민트초코 vs 마라탕 → A 2표(100%) · 공개 전 개별 투표 은닉 · 재투표 차단');

    /* ================= 12) 몸으로 말해요 ================= */
    section('14) [게임 12] 몸으로 말해요 — 60초 제시어 · 정답/패스 · 참가자 응원');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'charades' } });
    ok(res.ok, 'select charades');
    await waitFor(() => pA.state.game.type === 'charades' && pA.state.game.phase === 'idle', 'charades idle');
    res = await emitAck(host, 'host:action', { action: 'charades:start', payload: { durationSec: 10 } });
    ok(res.ok, 'charades:start');
    await waitFor(() => pB.state.game.phase === 'running' && pB.state.game.word, 'charades running with word');
    const word1 = pB.state.game.word;
    const c1 = await emitAck(pA, 'charades:cheer', { kind: 'clap' });
    ok(c1.ok === true, 'cheer clap');
    const c2 = await emitAck(pB, 'charades:cheer', { kind: 'fire' });
    ok(c2.ok === true, 'cheer fire');
    await waitFor(() => host.state.game.cheer.clap === 1 && host.state.game.cheer.fire === 1, 'cheer counts aggregated');
    res = await emitAck(host, 'host:action', { action: 'charades:correct', payload: {} });
    ok(res.ok, 'charades:correct');
    await waitFor(() => host.state.game.score.correct === 1 && host.state.game.word !== word1, 'next word after correct');
    res = await emitAck(host, 'host:action', { action: 'charades:pass', payload: {} });
    ok(res.ok && host.state.game.score.pass === 1, 'charades:pass');
    res = await emitAck(host, 'host:action', { action: 'charades:end', payload: {} });
    ok(res.ok, 'charades:end');
    await waitFor(() => pA.state.game.phase === 'result' && pA.state.game.score.correct === 1 && pA.state.game.score.pass === 1, 'charades result');
    await emitAck(host, 'host:action', { action: 'charades:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'charades reset');
    console.log(`  ✓ 제시어 "${word1}" → 정답 1 · 패스 1 · 응원 👏1 🔥1 집계`);

    /* ================= 13) 비밀 미션 ================= */
    section('15) [게임 13] 금기어·비밀 미션 — 서로 다른 미션 · 본인 폰 전용 · 확인 체크');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'secret' } });
    ok(res.ok, 'select secret');
    await waitFor(() => pA.state.game.type === 'secret' && pA.state.game.phase === 'idle', 'secret idle');
    res = await emitAck(host, 'host:action', { action: 'secret:assign', payload: {} });
    ok(res.ok && res.assigned === 2, 'secret:assign 2');
    await waitFor(() => pA.you && pA.you.secret && pB.you && pB.you.secret, 'players got private missions');
    ok(pA.you.secret.text !== pB.you.secret.text, 'missions are different per player');
    ok(!JSON.stringify(pA.state.game).includes(pA.you.secret.text), 'mission text NOT in public state');
    ok(!JSON.stringify(pB.state.game).includes(pB.you.secret.text), 'B mission text NOT in public state');
    await waitFor(() => pA.state.game.phase === 'active' && pA.state.game.checkedCount === 0, 'secret active');
    await sleep(30);
    res = await emitAck(pA, 'secret:ack', {});
    ok(res.ok, 'secret:ack');
    await waitFor(() => host.state.game.checked[pidA] === true && host.state.game.checkedCount === 1, 'checked progress');
    res = await emitAck(host, 'host:action', { action: 'secret:revealAll', payload: {} });
    ok(res.ok, 'secret:revealAll');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.summary && host.state.game.summary.length === 2, 'summary revealed');
    const sumTexts = host.state.game.summary.map(s => s.text).sort();
    ok(sumTexts.includes(pA.you.secret.text) && sumTexts.includes(pB.you.secret.text), 'summary contains both missions');
    await emitAck(host, 'host:action', { action: 'secret:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle' && pA.you.secret === null, 'secret reset clears missions');
    console.log('  ✓ "일송"·"영탁" 서로 다른 미션 배정 · 공개 state에 미션 텍스트 없음 · 1/2 확인 → 전체 공개 · 초기화');

    /* ================= 14) 텔레파시 ================= */
    section('16) [게임 14] 텔레파시 숫자 일치 — 1~10 동시 선택 → 동시 공개 · 전원 일치 보너스');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'telepathy' } });
    ok(res.ok, 'select telepathy');
    await waitFor(() => pA.state.game.type === 'telepathy' && pA.state.game.phase === 'idle', 'telepathy idle');
    res = await emitAck(host, 'host:action', { action: 'telepathy:start', payload: {} });
    ok(res.ok, 'telepathy:start');
    await waitFor(() => pA.state.game.phase === 'pick' && pA.state.game.round === 1, 'telepathy pick round 1');
    const scoreA_before = pA.you.score;
    const pick1 = await emitAck(pA, 'telepathy:pick', { num: 7 });
    ok(pick1.ok === true && pick1.num === 7, 'A pick 7');
    const pick2 = await emitAck(pB, 'telepathy:pick', { num: 7 });
    ok(pick2.ok === true, 'B pick 7');
    await waitFor(() => host.state.game.pickedCount === 2, '2 picked');
    ok(host.state.game.counts === null && host.state.game.picks === null, 'picks hidden until reveal');
    res = await emitAck(host, 'host:action', { action: 'telepathy:reveal', payload: {} });
    ok(res.ok, 'telepathy:reveal');
    await waitFor(() => pA.state.game.phase === 'result' && pA.state.game.counts, 'telepathy result');
    ok(pA.state.game.allSame === true && pA.state.game.top.length === 1 && pA.state.game.top[0] === 7, 'all picked 7 → allSame');
    ok(pA.state.game.counts['7'] === 2, 'count[7] = 2');
    await waitFor(() => pA.you.score === scoreA_before + 10, 'allSame bonus +10');
    // 2라운드: 다른 숫자
    res = await emitAck(host, 'host:action', { action: 'telepathy:next', payload: {} });
    ok(res.ok, 'telepathy:next');
    await waitFor(() => pA.state.game.phase === 'pick' && pA.state.game.round === 2, 'round 2 pick');
    await emitAck(pA, 'telepathy:pick', { num: 3 });
    await emitAck(pB, 'telepathy:pick', { num: 5 });
    await waitFor(() => host.state.game.pickedCount === 2, 'round2 2 picked');
    res = await emitAck(host, 'host:action', { action: 'telepathy:reveal', payload: {} });
    await waitFor(() => pA.state.game.phase === 'result' && pA.state.game.round === 2, 'round2 result');
    ok(pA.state.game.allSame === false && pA.state.game.top.includes(3) && pA.state.game.top.includes(5), 'round 2 tie top 3,5');
    await emitAck(host, 'host:action', { action: 'telepathy:reset', payload: {} });
    await waitFor(() => pA.state.game.phase === 'idle', 'telepathy reset');
    console.log('  ✓ 1라운드 전원 7 → 성공 +10점 · 2라운드 3/5 → 공동 최다 → 각 +5점');

    /* ================= 15) 팀 빌딩·주사위 ================= */
    section('17) [게임 15] 랜덤 팀 빌딩 & 벌칙·미션 주사위');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'teambuild' } });
    ok(res.ok, 'select teambuild');
    await waitFor(() => pA.state.game.type === 'teambuild', 'teambuild game');
    res = await emitAck(host, 'host:action', { action: 'teambuild:shuffle', payload: { teamCount: 2 } });
    ok(res.ok && res.teamCount === 2, 'teambuild:shuffle 2');
    await waitFor(() => pA.state.game.phase === 'teams' && pA.you.teamName && pB.you.teamName, 'teams assigned & shown on phones');
    const teamIds = new Set(host.state.teams.map(t => t.id));
    ok(teamIds.has(pA.you.teamId) && teamIds.has(pB.you.teamId), 'both have valid team');
    ok(host.state.teams.every(t => t.score === 0), 'team scores reset after shuffle');
    ok(host.state.teams.reduce((s, t) => s + t.memberIds.length, 0) === 2, 'all 2 participants assigned');
    res = await emitAck(host, 'host:action', { action: 'teambuild:roll', payload: { dice: 'cheers' } });
    ok(res.ok && res.item, 'roll cheers dice');
    await waitFor(() => pA.state.game.dice && pA.state.game.dice.kind === 'cheers' && pA.state.game.dice.round === 1, 'dice broadcast');
    ok(DATA.DICE.cheers.includes(pA.state.game.dice.item), 'cheers item from DICE pool');
    res = await emitAck(host, 'host:action', { action: 'teambuild:roll', payload: { dice: 'penalty' } });
    ok(res.ok, 'roll penalty dice');
    await waitFor(() => pA.state.game.dice.kind === 'penalty' && pA.state.game.dice.round === 2, 'penalty dice broadcast');
    res = await emitAck(host, 'host:action', { action: 'teambuild:reset', payload: {} });
    ok(res.ok, 'teambuild:reset');
    await waitFor(() => pA.state.game.dice === null, 'dice cleared on reset');
    console.log('  ✓ 2팀 자동 배정(폰에 팀 표시) · 건배사/벌칙 주사위 굴림 → 결과 브로드캐스트');

    /* ================= 팀 점수 · 우승 · 폭죽 ================= */
    section('18) 팀 점수판 · 우승 발표 폭죽');
    const t0 = host.state.teams[0], t1 = host.state.teams[1];
    let sc = await emitAck(host, 'host:action', { action: 'teams:score', payload: { teamId: t1.id, delta: 5 } });
    ok(sc.ok === true, 'teams:score +5');
    await waitFor(() => host.state.teams.find(t => t.id === t1.id).score === 5, 'team score +5 applied');
    sc = await emitAck(host, 'host:action', { action: 'teams:score', payload: { teamId: t1.id, delta: -1 } });
    ok(sc.ok && sc.score === 4, 'teams:score -1');
    const celBefore = pA.celebrates.length;
    res = await emitAck(host, 'host:action', { action: 'teams:declareWinner', payload: { teamId: t1.id } });
    ok(res.ok && res.winner && res.winner.teamId === t1.id, 'declare winner');
    await waitFor(() => pA.state.winner && pA.state.winner.teamId === t1.id, 'winner broadcast');
    await waitFor(() => pA.celebrates.length === celBefore + 1, 'winner celebrate event');
    ok(pA.celebrates[pA.celebrates.length - 1].text.includes('우승'), 'celebrate text mentions 우승');
    res = await emitAck(host, 'host:action', { action: 'teams:clearWinner', payload: {} });
    ok(res.ok, 'clear winner');
    await waitFor(() => pA.state.winner === null, 'winner cleared');
    console.log(`  ✓ ${t1.name} +5→4점 · 우승 발표 → 폭죽 이벤트 "${pA.celebrates[pA.celebrates.length - 1].text}"`);

    /* ================= 잠금 · PIN ================= */
    section('19) 진행자 PIN 잠금 · 해제 · host:resume 인증');
    res = await emitAck(host, 'host:action', { action: 'host:lock', payload: {} });
    ok(res.ok, 'host:lock');
    await waitFor(() => pA.state.locked === true, 'locked broadcast');
    const blocked = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'lucky' } });
    ok(blocked.ok === false && blocked.locked === true, 'action blocked while locked');
    const badUnlock = await emitAck(host, 'host:action', { action: 'host:unlock', payload: { pin: '0000' } });
    ok(badUnlock.ok === false, 'wrong PIN cannot unlock');
    const goodUnlock = await emitAck(host, 'host:action', { action: 'host:unlock', payload: { pin: '2468' } });
    ok(goodUnlock.ok === true, 'correct PIN unlocks');
    await waitFor(() => pA.state.locked === false, 'unlocked broadcast');

    const host2 = track(await connect());
    const badResume = await emitAck(host2, 'host:resume', { code, pin: '1111' });
    ok(badResume.ok === false && badResume.code === 'BAD_PIN', 'resume with wrong PIN rejected');
    const goodResume = await emitAck(host2, 'host:resume', { code, pin: '2468' });
    ok(goodResume.ok === true && goodResume.code === code && goodResume.state.participants.length === 2, 'resume with PIN restores room');
    ok(String(goodResume.qrDataUrl).startsWith('data:image/png;base64,'), 'resume returns QR dataURL');
    host2._killed = true;
    console.log('  ✓ 잠금 중 조작 차단 · 잘못된 PIN 거부 · 올바른 PIN 해제 · 새 소켓에서 host:resume 복구 OK');

    /* ================= 재접속 · 점수 유지 · 닉네임 중복 ================= */
    section('20) 참가자 재접속 — 점수·팀 유지 · 중복 제거');
    const beforeA = host.state.participants.find(p => p.id === pidA);
    pA.disconnect();
    await waitFor(() => host.state.participants.find(p => p.id === pidA).connected === false, 'A marked offline');
    ok(host.state.participants.length === 2, 'participant kept while offline');
    const pA2 = track(await connect());
    const rejoin = await emitAck(pA2, 'player:join', { code, name: '일송', pid: pidA });
    ok(rejoin.ok === true && rejoin.pid === pidA, 'reconnected with same pid');
    ok(rejoin.you.score === beforeA.score && rejoin.you.teamId === beforeA.teamId, 'score & team preserved after reconnect');
    await waitFor(() => host.state.participants.find(p => p.id === pidA).connected === true, 'A online again');
    ok(host.state.participants.length === 2, 'no duplicate participant on reconnect');
    const pDup2 = track(await connect());
    const dupAgain = await emitAck(pDup2, 'player:join', { code, name: '일송' });
    ok(dupAgain.ok === false && dupAgain.code === 'NAME_TAKEN', 'duplicate nickname still blocked without pid');
    console.log(`  ✓ 일송 재접속: pid 유지 · 점수 ${beforeA.score}점 · 팀 유지 · 참가자 2명 그대로`);

    /* ================= 마무리 ================= */
    section('21) 대기 화면 복귀 · 정리');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: null } });
    ok(res.ok && res.type === null, 'back to lobby');
    await waitFor(() => pB.state.game.type === null, 'players back to lobby');
    const roomInfo = JSON.parse((await httpGet('/api/rooms/' + code)).body.toString());
    ok(roomInfo.exists === true && roomInfo.participants === 2, '/api/rooms/:code shows 2 participants');
    console.log(`  ✓ 대기 화면 복귀 · /api/rooms/${code} → 참가자 ${roomInfo.participants}명`);

    /* ================= 문항 편집 · 수량 설정 ================= */
    section('22) 문항 편집 · 수량 설정 — 추가·수정·삭제 · 수량 조절 · 참가자 실시간 반영 · 서버 검증');

    /* 22-1) host:resume 응답에 전체 콘텐츠 포함 · 기본값 확인 */
    ok(goodResume.content && goodResume.content.ox.items.length === DATA.OX_QUIZ.length + 1 && goodResume.content.ox.quantity === goodResume.content.ox.items.length, 'resume response includes room content (ox: default 50 + 1 added earlier)');
    ok(goodResume.content.charades.items.length === DATA.CHARADES.length && goodResume.content.choseong.quantity === DATA.CHOSEONG_QUIZ.length, 'default content for charades/choseong');
    ok(goodResume.content.balance.items.length === DATA.BALANCE_QUIZ.length && goodResume.content.secret.items.length === DATA.SECRET_MISSIONS.length, 'default content for balance/secret');
    ok(goodResume.content.cards.quantity === 16 && goodResume.content.dice.items.penalty.length === DATA.DICE.penalty.length, 'default content for cards/dice');

    /* 22-2) OX: 커스텀 3문제 · 수량 3 → 3문제만 순환 */
    const customOx = [
      { q: '테스트 문제 하나: 오늘은 월요일이다.', a: 'O', note: '보너스 해설' },
      { q: '테스트 문제 둘: 지구는 평평하다.', a: 'X', note: '' },
      { q: '테스트 문제 셋: 불고기는 맛있다.', a: 'O', note: '당연', timeSec: 8 }
    ];
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: customOx, quantity: 3 } });
    ok(res.ok === true && res.game === 'ox' && res.content.ox.items.length === 3 && res.content.ox.quantity === 3, 'content:set ox 3 items / quantity 3');
    ok(host.contentUpdates.length >= 1 && host.contentUpdates[host.contentUpdates.length - 1].ox.items.length === 3, 'host receives content:update');
    ok(pA2.contentUpdates.length === 0, 'participants do not receive content:update (host-only)');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'ox' } });
    await waitFor(() => pA2.state.game.type === 'ox' && pA2.state.game.total === 3, 'player sees ox total 3');
    res = await emitAck(host, 'host:action', { action: 'ox:start', payload: {} });
    ok(res.ok && res.qIndex === 0, 'ox:start index 0');
    await waitFor(() => pA2.state.game.phase === 'question' && pA2.state.game.question && pA2.state.game.question.q === customOx[0].q, 'player sees custom OX q1');
    ok(pA2.state.game.total === 3, 'player total = 3 while playing');
    const lockedEdit = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: customOx.slice(0, 2), quantity: 2 } });
    ok(lockedEdit.ok === false, 'content edit rejected while question is active');
    const beforeOxScore = host.state.participants.find(p => p.id === pidA).score;
    const ans1 = await emitAck(pA2, 'ox:answer', { ans: 'O' });
    ok(ans1.ok === true, 'A answers O on custom q1');
    await emitAck(host, 'host:action', { action: 'ox:reveal', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'result' && pA2.state.game.reveal, 'custom q1 reveal');
    ok(pA2.state.game.reveal.answer === 'O' && pA2.state.game.reveal.note === '보너스 해설', 'custom answer + note revealed');
    await waitFor(() => host.state.participants.find(p => p.id === pidA).score === beforeOxScore + 10, 'custom q1 correct → +10 score');
    res = await emitAck(host, 'host:action', { action: 'ox:next', payload: { timeSec: 15 } });
    ok(res.ok && res.qIndex === 1, 'ox:next → index 1');
    await waitFor(() => pA2.state.game.phase === 'question' && pA2.state.game.question.q === customOx[1].q, 'player sees custom q2');
    await emitAck(host, 'host:action', { action: 'ox:reveal', payload: {} });
    res = await emitAck(host, 'host:action', { action: 'ox:next', payload: { timeSec: 15 } });
    ok(res.ok && res.qIndex === 2, 'ox:next → index 2');
    await waitFor(() => pA2.state.game.phase === 'question' && pA2.state.game.qIndex === 2, 'q3 live');
    ok(pA2.state.game.timeSec === 8, 'per-question timeSec 8 overrides select 15');
    ok(pA2.state.game.question.q === customOx[2].q, 'player sees custom q3');
    await emitAck(host, 'host:action', { action: 'ox:reveal', payload: {} });
    res = await emitAck(host, 'host:action', { action: 'ox:next', payload: { timeSec: 15 } });
    ok(res.ok && res.qIndex === 0, 'after 3 questions wraps to 0 (quantity limit)');
    await emitAck(host, 'host:action', { action: 'ox:reset', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'idle', 'ox reset');

    /* 22-3) 문항 수정 · 추가 · 삭제 + 수량 보정 */
    const editedOx = [
      { q: customOx[0].q, a: 'O', note: '보너스 해설' },
      { q: '수정된 두 번째 문제', a: 'O', note: '수정 해설' },
      { q: '새로 추가한 세 번째 문제', a: 'X', note: '' }
    ];
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: editedOx, quantity: 2 } });
    ok(res.ok && res.content.ox.quantity === 2 && res.content.ox.items[1].q === '수정된 두 번째 문제' && res.content.ox.items.length === 3, 'edit + add item');
    await waitFor(() => pA2.state.game.total === 2, 'player total updated to 2 live');
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: editedOx.slice(0, 2), quantity: 99 } });
    ok(res.ok && res.content.ox.items.length === 2 && res.content.ox.quantity === 2, 'delete item + quantity 99 clamped to 2');
    await waitFor(() => pA2.state.game.total === 2, 'player total 2 after delete');
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: editedOx.slice(0, 1), quantity: 3 } });
    ok(res.ok && res.content.ox.items.length === 1 && res.content.ox.quantity === 1, 'delete down to 1 → quantity clamped to 1');
    await waitFor(() => pA2.state.game.total === 1, 'player total 1');

    /* 22-4) 서버 검증 — 빈 문항 · 잘못된 정답 · 개수 제한 · 긴 문자열/XSS · 수량 하한 · 알 수 없는 게임 */
    const badEmpty = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: [{ q: '   ', a: 'O' }] } });
    ok(badEmpty.ok === false, 'empty question rejected');
    const badAns = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: [{ q: '정답 이상', a: 'Y' }] } });
    ok(badAns.ok === false, 'invalid answer Y rejected');
    const badArr = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: [] } });
    ok(badArr.ok === false, 'empty list rejected');
    const tooMany = Array.from({ length: 101 }, (_, i) => ({ q: '문제 ' + i, a: 'O' }));
    const badMany = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: tooMany } });
    ok(badMany.ok === false, 'more than 100 questions rejected');
    const badKind = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'hack', items: [{ q: 'x', a: 'O' }] } });
    ok(badKind.ok === false, 'unknown game rejected');
    ok(host.state.game.total === 1, 'rejected edits did not change room content');
    const xss = '<img src=x onerror=alert(1)>' + 'A'.repeat(200);
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: [{ q: xss, a: 'X', note: '<script>alert(1)</script>' }], quantity: 1 } });
    ok(res.ok && res.content.ox.items[0].q.startsWith('<img src=x onerror=alert(1)>') && res.content.ox.items[0].q.length === 120, 'long/XSS text kept as plain text (truncated to 120)');
    ok(res.content.ox.items[0].note === '<script>alert(1)</script>', 'note stored as plain text for esc() rendering');
    const badQty = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: [{ q: '한 문제', a: 'X' }], quantity: 0 } });
    ok(badQty.ok && badQty.content.ox.quantity === 1, 'quantity 0 clamped to 1');

    /* 22-5) 초성 — 커스텀 문제·힌트·추가 정답 */
    const customChoseong = [{ category: '테스트', prompt: 'ㅌㅅㅌ', answer: '테스트', accept: ['테스트퀴즈'], hints: ['첫 번째 힌트', '두 번째 힌트'] }];
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'choseong', items: customChoseong, quantity: 1 } });
    ok(res.ok && res.content.choseong.items[0].accept[0] === '테스트퀴즈' && res.content.choseong.items[0].hints.length === 2, 'choseong content set');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'choseong' } });
    await waitFor(() => pA2.state.game.type === 'choseong' && pA2.state.game.total === 1, 'choseong total 1 on players');
    res = await emitAck(host, 'host:action', { action: 'text:start', payload: {} });
    ok(res.ok && res.qIndex === 0, 'choseong start index 0');
    await waitFor(() => pA2.state.game.phase === 'question' && pA2.state.game.prompt === 'ㅌㅅㅌ' && pA2.state.game.category === '테스트', 'player sees custom choseong prompt');
    ok(pA2.state.game.hintsTotal === 2, 'custom hints total 2');
    await emitAck(host, 'host:action', { action: 'text:hint', payload: {} });
    await waitFor(() => pA2.state.game.hintsShown === 1 && pA2.state.game.hints[0] === '첫 번째 힌트', 'custom hint 1 shown');
    const tAns = await emitAck(pA2, 'text:answer', { text: '테스트퀴즈' });
    ok(tAns.ok === true && tAns.correct === true && tAns.pts === 15, 'alternate accept answer correct +15');
    await emitAck(host, 'host:action', { action: 'text:reset', payload: {} });

    /* 22-6) 이모지 */
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'emoji', items: [{ category: '테스트', prompt: '🎉🔥', answer: '파티', hints: ['힌트'] }], quantity: 1 } });
    ok(res.ok, 'emoji content set');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'emoji' } });
    await waitFor(() => pA2.state.game.type === 'emoji' && pA2.state.game.total === 1, 'emoji total 1 on players');
    await emitAck(host, 'host:action', { action: 'text:start', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'question' && pA2.state.game.prompt === '🎉🔥' && pA2.state.game.category === '테스트', 'player sees custom emoji prompt');
    await emitAck(host, 'host:action', { action: 'text:reset', payload: {} });

    /* 22-7) 밸런스 */
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'balance', items: [{ a: '커피', b: '차' }, { a: '산', b: '바다' }], quantity: 2 } });
    ok(res.ok && res.content.balance.quantity === 2, 'balance content set 2');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'balance' } });
    await waitFor(() => pA2.state.game.type === 'balance' && pA2.state.game.total === 2, 'balance total 2 on players');
    res = await emitAck(host, 'host:action', { action: 'balance:start', payload: {} });
    ok(res.ok && res.qIndex === 0, 'balance start index 0');
    await waitFor(() => pA2.state.game.phase === 'question' && pA2.state.game.question && pA2.state.game.question.a === '커피' && pA2.state.game.question.b === '차', 'player sees custom balance A/B');
    const bv = await emitAck(pA2, 'balance:vote', { choice: 'B' });
    ok(bv.ok === true, 'vote works on custom balance');
    await emitAck(host, 'host:action', { action: 'balance:reveal', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'result' && pA2.state.game.counts && pA2.state.game.counts.B === 1, 'custom balance reveal counts');
    await emitAck(host, 'host:action', { action: 'balance:reset', payload: {} });

    /* 22-8) 몸으로 말해요 */
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'charades', items: [{ word: '테스트제시어1', cat: '테스트' }, { word: '테스트제시어2', cat: '테스트' }], quantity: 2 } });
    ok(res.ok && res.content.charades.quantity === 2, 'charades content set 2');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'charades' } });
    await waitFor(() => pA2.state.game.type === 'charades', 'charades selected');
    res = await emitAck(host, 'host:action', { action: 'charades:start', payload: { durationSec: 30 } });
    ok(res.ok, 'charades start with custom words');
    await waitFor(() => pA2.state.game.phase === 'running' && pA2.state.game.word && pA2.state.game.word.indexOf('테스트제시어') === 0, 'player sees custom charades word');
    const w1 = pA2.state.game.word;
    await emitAck(host, 'host:action', { action: 'charades:correct', payload: {} });
    await waitFor(() => pA2.state.game.word && pA2.state.game.word !== w1 && pA2.state.game.word.indexOf('테스트제시어') === 0, 'advances to the other custom word');
    await emitAck(host, 'host:action', { action: 'charades:end', payload: {} });
    await emitAck(host, 'host:action', { action: 'charades:reset', payload: {} });

    /* 22-9) 금기어·비밀 미션 */
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'secret', items: [{ type: '미션', emoji: '🎯', text: '커스텀 미션: 큰 소리로 웃기' }], quantity: 1 } });
    ok(res.ok, 'secret content set');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'secret' } });
    await waitFor(() => pA2.state.game.type === 'secret', 'secret selected');
    res = await emitAck(host, 'host:action', { action: 'secret:assign', payload: {} });
    ok(res.ok, 'secret assign with custom card');
    await waitFor(() => pA2.you && pA2.you.secret && pA2.you.secret.text === '커스텀 미션: 큰 소리로 웃기', 'player receives custom secret mission');
    ok(pA2.you.secret.emoji === '🎯' && pA2.you.secret.type === '미션', 'custom mission fields');
    await emitAck(host, 'host:action', { action: 'secret:reset', payload: {} });

    /* 22-10) 황금 룰렛 */
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'roulette' } });
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'roulette', items: ['커스텀1', '커스텀2', '커스텀3'] } });
    ok(res.ok && res.content.roulette.items.length === 3 && res.content.roulette.quantity === 3, 'roulette content set 3');
    await waitFor(() => pA2.state.game.items.length === 3 && pA2.state.game.items[0] === '커스텀1', 'player roulette items updated live');
    const oneItem = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'roulette', items: ['하나'] } });
    ok(oneItem.ok === false, 'roulette needs at least 2 items');

    /* 22-11) 팀 빌딩 주사위 (벌칙·미션·건배사) */
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'dice', items: { penalty: ['커스텀 벌칙 하나'], mission: ['커스텀 미션 하나'], cheers: ['커스텀 건배사'] } } });
    ok(res.ok && res.content.dice.items.penalty[0] === '커스텀 벌칙 하나', 'dice content set');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'teambuild' } });
    await waitFor(() => pA2.state.game.type === 'teambuild', 'teambuild selected');
    res = await emitAck(host, 'host:action', { action: 'teambuild:roll', payload: { dice: 'penalty' } });
    ok(res.ok && res.item === '커스텀 벌칙 하나', 'dice roll uses custom penalty item');
    await waitFor(() => pA2.state.game.dice && pA2.state.game.dice.item === '커스텀 벌칙 하나', 'player sees custom dice result');
    const emptyDice = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'dice', items: { penalty: [], mission: ['a'], cheers: ['b'] } } });
    ok(emptyDice.ok === false, 'empty dice list rejected');

    /* 22-12) 카드 장 수 */
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'cards' } });
    res = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'cards', quantity: 8 } });
    ok(res.ok && res.content.cards.quantity === 8, 'cards quantity 8');
    await waitFor(() => pA2.state.game.total === 8 && pA2.state.game.cards.length === 8, 'player card board 8 cards');
    const clampCards = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'cards', quantity: 99 } });
    ok(clampCards.ok && clampCards.content.cards.quantity === 24, 'cards quantity clamped to 24');
    await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'cards', quantity: 16 } });

    /* 22-13) 기본 문제로 초기화 · PIN 잠금 중 편집 차단 */
    res = await emitAck(host, 'host:action', { action: 'content:reset', payload: { game: 'ox' } });
    ok(res.ok && res.content.ox.items.length === DATA.OX_QUIZ.length && res.content.ox.quantity === DATA.OX_QUIZ.length && res.content.ox.items[0].q === DATA.OX_QUIZ[0].q, 'content:reset ox restores defaults');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'ox' } });
    await waitFor(() => pA2.state.game.total === DATA.OX_QUIZ.length, 'player sees restored default ox total');
    await emitAck(host, 'host:action', { action: 'host:lock', payload: {} });
    const lockedContent = await emitAck(host, 'host:action', { action: 'content:set', payload: { game: 'ox', items: [{ q: '잠금 중 편집', a: 'O' }] } });
    ok(lockedContent.ok === false && lockedContent.locked === true, 'content:set blocked while PIN locked');
    await emitAck(host, 'host:action', { action: 'host:unlock', payload: { pin: '2468' } });
    await waitFor(() => pA2.state.locked === false, 'unlocked again');
    const resetChoseong = await emitAck(host, 'host:action', { action: 'content:reset', payload: { game: 'choseong' } });
    ok(resetChoseong.ok && resetChoseong.content.choseong.items.length === DATA.CHOSEONG_QUIZ.length && resetChoseong.content.choseong.quantity === DATA.CHOSEONG_QUIZ.length, 'content:reset choseong restores defaults');
    const resetEmoji = await emitAck(host, 'host:action', { action: 'content:reset', payload: { game: 'emoji' } });
    ok(resetEmoji.ok && resetEmoji.content.emoji.items.length === DATA.EMOJI_QUIZ.length, 'content:reset emoji restores defaults');
    const resetBalance = await emitAck(host, 'host:action', { action: 'content:reset', payload: { game: 'balance' } });
    ok(resetBalance.ok && resetBalance.content.balance.items.length === DATA.BALANCE_QUIZ.length, 'content:reset balance restores defaults');
    console.log('  ✓ OX 3문제만 진행 → 수정·추가·삭제·수량 보정 & 서버 검증(빈 문항·정답·100개 제한·XSS 텍스트·수량 0→1) · 초성·이모지·밸런스·몸으로말해요·비밀미션·룰렛·주사위·카드 커스텀 반영 · 초기화 · 잠금 차단 OK');

    /* ================= 🏅 올림픽 연타 5종 (16~20) ================= */
    section('23) [게임 16~20] 🏅 올림픽 연타 5종 — 교대/연속 처리 · 시상대·점수 적립 · 조정 팀전/개인전 자동 전환');

    /* 23-1) 데이터 · 헬스 체크 · 기본 모드 라벨 */
    ok(health.games === 20 && health.version === '1.3.0', 'health reports 20 games · v1.3.0');
    ok(DATA.GAME_LIST.length === 20, 'GAME_LIST 20종');
    const olyList = DATA.GAME_LIST.filter(g => g.no >= 16);
    ok(olyList.length === 5 && ['olympic_100m', 'olympic_swim', 'olympic_weight', 'olympic_cycle', 'olympic_rowing'].every((k, i) => olyList[i].key === k && olyList[i].no === 16 + i), '16~20번 올림픽 5종 순서');
    ok(DATA.GAME_GUIDE.olympic_100m.mode === 'both' && DATA.GAME_GUIDE.olympic_swim.mode === 'both' && DATA.GAME_GUIDE.olympic_weight.mode === 'both' && DATA.GAME_GUIDE.olympic_cycle.mode === 'both' && DATA.GAME_GUIDE.olympic_rowing.mode === 'team', '올림픽 모드 라벨 (4종 개인·팀 / 조정 팀전)');
    const htmlHost20 = (await httpGet('/host')).body.toString();
    ok(htmlHost20.includes('게임 설명서 · 20종') && htmlHost20.includes('20종 레크리에이션'), '/host 헤더·설명서 20종 표기');
    const hostJs20 = (await httpGet('/host.js')).body.toString();
    ok(hostJs20.includes('game-row-olympic') && hostJs20.includes('올림픽 연타 5종') && hostJs20.includes('stageOlympic') && hostJs20.includes('oly-podium'), 'host.js 올림픽 구분 영역·시상대 렌더링 코드');
    const playJs20 = (await httpGet('/play.js')).body.toString();
    ok(playJs20.includes('olympic:tap') && playJs20.includes('playOlympic') && playJs20.includes('data-oly'), 'play.js 올림픽 참가자 화면·터치 이벤트');

    /* 23-2) 16. 100m 달리기 — 교대 2m / 같은 발 연속 1m / seq 묶음 / 점수·팀 합산 */
    const scoreBeforeOly = host.state.participants.map(p => ({ id: p.id, score: p.score, teamId: p.teamId }));
    const teamBeforeOly = host.state.teams.map(t => ({ id: t.id, score: t.score }));
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'olympic_100m' } });
    ok(res.ok && res.type === 'olympic_100m', 'select olympic_100m');
    await waitFor(() => pA2.state.game.type === 'olympic_100m' && pB.state.game.type === 'olympic_100m', 'players synced to 100m');
    ok(pA2.state.game.phase === 'idle' && pA2.state.game.round === 0 && pA2.state.game.durationMs === 10000 && pA2.state.game.finish === 100, '100m idle 기본 10초 · 결승선 100m');
    res = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(res.ok && res.durationMs === 3000 && res.countdownMs === 500, 'olympic:start (테스트용 3초 · 카운트다운 0.5초)');
    await waitFor(() => pA2.state.game.phase === 'countdown', '100m countdown');
    const earlyTap = await emitAck(pA2, 'olympic:tap', { side: 'L' });
    ok(earlyTap.ok === false && /시작 전/.test(earlyTap.error), '카운트다운 중 터치 거부');
    await waitFor(() => pA2.state.game.phase === 'running', '100m running', 3000);
    const seq100 = [];
    for (let i = 0; i < 10; i++) seq100.push(await emitAck(pA2, 'olympic:tap', { side: i % 2 === 0 ? 'L' : 'R' }));
    ok(seq100.every(x => x.ok && x.alternating === true), '10회 교대 터치 모두 정상(alternating)');
    ok(seq100[9].dist === 20 && seq100[9].taps === 10 && seq100[9].combo === 10, '교대 10회 → 20m · 10연속 교대');
    const same100a = await emitAck(pA2, 'olympic:tap', { side: 'L' });
    ok(same100a.ok && same100a.alternating === true && same100a.dist === 22, 'R 직후 L → 교대 성공 +2m (22m)');
    const same100b = await emitAck(pA2, 'olympic:tap', { side: 'L' });
    ok(same100b.ok && same100b.alternating === false && same100b.dist === 23 && same100b.combo === 1, '같은 발 연속 → 0.5배(+1m) · 23m');
    const batch100 = await emitAck(pA2, 'olympic:tap', { seq: ['R', 'L', 'R'] });
    ok(batch100.ok && batch100.accepted === 3 && batch100.dist === 29 && batch100.taps === 15, 'seq 묶음 3회(R,L,R) → +6m = 29m (15타)');
    const bSeq100 = [];
    for (let i = 0; i < 4; i++) bSeq100.push(await emitAck(pB, 'olympic:tap', { side: 'L' }));
    ok(bSeq100[0].dist === 2 && bSeq100[1].dist === 3 && bSeq100[3].dist === 5, 'B 같은 발 4연타 → 2+1+1+1 = 5m');
    const badSide = await emitAck(pA2, 'olympic:tap', { side: 'X' });
    ok(badSide.ok === false, '잘못된 방향(X) 거부');
    await waitFor(() => host.state.game.live && host.state.game.live.length === 2 && host.state.game.live[0].name === '일송' && host.state.game.live[0].dist === 29, '100m live leaderboard');
    ok(host.state.game.live[0].taps === 15 && host.state.game.live[1].name === '영탁' && host.state.game.live[1].dist === 5, 'live TOP 8 거리·터치 수');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, '100m result', 5000);
    const r100 = host.state.game.results;
    ok(r100.ranking[0].name === '일송' && r100.ranking[0].dist === 29 && r100.ranking[0].rank === 1, '100m 1위 일송 29m');
    ok(r100.ranking[1].name === '영탁' && r100.ranking[1].dist === 5 && r100.ranking[1].rank === 2, '100m 2위 영탁 5m');
    ok(r100.awards.length === 2 && r100.awards[0].pts === 20 && r100.awards[1].pts === 15 && r100.podium.length === 2, '100m 시상대 🥇+20 / 🥈+15');
    await waitFor(() => pA2.state.game.phase === 'result' && pA2.state.game.results && pB.state.game.phase === 'result', 'players receive 100m result');
    ok(host.state.participants.find(p => p.id === pidA).score === scoreBeforeOly.find(p => p.id === pidA).score + 20, 'A 개인 점수 +20');
    ok(host.state.participants.find(p => p.id === pidB).score === scoreBeforeOly.find(p => p.id === pidB).score + 15, 'B 개인 점수 +15');
    const teamIdA = scoreBeforeOly.find(p => p.id === pidA).teamId;
    const teamIdB = scoreBeforeOly.find(p => p.id === pidB).teamId;
    const teamInit = id => teamBeforeOly.find(t => t.id === id).score;
    const teamNow = id => host.state.teams.find(t => t.id === id).score;
    if (teamIdA && teamIdB && teamIdA !== teamIdB) {
      ok(teamNow(teamIdA) === teamInit(teamIdA) + 20 && teamNow(teamIdB) === teamInit(teamIdB) + 15, '소속 팀 점수에도 +20 / +15 자동 합산');
    }
    await waitFor(() => pA2.toasts.some(t => t.text.includes('금메달') && t.text.includes('+20')), '금메달 토스트 수신');
    ok(pB.toasts.some(t => t.text.includes('은메달') && t.text.includes('+15')), '은메달 토스트 수신');
    ok(pA2.celebrates.length >= 1 && /일송/.test(pA2.celebrates[pA2.celebrates.length - 1].text), '1위 폭죽 celebrate 이벤트');

    /* 23-2b) 100m 결승선 통과 → 제한시간(20초)을 기다리지 않고 즉시 시상식 */
    res = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 20000, countdownMs: 500 } });
    ok(res.ok && res.durationMs === 20000, '100m 2회차 시작(제한 20초)');
    await waitFor(() => pA2.state.game.phase === 'running', '100m round2 running', 3000);
    const tCross = Date.now();
    const cross1 = await emitAck(pA2, 'olympic:tap', { seq: Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 'L' : 'R')) });
    ok(cross1.ok && cross1.dist === 60 && cross1.finished === false, '30회 교대 → 60m');
    const cross2 = await emitAck(pA2, 'olympic:tap', { seq: Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 'L' : 'R')) });
    ok(cross2.ok && cross2.dist === 100 && cross2.finished === true, '50회 교대 → 100m 결승선 통과!');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'finish line ends race early', 2500);
    ok(Date.now() - tCross < 4000, '20초 제한을 기다리지 않고 결승선 통과 즉시 시상식 (' + (Date.now() - tCross) + 'ms)');
    ok(host.state.game.results.ranking[0].finished === true && host.state.game.results.ranking[0].dist === 100, '결승선 통과 기록 100m');
    ok(host.state.game.results.ranking[1].dist === 0 && host.state.game.results.awards.length === 1, '0m 참가자는 시상 제외(금메달 1명)');
    await emitAck(host, 'host:action', { action: 'olympic:reset', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'idle', '100m reset idle');

    /* 23-3) 17. 자유형 50m 수영 — 교대 1m / 같은 팔 0.5m */
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'olympic_swim' } });
    ok(res.ok && res.type === 'olympic_swim', 'select olympic_swim');
    await waitFor(() => pA2.state.game.type === 'olympic_swim' && pA2.state.game.phase === 'idle', 'swim idle');
    ok(pA2.state.game.finish === 50, '수영 종료선 50m');
    res = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(res.ok, 'swim start');
    await waitFor(() => pA2.state.game.phase === 'running', 'swim running', 3000);
    let swLast = null;
    for (let i = 0; i < 10; i++) swLast = await emitAck(pA2, 'olympic:tap', { side: i % 2 === 0 ? 'L' : 'R' });
    ok(swLast.dist === 10 && swLast.alternating === true, '수영 교대 10회 → 10m');
    const swSame1 = await emitAck(pA2, 'olympic:tap', { side: 'R' });
    ok(swSame1.alternating === false && swSame1.dist === 10.5, '같은 팔 연속 → 0.5m (10.5m)');
    const swSame2 = await emitAck(pA2, 'olympic:tap', { side: 'R' });
    ok(swSame2.alternating === false && swSame2.dist === 11, '같은 팔 연속 2번째 → 11m');
    for (let i = 0; i < 6; i++) await emitAck(pB, 'olympic:tap', { side: i % 2 === 0 ? 'L' : 'R' });
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'swim result', 5000);
    const rSwim = host.state.game.results;
    ok(rSwim.ranking[0].name === '일송' && rSwim.ranking[0].dist === 11 && rSwim.awards[0].pts === 20, '수영 1위 일송 11m +20');
    ok(rSwim.ranking[1].name === '영탁' && rSwim.ranking[1].dist === 6 && rSwim.awards[1].pts === 15, '수영 2위 영탁 6m +15');
    await emitAck(host, 'host:action', { action: 'olympic:reset', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'idle', 'swim reset idle');

    /* 23-4) 18. 역도 — 4kg/터치 · 60/100/140/180kg 단계 연출 */
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'olympic_weight' } });
    ok(res.ok && res.type === 'olympic_weight', 'select olympic_weight');
    await waitFor(() => pA2.state.game.type === 'olympic_weight' && pA2.state.game.phase === 'idle', 'weight idle');
    const wToastStart = pA2.toasts.length;
    res = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(res.ok, 'weight start');
    await waitFor(() => pA2.state.game.phase === 'running', 'weight running', 3000);
    const wA1 = await emitAck(pA2, 'olympic:tap', { seq: Array(30).fill('T') });
    ok(wA1.ok && wA1.kg === 120 && wA1.taps === 30 && wA1.milestone === 2, '역도 30타 → 120kg · 60/100 돌파');
    const wToasts1 = pA2.toasts.slice(wToastStart).map(t => t.text);
    ok(wToasts1.some(t => t.includes('60kg')) && wToasts1.some(t => t.includes('100kg')) && !wToasts1.some(t => t.includes('140kg')), '60kg 동(🥉) · 100kg 은(🥈) 단계 연출 토스트');
    const wA2 = await emitAck(pA2, 'olympic:tap', { seq: Array(15).fill('T') });
    ok(wA2.kg === 180 && wA2.milestone === 4, '45타 → 180kg 신기록 돌파');
    const wToasts2 = pA2.toasts.slice(wToastStart).map(t => t.text);
    ok(wToasts2.some(t => t.includes('140kg')) && wToasts2.some(t => t.includes('180kg') && t.includes('신기록')), '140kg 금(🥇) · 180kg 신기록 연출 토스트');
    const wB = await emitAck(pB, 'olympic:tap', { seq: Array(10).fill('T') });
    ok(wB.kg === 40 && wB.milestone === 0, 'B 10타 → 40kg (60kg 미달)');
    await waitFor(() => host.state.game.live && host.state.game.live.length === 2 && host.state.game.live[0].name === '일송' && host.state.game.live[0].kg === 180, 'weight live kg leaderboard');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'weight result', 5000);
    const rW = host.state.game.results;
    ok(rW.ranking[0].name === '일송' && rW.ranking[0].kg === 180 && rW.awards[0].pts === 20, '역도 1위 일송 180kg +20');
    ok(rW.ranking[1].name === '영탁' && rW.ranking[1].kg === 40 && rW.awards[1].pts === 15, '역도 2위 영탁 40kg +15');
    await emitAck(host, 'host:action', { action: 'olympic:reset', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'idle', 'weight reset idle');

    /* 23-5) 19. 사이클 — 연타 템포로 속도·거리, 부스트 */
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'olympic_cycle' } });
    ok(res.ok && res.type === 'olympic_cycle', 'select olympic_cycle');
    await waitFor(() => pA2.state.game.type === 'olympic_cycle' && pA2.state.game.phase === 'idle', 'cycle idle');
    res = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(res.ok, 'cycle start');
    await waitFor(() => pA2.state.game.phase === 'running', 'cycle running', 3000);
    const cA1 = await emitAck(pA2, 'olympic:tap', { seq: Array(6).fill('T') });
    ok(cA1.ok && cA1.kmh === 72 && cA1.boost === true && cA1.taps === 6, '사이클 6연타 → 최고 속도 72km/h 부스트');
    ok(typeof cA1.dist === 'number' && cA1.dist < 2, '출발 직후 누적 거리 거의 0');
    await sleep(300);
    const cA2 = await emitAck(pA2, 'olympic:tap', { seq: ['T'] });
    ok(cA2.dist > 3, '0.3초 달린 뒤 거리 누적 (' + cA2.dist + 'm)');
    const cB1 = await emitAck(pB, 'olympic:tap', { seq: ['T'] });
    ok(cB1.kmh === 16 && cB1.boost === false, 'B 1연타 → 16km/h (부스트 아님)');
    await sleep(250);
    await waitFor(() => host.state.game.live && host.state.game.live.length === 2 && host.state.game.live[0].name === '일송', 'cycle live leaderboard');
    ok(host.state.game.live[0].dist > host.state.game.live[1].dist && host.state.game.live[0].topKmh === 72 && host.state.game.live[1].taps === 1, 'cycle live: 일송 선두 · 최고 72km/h');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'cycle result', 5000);
    const rC = host.state.game.results;
    ok(rC.ranking[0].name === '일송' && rC.ranking[0].kmh === 72 && rC.ranking[0].dist > 10 && rC.awards[0].pts === 20, '사이클 1위 일송 · 최고 72km/h · ' + rC.ranking[0].dist + 'm +20');
    ok(rC.ranking[1].name === '영탁' && rC.ranking[1].dist > 0 && rC.awards[1].pts === 15, '사이클 2위 영탁 +15');
    await emitAck(host, 'host:action', { action: 'olympic:reset', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'idle', 'cycle reset idle');

    /* 23-6) 20. 조정 보트 — 팀 없는 방 → 개인전 모드 자동 전환 */
    res = await emitAck(host, 'host:action', { action: 'teams:setup', payload: { count: 0 } });
    ok(res.ok && res.teamCount === 0, 'teams:setup 0 → 팀 해제');
    await waitFor(() => host.state.teams.length === 0, 'teams cleared');
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'olympic_rowing' } });
    ok(res.ok && res.type === 'olympic_rowing', 'select olympic_rowing');
    await waitFor(() => pA2.state.game.type === 'olympic_rowing' && pA2.state.game.phase === 'idle', 'rowing idle');
    ok(pA2.state.game.mode === 'individual', '팀 없는 방 → 개인전 모드 표시');
    res = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(res.ok && res.mode === 'individual', '조정 개인전 모드 자동 시작');
    await waitFor(() => pA2.state.game.phase === 'running', 'rowing ind running', 3000);
    ok(host.state.game.mode === 'individual' && host.state.game.liveTeamMode === false, 'live: 개인전 모드 (개인 보트)');
    const rA1 = await emitAck(pA2, 'olympic:tap', { seq: Array(10).fill('T') });
    ok(rA1.dist === 20 && rA1.taps === 10, '개인 보트 10회 → 20m');
    await emitAck(pB, 'olympic:tap', { seq: Array(4).fill('T') });
    await waitFor(() => host.state.game.live && host.state.game.live.length === 2 && host.state.game.live[0].name === '일송' && host.state.game.live[0].dist === 20, 'rowing ind live');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'rowing ind result', 5000);
    const rRi = host.state.game.results;
    ok(rRi.mode === 'individual' && rRi.ranking[0].name === '일송' && rRi.ranking[0].dist === 20 && rRi.awards[0].pts === 20, '조정 개인전 1위 일송 20m +20');
    ok(rRi.ranking[1].name === '영탁' && rRi.ranking[1].dist === 8 && rRi.awards[1].pts === 15, '조정 개인전 2위 영탁 8m +15');
    await emitAck(host, 'host:action', { action: 'olympic:reset', payload: {} });
    await waitFor(() => pA2.state.game.phase === 'idle', 'rowing ind reset idle');

    /* 23-7) 20. 조정 보트 — 팀이 있는 방 → 팀전 모드 (팀원 평균으로 인원 공정 보정) */
    const pC = track(await connect());
    const joinC = await emitAck(pC, 'player:join', { code, name: '민수' });
    ok(joinC.ok === true, '조정 팀전용 3번째 참가자 민수 입장');
    const pidC = joinC.pid;
    res = await emitAck(host, 'host:action', { action: 'teams:setup', payload: { count: 2 } });
    ok(res.ok && res.teamCount === 2, '3명 → 2팀 재배정');
    await waitFor(() => host.state.teams.length === 2 && host.state.teams.some(t => t.memberIds.length === 2) && host.state.teams.some(t => t.memberIds.length === 1), '2팀 (2명 팀 · 1명 팀)');
    const bigTeam = host.state.teams.find(t => t.memberIds.length === 2);
    const smallTeam = host.state.teams.find(t => t.memberIds.length === 1);
    const sockByPid = { [pidA]: pA2, [pidB]: pB, [pidC]: pC };
    const nameByPid = id => host.state.participants.find(p => p.id === id).name;
    const psBefore = {}; host.state.participants.forEach(p => { psBefore[p.id] = p.score; });
    const tsBefore = {}; host.state.teams.forEach(t => { tsBefore[t.id] = t.score; });
    res = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(res.ok && res.mode === 'team', '조정 팀전 모드 자동 시작');
    await waitFor(() => pA2.state.game.phase === 'running', 'rowing team running', 3000);
    ok(host.state.game.mode === 'team' && host.state.game.liveTeamMode === true, 'live: 팀전 모드 (팀 보트)');
    await emitAck(sockByPid[bigTeam.memberIds[0]], 'olympic:tap', { seq: Array(20).fill('T') });
    await emitAck(sockByPid[bigTeam.memberIds[1]], 'olympic:tap', { seq: Array(10).fill('T') });
    await emitAck(sockByPid[smallTeam.memberIds[0]], 'olympic:tap', { seq: Array(8).fill('T') });
    await waitFor(() => host.state.game.live && host.state.game.live.length === 2 && host.state.game.live[0].teamId === bigTeam.id && host.state.game.live[0].dist === 30, 'rowing team live: 2명 팀 30m(평균 15회) 선두');
    ok(host.state.game.live[1].teamId === smallTeam.id && host.state.game.live[1].dist === 16 && host.state.game.live[0].total === 30 && host.state.game.live[0].members === 2, 'live 팀 행: 총합·평균·인원 포함');
    await waitFor(() => host.state.game.phase === 'result' && host.state.game.results, 'rowing team result', 5000);
    const rRt = host.state.game.results;
    ok(rRt.mode === 'team' && rRt.ranking.length === 2, '조정 팀전 결과 2팀');
    ok(rRt.ranking[0].teamId === bigTeam.id && rRt.ranking[0].avg === 15 && rRt.ranking[0].dist === 30 && rRt.ranking[0].total === 30 && rRt.ranking[0].members === 2, '1위 2명 팀: 평균 15회 → 30m (총 30회 · 2명)');
    ok(rRt.ranking[1].teamId === smallTeam.id && rRt.ranking[1].avg === 8 && rRt.ranking[1].dist === 16 && rRt.ranking[1].members === 1, '2위 1명 팀: 평균 8회 → 16m (인원 공정 보정)');
    ok(rRt.awards[0].teamId === bigTeam.id && rRt.awards[0].pts === 20 && rRt.awards[1].teamId === smallTeam.id && rRt.awards[1].pts === 15, '팀 시상대 🥇+20 / 🥈+15');
    ok(rRt.playerTop && rRt.playerTop.length === 3 && rRt.playerTop[0].taps === 20, '개인 기여 TOP (최고 20회) 포함');
    await waitFor(() => host.state.teams.find(t => t.id === bigTeam.id).score === tsBefore[bigTeam.id] + 20, '우승 팀 점수 +20 (팀원 수와 무관하게 1회만 적립)');
    ok(host.state.teams.find(t => t.id === smallTeam.id).score === tsBefore[smallTeam.id] + 15, '2위 팀 점수 +15');
    for (const pid of bigTeam.memberIds) ok(host.state.participants.find(p => p.id === pid).score === psBefore[pid] + 20, '우승 팀원 개인 점수 +20 (' + nameByPid(pid) + ')');
    ok(host.state.participants.find(p => p.id === smallTeam.memberIds[0]).score === psBefore[smallTeam.memberIds[0]] + 15, '2위 팀원 개인 점수 +15 (' + nameByPid(smallTeam.memberIds[0]) + ')');
    await waitFor(() => pA2.state.game.phase === 'result' && pA2.state.game.results, 'players receive rowing team result');
    ok(pA2.celebrates.length >= 1 && /조정 보트/.test(pA2.celebrates[pA2.celebrates.length - 1].text), '조정 보트 1위 폭죽 celebrate 이벤트');

    /* 23-8) 오류 처리 — 진행 중 재시작 거부 · 올림픽 아닌 게임에서의 요청 거부 */
    res = await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'olympic_100m' } });
    await waitFor(() => host.state.game.type === 'olympic_100m', 'switched to 100m for error tests');
    res = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(res.ok, '오류 테스트용 100m 시작');
    const dupStart = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(dupStart.ok === false && /이미 진행 중/.test(dupStart.error), '진행 중 olympic:start 거부');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: 'ox' } });
    const notOlyTap = await emitAck(pA2, 'olympic:tap', { side: 'L' });
    ok(notOlyTap.ok === false && /올림픽 게임이 아니/.test(notOlyTap.error), '올림픽 게임이 아닐 때 olympic:tap 거부');
    const notOlyStart = await emitAck(host, 'host:action', { action: 'olympic:start', payload: { durationMs: 3000, countdownMs: 500 } });
    ok(notOlyStart.ok === false, '올림픽 게임이 아닐 때 olympic:start 거부');
    await emitAck(host, 'host:action', { action: 'game:select', payload: { type: null } });
    await waitFor(() => host.state.game.type === null, 'back to lobby after olympic tests');
    console.log('  ✓ 100m 교대/연속(0.5배)/seq 묶음 · 결승선 조기 종료 · 수영 50m · 역도 60/100/140/180kg 연출 · 사이클 72km/h 부스트·거리 · 조정 개인전/팀전 자동 전환(평균 15회=30m vs 8회=16m) · 시상대 +20/+15/+10·팀 합산 OK');

    /* ================= 게임 설명서 · 개인전/팀전 구분 ================= */
    section('24) 게임 설명서 · 개인전/팀전 구분 — 20종 데이터 · 배지/필터 UI 마크업 · GAME_GUIDE.md · v1.3.0');
    ok(health.version === '1.3.0', 'health reports version 1.3.0');
    const rHostGuide = await httpGet('/host');
    const hostHtml = rHostGuide.body.toString();
    ok(hostHtml.includes('id="guide-btn"') && hostHtml.includes('data-action="ui:guide-open"') && hostHtml.includes('📖 설명서'), '/host 상단에 📖 설명서 버튼');
    ok(hostHtml.includes('id="guide-modal"') && hostHtml.includes('id="guide-filters"') && hostHtml.includes('id="guide-list"'), '/host 설명서 모달 마크업 존재');
    const rHostJs = await httpGet('/host.js');
    const hostJs = rHostJs.body.toString();
    ok(hostJs.includes('ui:guide-filter') && hostJs.includes('ui:guide-run') && hostJs.includes('mode-badge'), 'host.js 설명서 필터·빠른 시작·배지 렌더링');
    ok(DATA.GAME_GUIDE && typeof DATA.GAME_GUIDE === 'object', 'games_data.js exports GAME_GUIDE');
    ok(DATA.MODE_LABELS && DATA.MODE_LABELS.solo === '개인전' && DATA.MODE_LABELS.team === '팀전' && DATA.MODE_LABELS.both === '개인·팀', 'MODE_LABELS 3종');
    const guideKeys = DATA.GAME_LIST.map(g => g.key);
    ok(Object.keys(DATA.GAME_GUIDE).length === 20 && guideKeys.every(k => DATA.GAME_GUIDE[k]), '20종 모두 설명서 항목 존재');
    const guideMissing = [];
    for (const k of guideKeys) {
      const gd = DATA.GAME_GUIDE[k];
      if (!['solo', 'team', 'both'].includes(gd.mode)) guideMissing.push(k + ':mode');
      for (const f of ['summary', 'player', 'host', 'scoring', 'time', 'tip']) if (!gd[f] || String(gd[f]).trim().length < 4) guideMissing.push(k + ':' + f);
    }
    ok(guideMissing.length === 0, '모든 게임 설명서 필드(mode·summary·player·host·scoring·time·tip) 채워짐' + (guideMissing.length ? ' — ' + guideMissing.join(',') : ''));
    const byMode = { solo: [], team: [], both: [] };
    guideKeys.forEach(k => byMode[DATA.GAME_GUIDE[k].mode].push(k));
    ok(byMode.solo.length === 11 && byMode.team.length === 3 && byMode.both.length === 6, `분류 11/3/6 (${byMode.team.join(',')} / ${byMode.both.join(',')})`);
    ok(byMode.team.includes('charades') && byMode.team.includes('teambuild') && byMode.team.includes('olympic_rowing') && ['speedtap', 'roulette', 'olympic_100m', 'olympic_swim', 'olympic_weight', 'olympic_cycle'].every(k => byMode.both.includes(k)) && byMode.solo.includes('lucky'), '팀전=몸으로 말해요·팀 빌딩·조정 보트 / 개인·팀=광속 연타·룰렛 + 올림픽 4종(100m·수영·역도·사이클)');
    const fs = require('fs');
    const mdPath = path.join(ROOT, 'GAME_GUIDE.md');
    ok(fs.existsSync(mdPath), 'GAME_GUIDE.md 파일 존재');
    const md = fs.readFileSync(mdPath, 'utf8');
    ok(DATA.GAME_LIST.every(g => md.includes(g.name)), 'GAME_GUIDE.md에 20종 게임 이름 모두 포함');
    ok(md.includes('개인전') && md.includes('팀전') && md.includes('개인·팀'), 'GAME_GUIDE.md 개인전/팀전/개인·팀 구분 포함');
    ok(md.includes('20종') && md.includes('1.3.0') && md.includes('🏅'), 'GAME_GUIDE.md 20종 · v1.3.0 · 올림픽 구분 표기');
    console.log('  ✓ GAME_GUIDE 20종 · 11 개인전 / 3 팀전 / 6 개인·팀 · 설명서 모달 마크업 · GAME_GUIDE.md · v1.3.0 OK');

    console.log('\n==============================================================');
    console.log(` ✅ 전체 통과: ${passed}개 검증 · 실패 0건`);
    console.log('==============================================================');
  } catch (e) {
    failures.push(e);
    console.error('\n❌ 테스트 실패:', e && e.message);
    if (e && e.stack) console.error(e.stack.split('\n').slice(1, 4).join('\n'));
  } finally {
    for (const s of sockets) { try { s.disconnect(); } catch (e) { /* ignore */ } }
    await sleep(100);
    server._killed = true;
    try { server.kill('SIGTERM'); } catch (e) { /* ignore */ }
    await sleep(150);
    if (failures.length) process.exit(1);
    process.exit(0);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
