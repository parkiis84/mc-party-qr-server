'use strict';

/* =====================================================================
 *  MC 파티 스테이지 — 자동 통합 테스트 (HTTP + QR + Socket.IO 15종)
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
    s.on('room:update', st => { s.state = st; });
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
    ok(health.games === 15, 'health reports 15 games');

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
