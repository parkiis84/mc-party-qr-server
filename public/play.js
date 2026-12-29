/* =====================================================================
 *  MC 파티 스테이지 — 참가자 모바일 화면 컨트롤러
 *  QR 스캔 → 닉네임 입력 → 1초 입장 → 실시간 게임 동기화
 * ===================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = PartyFX.esc;
  const socket = io({ reconnection: true, reconnectionDelay: 700, reconnectionAttempts: 60 });

  const params = new URLSearchParams(location.search);
  let roomCode = (params.get('room') || params.get('code') || '').trim();
  if (!/^\d{4}$/.test(roomCode)) roomCode = '';

  const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
  const lsDel = k => { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } };

  let state = null;
  let you = null;
  let pid = '';
  let inPlay = false;
  let autoJoinTried = false;
  let playSig = '';

  /* ---------- 로컬 상태 (서버 상태와 합쳐 화면 구성) ---------- */
  let winClosedRound = -1;
  let celebratedRound = -1;
  let luckyRollAt = 0;
  let secretFlippedFor = null;
  let myVote = null, myVoteQIndex = -1;
  let myPick = null, myPickRound = -1;
  let localCount = 0, pendingTaps = 0, flushTimer = null;
  let speedRound = -1, speedGoSignal = -1, speedEndSignal = -1, lastSpeedBeep = -1;
  let trafficLocal = { tapped: false, ms: null, foul: false };
  let trafficRoundSeen = -1;
  let timerLocal = { stopped: false, ms: null, diffSec: null };
  let timerRoundSeen = -1, timerGoSignal = -1;
  let bombBoomSignal = -1, lastBombVib = 0;
  let lastCelebrateAt = 0;
  /* ---------- 🏅 올림픽 연타 5종 로컬 상태 ---------- */
  let olyRound = -1, olyType = '';
  let olyLocal = null;
  let olyQueue = [];
  let olyFlushTimer = null;
  let olyGoSignal = -1, olyEndSignal = -1, lastOlyBeep = -1;

  const signed = sec => (sec >= 0 ? '+' : '-') + Math.abs(sec).toFixed(2);
  function vibrate(p) { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* ignore */ } }

  /* =================================================================
   *  입장 화면
   * ================================================================= */
  function joinErr(msg) { $('join-err').textContent = msg || ''; }

  function initJoinUI() {
    const savedName = lsGet('mcparty_name') || '';
    if (savedName) $('join-name').value = savedName;
    if (roomCode) {
      $('join-code').textContent = roomCode;
      $('join-code-wrap').classList.add('hidden');
      fetch('/api/rooms/' + roomCode).then(r => r.json()).then(info => {
        if (info && info.exists && info.teams && info.teams.length) showTeamSelect(info.teams);
      }).catch(() => {});
    } else {
      $('join-code').textContent = '직접 입력';
      $('join-code-wrap').classList.remove('hidden');
    }
    $('join-btn').addEventListener('click', doJoin);
    $('join-name').addEventListener('keydown', e => { if (e.key === 'Enter') doJoin(); });
    $('join-code-input').addEventListener('keydown', e => { if (e.key === 'Enter') $('join-name').focus(); });
  }

  function showTeamSelect(teams) {
    const sel = $('join-team');
    sel.innerHTML = '<option value="">자동 배정 (MC가 나눠 줘요)</option>' +
      teams.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
    $('join-team-wrap').classList.remove('hidden');
  }

  function doJoin() {
    PartyFX.audio.unlock();
    let code = roomCode;
    if (!code) {
      code = ($('join-code-input').value || '').trim();
      if (!/^\d{4}$/.test(code)) { joinErr('4자리 방 코드를 입력해 주세요.'); return; }
      roomCode = code;
    }
    const name = ($('join-name').value || '').trim().slice(0, 12);
    if (!name) { joinErr('닉네임을 입력해 주세요.'); return; }
    joinErr('');
    const savedPid = roomCode ? lsGet('mcparty_pid_' + roomCode) : null;
    const teamId = $('join-team').value || undefined;
    $('join-btn').disabled = true;
    socket.emit('player:join', { code: roomCode, name, pid: savedPid || undefined, teamId }, res => {
      $('join-btn').disabled = false;
      if (!res || !res.ok) {
        joinErr((res && res.error) || '입장하지 못했어요. 다시 시도해 주세요.');
        if (res && res.code === 'NAME_TAKEN') { $('join-name').focus(); $('join-name').select(); }
        return;
      }
      afterJoin(res);
    });
  }

  function afterJoin(res) {
    pid = res.pid;
    state = res.state;
    you = res.you;
    inPlay = true;
    lsSet('mcparty_pid_' + roomCode, pid);
    lsSet('mcparty_name', you.name);
    $('join-screen').classList.add('hidden');
    $('play-app').classList.remove('hidden');
    playSig = '';
    PartyFX.audio.unlock();
    render(true);
    vibrate(40);
  }

  function kickToJoin(msg) {
    inPlay = false;
    pid = '';
    if (roomCode) lsDel('mcparty_pid_' + roomCode);
    $('play-app').classList.add('hidden');
    $('join-screen').classList.remove('hidden');
    joinErr(msg || '다시 입장해 주세요.');
    playSig = '';
  }

  /* =================================================================
   *  Socket 이벤트
   * ================================================================= */
  socket.on('connect', () => {
    PartyFX.clock.sync(socket);
    if (inPlay) {
      socket.emit('player:join', { code: roomCode, name: you ? you.name : '', pid }, res => {
        if (res && res.ok) { state = res.state; you = res.you; render(true); }
        else kickToJoin('연결이 끊겨 다시 입장해 주세요.');
      });
      return;
    }
    if (!autoJoinTried && roomCode) {
      const savedPid = lsGet('mcparty_pid_' + roomCode);
      const savedName = lsGet('mcparty_name');
      if (savedPid && savedName) {
        autoJoinTried = true;
        socket.emit('player:join', { code: roomCode, name: savedName, pid: savedPid }, res => {
          if (res && res.ok) afterJoin(res);
          else lsDel('mcparty_pid_' + roomCode);
        });
      }
    }
  });
  socket.on('disconnect', () => {
    if (inPlay) PartyFX.toast('⚠️ 연결이 끊겼어요 — 다시 연결 중…', 'bad');
  });
  socket.on('room:update', s => {
    if (!inPlay) return;
    state = s;
    render();
  });
  socket.on('you:update', y => {
    if (!inPlay) return;
    you = y;
    renderTop();
    render();
  });
  socket.on('toast', t => {
    if (!t) return;
    PartyFX.toast(t.text, t.kind);
    if (t.kind === 'win') { try { PartyFX.audio.win(); } catch (e) { /* ignore */ } vibrate(80); }
    else if (t.kind === 'bad') { vibrate([150, 80, 150]); try { PartyFX.audio.buzz(); } catch (e) { /* ignore */ } }
  });
  socket.on('celebrate', ev => {
    if (!ev) return;
    const now = Date.now();
    if (now - lastCelebrateAt < 500) return;
    lastCelebrateAt = now;
    showBanner(ev.text || '🎉 축하합니다!');
    PartyFX.confetti($('fx-canvas'), { count: 170, duration: 3200 });
    try { PartyFX.audio.win(); } catch (e) { /* ignore */ }
  });
  socket.on('bomb:receive', ev => {
    if (ev && ev.toId === pid) vibrate([220, 100, 220]);
  });
  socket.on('kick', ev => {
    kickToJoin((ev && ev.reason) || '다른 곳에서 접속했어요.');
  });

  function showBanner(text) {
    const old = $('celebrate-banner');
    if (old) old.remove();
    const b = document.createElement('div');
    b.id = 'celebrate-banner';
    b.className = 'celebrate-banner';
    b.textContent = text;
    document.body.appendChild(b);
    setTimeout(() => { if (b.parentNode) b.remove(); }, 3000);
  }

  /* =================================================================
   *  렌더링
   * ================================================================= */
  function renderTop() {
    if (!you) return;
    $('me-name').textContent = you.name;
    const tb = $('me-team');
    if (you.teamName) {
      tb.textContent = you.teamName;
      tb.style.background = you.teamColor || '#F5C451';
      tb.classList.remove('hidden');
    } else {
      tb.classList.add('hidden');
    }
    $('me-score').textContent = '⭐ ' + (you.score || 0) + '점';
  }

  function housekeeping(g) {
    if (g.type === 'balance' && g.qIndex !== myVoteQIndex) { myVoteQIndex = g.qIndex; myVote = null; }
    if (g.type === 'telepathy' && g.round !== myPickRound) { myPickRound = g.round; myPick = null; }
    if (g.type === 'speedtap' && g.round !== speedRound) {
      speedRound = g.round; localCount = 0; pendingTaps = 0;
      speedGoSignal = -1; speedEndSignal = -1; lastSpeedBeep = -1;
    }
    if (g.type === 'traffic' && g.round !== trafficRoundSeen) {
      trafficRoundSeen = g.round;
      trafficLocal = { tapped: false, ms: null, foul: false };
    }
    if (g.type === 'timer' && g.round !== timerRoundSeen) {
      timerRoundSeen = g.round;
      timerLocal = { stopped: false, ms: null, diffSec: null };
      timerGoSignal = -1;
    }
    if (g.type === 'bomb' && g.round !== bombBoomSignal && g.phase !== 'boom') bombBoomSignal = -1;
    if (isOlyType(g.type) && (g.round !== olyRound || g.type !== olyType)) {
      olyRound = g.round; olyType = g.type;
      resetOlyLocal();
      olyGoSignal = -1; olyEndSignal = -1; lastOlyBeep = -1;
    }
  }

  function playSigFor(g) {
    const t = g.type || 'lobby';
    const p = g.phase || 'idle';
    switch (t) {
      case 'lucky':
        return [t, p, g.round, (g.winners || []).map(w => w.id + ':' + w.name).join(','), winClosedRound === g.round ? 'closed' : 'open'].join('|');
      case 'roulette':
        return [t, p, g.result ? g.result.at : 0, g.items.join(',')].join('|');
      case 'cards':
        return [t, p, g.flippedCount, g.cards.map(c => c.revealed ? (c.id + ':' + c.byId) : c.id).join(',')].join('|');
      case 'speedtap': {
        const mine = g.phase === 'result' && g.results ? (g.results.ranking.find(r => r.pid === pid) || {}).count : '';
        return [t, p, g.round, g.durationMs, mine].join('|');
      }
      case 'traffic':
        return [t, p, g.round, trafficLocal.foul ? 'F' : (trafficLocal.tapped ? 'T' + trafficLocal.ms : 'N')].join('|');
      case 'timer':
        return [t, p, g.round, g.targetSec, timerLocal.stopped ? 'S' + timerLocal.ms : 'N'].join('|');
      case 'bomb':
        return [t, p, g.round, g.holderId, g.boomHolderId].join('|');
      case 'ox':
        return [t, p, g.qIndex, (g.answers && g.answers[pid]) ? g.answers[pid].ans : '-', g.reveal ? g.reveal.answer : ''].join('|');
      case 'choseong':
      case 'emoji': {
        const mine = g.answers ? g.answers.find(a => a.pid === pid) : null;
        const solved = mine && mine.ok ? 'ME' : (g.solved ? 'OTHER' : 'NONE');
        return [t, p, g.qIndex, g.hintsShown, solved, g.reveal ? g.reveal.answer : ''].join('|');
      }
      case 'balance':
        return [t, p, g.qIndex, myVote || '-'].join('|');
      case 'charades':
        return [t, p, g.round, g.score.correct, g.score.pass].join('|');
      case 'secret':
        return [t, p, you.secret ? you.secret.text : '', you.secretChecked ? 'C' : 'N',
          secretFlippedFor === (you.secret ? you.secret.text : '') ? 'F' : 'B', g.summary ? 'sum' : ''].join('|');
      case 'telepathy':
        return [t, p, g.round, myPick || '-', g.phase === 'result' ? ((g.top ? g.top.join(',') : '') + (g.allSame ? 'A' : 'N')) : ''].join('|');
      case 'teambuild':
        return [t, p, g.teamCount, you.teamId || '-', g.dice ? (g.dice.round + '|' + g.dice.kind + '|' + g.dice.item) : '',
          state.teams.map(x => x.id + ':' + x.memberIds.length).join(',')].join('|');
      case 'olympic_100m':
      case 'olympic_swim':
      case 'olympic_weight':
      case 'olympic_cycle':
      case 'olympic_rowing':
        return [t, p, g.round, g.durationMs, g.mode || '-', g.results ? 'r' : ''].join('|');
      default: {
        const w = state.winner;
        return [t, w ? w.name + w.score : '', you.teamId || '', you.teamName || '', you.score || 0].join('|');
      }
    }
  }

  function render(force) {
    if (!state || !you || !inPlay) return;
    renderTop();
    const g = state.game || { type: null, phase: 'idle' };
    housekeeping(g);
    const sig = playSigFor(g);
    if (!force && sig === playSig) return;
    playSig = sig;
    const mainEl = $('play-main');
    const bombHolder = g.type === 'bomb' && g.phase === 'active' && g.holderId === pid;
    mainEl.className = 'play-screen' + (bombHolder ? ' bomb-holder' : '');
    mainEl.innerHTML = playHTML(g);
    afterRender(g);
  }

  function afterRender(g) {
    // 럭키 추첨: 내가 당첨 → 황금 폭죽 + 진동 + 사운드
    if (g.type === 'lucky' && g.phase === 'result' && g.winners && g.winners.some(w => w.id === pid) && winClosedRound !== g.round) {
      if (celebratedRound !== g.round) {
        celebratedRound = g.round;
        PartyFX.confetti($('fx-canvas'), { count: 220, duration: 4200, colors: PartyFX.GOLD_COLORS, power: 10 });
        vibrate([120, 60, 120, 60, 300]);
        try { PartyFX.audio.win(); } catch (e) { /* ignore */ }
      }
    }
    // 텔레피시 결과: 내가 점수를 얻었으면 알림
    if (isOlyType(g.type)) {
      if (g.phase === 'running') {
        if (!olyLocal) resetOlyLocal();
        updateOlyHud();
      } else if (g.phase === 'result') {
        flushOlyQueue();
      }
    }
  }

  function playHTML(g) {
    switch (g.type) {
      case 'lucky': return playLucky(g);
      case 'roulette': return playRoulette(g);
      case 'cards': return playCards(g);
      case 'speedtap': return playSpeedtap(g);
      case 'traffic': return playTraffic(g);
      case 'timer': return playTimer(g);
      case 'bomb': return playBomb(g);
      case 'ox': return playOx(g);
      case 'choseong':
      case 'emoji': return playText(g);
      case 'balance': return playBalance(g);
      case 'charades': return playCharades(g);
      case 'secret': return playSecret(g);
      case 'telepathy': return playTelepathy(g);
      case 'teambuild': return playTeambuild(g);
      case 'olympic_100m':
      case 'olympic_swim':
      case 'olympic_weight':
      case 'olympic_cycle':
      case 'olympic_rowing': return playOlympic(g);
      default: return playLobby();
    }
  }

  /* ---------- 게임별 참가자 화면 ---------- */
  function playLobby() {
    const teamLine = you.teamName
      ? `소속 팀: <b style="color:${you.teamColor}">${esc(you.teamName)}</b>`
      : '팀은 MC가 나눠 줄 거예요';
    return `<div class="p-card gold">
        <div style="font-size:56px">🎉</div>
        <div class="p-big">${esc(you.name)} 님, 입장 완료!</div>
        <div class="p-sub" style="margin-top:6px">${teamLine}</div>
      </div>
      <div class="wait-dots">📱✨🎤</div>
      <p class="p-title">MC가 게임을 고를 때까지 잠시만요!</p>
      <p class="p-sub">화면을 켜 두면 게임이 시작되면 <b>자동으로</b> 바뀌어요.</p>
      ${you.score ? `<div class="p-card"><div class="p-sub">내 점수</div><div class="p-big gold-text">${you.score}점</div></div>` : ''}
      ${state.winner ? `<div class="p-card gold"><div class="p-big">🏆 우승: ${esc(state.winner.name)}</div></div>` : ''}`;
  }

  function playLucky(g) {
    if (g.phase === 'result' && g.winners && g.winners.some(w => w.id === pid) && winClosedRound !== g.round) {
      return `<div class="win-screen">
          <div class="ws-emoji">🎉</div>
          <div class="ws-title">축하합니다!</div>
          <div class="ws-name">${esc(you.name)} 님 당첨!</div>
          <p class="p-sub" style="color:#fff3c4">황금 폭죽이 터졌어요! 모두에게 인사해 주세요 👏</p>
          <button class="btn btn-gold btn-lg" data-action="ui:close-win">확인</button>
        </div>`;
    }
    if (g.phase === 'result' && g.winners && g.winners.some(w => w.id === pid)) {
      return `<div class="p-card gold"><div class="p-big gold-text">🎉 나는 당첨자!</div><p class="p-sub">축하합니다!</p></div>`;
    }
    if (g.phase === 'drawing') {
      return `<p class="p-title">🎰 럭키 드로우</p><p class="p-sub">이미 응모 완료! 두구두구두구…</p><div class="p-huge gold-text" id="pl-lucky-roll">🎲</div><p class="p-sub">MC 화면에서 당첨자가 공개돼요!</p>`;
    }
    if (g.phase === 'result') {
      return `<p class="p-title">🎰 당첨자 발표</p><p class="p-sub">아쉽지만 다음 기회에! 🙌</p><div class="p-card"><div class="p-sub">당첨자</div><div class="p-big gold-text">${g.winners.map(w => esc(w.name)).join(', ')}</div></div>`;
    }
    return `<div class="p-card gold"><div style="font-size:52px">🎰</div><div class="p-big">럭키 드로우 자동 응모 완료!</div><p class="p-sub" style="margin-top:6px">닉네임 <b>${esc(you.name)}</b>으로 응모돼 있어요. MC가 뽑기를 누르면 시작!</p></div><div class="wait-dots">🍀✨🍀</div>`;
  }

  function playRoulette(g) {
    if (g.phase === 'spinning') {
      return `<p class="p-title">🎡 황금 룰렛</p><div style="font-size:96px; animation: spinSlow 1.1s linear infinite; display:inline-block">🎡</div><div class="p-big gold-text">룰렛이 돌아가는 중…!</div><p class="p-sub">MC 화면의 룰렛을 함께 지켜봐요!</p>`;
    }
    if (g.phase === 'result' && g.result) {
      return `<p class="p-title">🎯 룰렛 결과</p><div class="p-giant gold-text">${esc(g.result.label)}</div><p class="p-sub">MC 화면에서 확인하세요!</p>${(g.history || []).length ? `<div class="pill-list">${g.history.map(h => `<span class="pill">${esc(h.label)}</span>`).join('')}</div>` : ''}`;
    }
    return `<div class="p-card"><div style="font-size:52px">🎡</div><div class="p-big">황금 룰렛 준비 중</div><p class="p-sub" style="margin-top:6px">MC가 돌리기를 누르면 룰렛이 돌아갑니다!</p></div><div class="pill-list">${g.items.map(i => `<span class="pill">${esc(i)}</span>`).join('')}</div>`;
  }

  function playCards(g) {
    const mine = g.cards.find(c => c.revealed && c.byId === pid);
    const done = g.phase === 'done';
    const cols = g.total <= 16 ? 4 : (g.total <= 20 ? 5 : 6);
    const tiles = g.cards.map(c => {
      if (c.revealed) return `<div class="card-tile revealed ${c.points < 0 ? 'neg' : ''}"><span class="ce">${esc(c.emoji)}</span><span>${esc(c.label)}</span></div>`;
      const dis = (mine || done) ? 'disabled' : '';
      return `<button class="card-tile play back" data-action="play:card" data-payload='{"cardId":${c.id}}' ${dis}></button>`;
    }).join('');
    let mineCard;
    if (mine) mineCard = `<div class="p-card ${mine.points < 0 ? 'coral' : 'gold'}"><div class="p-sub">내가 뒤집은 카드</div><div class="p-big ${mine.points < 0 ? 'coral-text' : 'gold-text'}">${esc(mine.emoji)} ${esc(mine.label)}${mine.points ? ` (${mine.points > 0 ? '+' : ''}${mine.points}점)` : ''}</div></div>`;
    else if (done) mineCard = `<div class="p-card"><div class="p-big">카드를 다 뒤집었어요!</div></div>`;
    else mineCard = `<p class="p-sub">👇 카드를 한 장 골라 터치! (한 사람당 1장)</p>`;
    return `<p class="p-title">🃏 행운의 카드</p><p class="p-sub">${g.flippedCount} / ${g.total} 뒤집힘</p>
      <div class="cardgrid cols-${cols}">${tiles}</div>${mineCard}`;
  }

  function playSpeedtap(g) {
    if (g.phase === 'countdown') {
      return `<p class="p-title">⚡ 광속 연타 배틀</p><p class="p-sub">3·2·1 후 동시에 시작! 손가락 준비!</p><div class="p-huge gold-text" id="pl-cd">3</div><p class="p-sub">${Math.round(g.durationMs / 1000)}초 동안 최대한 많이 터치!</p>`;
    }
    if (g.phase === 'tapping') {
      const shown = Math.max(localCount, (g.counts && g.counts[pid]) || 0);
      return `<div class="tap-pad" id="tap-pad"><span class="tp-count" id="tp-count">${shown}</span><span class="tp-label">🔥 미친 듯이 터치!!</span><span class="tp-time" id="tp-time">남은 시간 --</span></div>`;
    }
    if (g.phase === 'result' && g.results) {
      const mine = g.results.ranking.find(r => r.pid === pid) || { count: 0, rank: 0 };
      const top = (g.results.top10 || []).slice(0, 5);
      const myTeam = state.teams.find(t => t.id === you.teamId);
      const ts = myTeam && g.results.teamStats ? g.results.teamStats.find(t => t.teamId === myTeam.id) : null;
      return `<p class="p-title">⚡ 결과 발표</p>
        <div class="p-card gold"><div class="p-sub">내 기록</div><div class="p-huge gold-text">${mine.count}<span style="font-size:0.35em">회</span></div><div class="p-big">${mine.rank ? mine.rank + '위!' : ''}</div></div>
        <div class="ranking">${top.map(r => `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}" style="${r.pid === pid ? 'outline:2px solid var(--gold)' : ''}"><span class="rk">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위'}</span><span class="nm">${esc(r.name)}${r.pid === pid ? ' (나)' : ''}</span><span class="val">${r.count}회</span></div>`).join('')}</div>
        ${ts ? `<div class="teamstat"><div class="ts" style="border-left-color:${myTeam.color}">${esc(myTeam.name)}<b>총 ${ts.total}회</b>평균 ${ts.avg}회 · ${ts.members.length}명</div></div>` : ''}`;
    }
    return `<div class="p-card gold"><div style="font-size:52px">⚡</div><div class="p-big">광속 연타 배틀 준비 중!</div><p class="p-sub" style="margin-top:6px">MC가 시작하면 3·2·1 후 모두의 폰에서 동시에 시작돼요. 손가락 풀어 두세요!</p></div><div class="wait-dots">⚡⚡⚡</div>`;
  }

  function playTraffic(g) {
    if (g.phase === 'waiting') {
      if (trafficLocal.foul) {
        return `<div class="traffic-screen red"><div class="t-emoji">😱</div><div class="t-text">부정출발!</div><div class="t-sub">빨간불에 눌렀어요… 이번 판은 기록 없음!</div></div>`;
      }
      return `<div id="traffic-area" class="traffic-screen red"><div class="t-emoji">🔴</div><div class="t-text">빨간불! 기다리세요…</div><div class="t-sub">초록불로 바뀌는 순간 화면을 터치!</div></div>`;
    }
    if (g.phase === 'go') {
      if (trafficLocal.foul) return `<div class="traffic-screen off"><div class="t-emoji">😱</div><div class="t-text">부정출발…</div><div class="t-sub">다음 판에서 다시 도전!</div></div>`;
      if (trafficLocal.tapped) {
        return `<div class="traffic-screen green"><div class="t-emoji">⚡</div><div class="t-text">${trafficLocal.ms}ms!</div><div class="t-sub">다른 사람을 기다리는 중…</div></div>`;
      }
      return `<div id="traffic-area" class="traffic-screen green"><div class="t-emoji">🟢</div><div class="t-text">지금 터치!!</div><div class="t-sub">빠를수록 좋아요!</div></div>`;
    }
    if (g.phase === 'result' && g.results) {
      const mine = g.results.ranking.find(r => r.pid === pid);
      const top = g.results.ranking.slice(0, 5);
      let mineHtml;
      if (mine) mineHtml = `<div class="p-card gold"><div class="p-sub">내 기록</div><div class="p-huge gold-text">${mine.ms}<span style="font-size:0.35em">ms</span></div><div class="p-big">${mine.rank}위!</div></div>`;
      else if (trafficLocal.foul || g.results.fouls.includes(you.name)) mineHtml = `<div class="p-card coral"><div class="p-big coral-text">😱 부정출발</div><div class="p-sub">이번 판 기록 없음</div></div>`;
      else mineHtml = `<div class="p-card"><div class="p-big">미터치 / 기록 없음</div></div>`;
      return `<p class="p-title">🚦 반응속도 결과</p>${mineHtml}<div class="ranking">${top.map(r => `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}" style="${r.pid === pid ? 'outline:2px solid var(--gold)' : ''}"><span class="rk">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위'}</span><span class="nm">${esc(r.name)}${r.pid === pid ? ' (나)' : ''}</span><span class="val">${r.ms}ms</span></div>`).join('') || '<div class="muted">유효 기록 없음</div>'}</div>`;
    }
    return `<div class="p-card"><div style="font-size:52px">🚦</div><div class="p-big">신호등 반응속도 준비 중!</div><p class="p-sub" style="margin-top:6px">빨간불일 때 누르면 <b class="coral-text">부정출발</b>! 초록불이 되는 순간 가장 빨리 터치하세요!</p></div><div class="wait-dots">🔴🟡🟢</div>`;
  }

  function playTimer(g) {
    if (g.phase === 'countdown') {
      return `<p class="p-title">⏱️ 정확히 ${g.targetSec}초 맞추기</p><p class="p-sub">3·2·1 후 스톱워치가 몰래 시작돼요!</p><div class="p-huge mint-text" id="pl-cd">3</div><p class="p-sub">화면에 시간은 보이지 않아요 — 감으로 세세요!</p>`;
    }
    if (g.phase === 'running') {
      if (timerLocal.stopped) {
        const d = timerLocal.diffSec == null ? 0 : timerLocal.diffSec;
        return `<p class="p-title">⏱️ 멈췄어요!</p><div class="p-card mint"><div class="p-sub">내 기록</div><div class="p-huge mint-text">${(timerLocal.ms / 1000).toFixed(2)}<span style="font-size:0.35em">초</span></div><div class="p-big">목표 ${g.targetSec}초 · ${signed(d)}초</div></div><p class="p-sub">결과 발표를 기다리는 중…</p>`;
      }
      return `<p class="p-title">⏱️ ${g.targetSec}초라고 느껴질 때 STOP!</p><button id="timer-stop-btn" class="big-action stop"><span>STOP!</span><span class="sub">정확히 ${g.targetSec}초가 지난 순간 누르세요</span></button>`;
    }
    if (g.phase === 'result' && g.results) {
      const mine = g.results.ranking.find(r => r.pid === pid);
      let mineHtml;
      if (mine) mineHtml = `<div class="p-card ${mine.rank <= 3 ? 'gold' : ''}"><div class="p-sub">내 기록 · 목표 ${g.results.targetSec}초</div><div class="p-huge ${mine.rank <= 3 ? 'gold-text' : 'mint-text'}">${signed(mine.diffSec)}<span style="font-size:0.35em">초</span></div><div class="p-big">${mine.rank}위!</div></div>`;
      else mineHtml = `<div class="p-card coral"><div class="p-big">⏰ 시간 초과!</div><div class="p-sub">다음엔 꼭 STOP을 눌러요</div></div>`;
      const top = g.results.ranking.slice(0, 5);
      return `<p class="p-title">⏱️ 결과 발표</p>${mineHtml}<div class="ranking">${top.map(r => `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}" style="${r.pid === pid ? 'outline:2px solid var(--gold)' : ''}"><span class="rk">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위'}</span><span class="nm">${esc(r.name)}${r.pid === pid ? ' (나)' : ''}</span><span class="val">${signed(r.diffSec)}초</span></div>`).join('')}</div>`;
    }
    return `<div class="p-card mint"><div style="font-size:52px">⏱️</div><div class="p-big">정확히 ${g.targetSec}초 맞추기</div><p class="p-sub" style="margin-top:6px">시작하면 화면이 시간을 숨겨요. ${g.targetSec}초가 지났다고 <b>느껴질 때</b> STOP을 누르세요!</p></div><div class="wait-dots">⏳</div>`;
  }

  function playBomb(g) {
    if (g.phase === 'active') {
      if (g.holderId === pid) {
        return `<div style="font-size:84px">💣</div><div class="p-big">폭탄이 당신에게!!</div><p class="p-sub" style="color:#fff">다른 사람에게 얼른 넘기세요!</p><button class="bomb-btn" data-action="play:bomb-pass">👉 패스!</button><p class="p-sub" style="color:#ffd0d6">지금까지 ${g.passCount}번 패스 · 시간이 되면 터져요!</p>`;
      }
      return `<div class="p-card coral"><div style="font-size:64px">💣</div><div class="p-big">폭탄은 <span class="coral-text">${esc(g.holderName)}</span> 님에게!</div><p class="p-sub" style="margin-top:6px">아직 ${g.passCount}번 패스 · 자기 차례가 오기 전에 심호흡 😅</p></div><div class="wait-dots">👀</div>`;
    }
    if (g.phase === 'boom') {
      if (g.boomHolderId === pid) {
        return `<div class="p-card coral" style="animation: shake 0.4s infinite"><div style="font-size:90px">💥</div><div class="p-huge coral-text">펑!</div><div class="p-big">당신이 터졌습니다!</div><p class="p-sub" style="margin-top:6px">다음 판에서 복수하세요 🔥</p></div>`;
      }
      return `<div class="p-card"><div style="font-size:70px">😮‍💨</div><div class="p-big">안 터졌다!</div><p class="p-sub" style="margin-top:6px">💥 ${esc(g.boomHolderName || '')} 님이 터졌어요</p></div>`;
    }
    return `<div class="p-card"><div style="font-size:52px">💣</div><div class="p-big">폭탄 돌리기 준비 중!</div><p class="p-sub" style="margin-top:6px">곧 누군가에게 폭탄이 갑니다. 당신 차례에 <b class="coral-text">빨갛게 번쩍이면</b> 얼른 패스!</p></div><div class="wait-dots">💣</div>`;
  }

  function playOx(g) {
    if (g.phase === 'question' && g.question) {
      const myAns = g.answers && g.answers[pid] ? g.answers[pid].ans : null;
      const msg = myAns
        ? `제출 완료! <b>${myAns}</b>를 골랐어요 · 정답 발표를 기다리는 중…`
        : 'O 또는 X를 터치! (한 번만 제출돼요)';
      return `<div class="timerbar" style="max-width:100%"><i id="pl-progress" style="width:100%"></i></div>
        <p class="p-sub" style="margin:0">남은 시간 <b class="gold-text" id="pl-remain">--</b></p>
        <div class="p-big" style="margin:8px 0">${esc(g.question.q)}</div>
        <div class="ox-buttons">
          <button class="ox-btn o ${myAns === 'O' ? 'chosen' : ''}" data-action="play:ox" data-payload='{"ans":"O"}' ${myAns ? 'disabled' : ''}>O</button>
          <button class="ox-btn x ${myAns === 'X' ? 'chosen' : ''}" data-action="play:ox" data-payload='{"ans":"X"}' ${myAns ? 'disabled' : ''}>X</button>
        </div>
        <p class="p-sub" style="margin-top:4px">${msg}</p>`;
    }
    if (g.phase === 'result' && g.reveal) {
      const rv = g.reveal;
      const myAns = g.answers && g.answers[pid] ? g.answers[pid].ans : null;
      const ok = myAns === rv.answer;
      return `<p class="p-title">⭕ OX 결과</p>
        <div class="p-card"><div class="p-sub">문제</div><div class="p-big" style="font-size:19px">${esc(g.question.q)}</div></div>
        <div class="p-huge ${rv.answer === 'O' ? 'mint-text' : 'coral-text'}">정답은 ${rv.answer}!</div>
        ${rv.note ? `<p class="p-sub">${esc(rv.note)}</p>` : ''}
        <div class="p-card ${ok ? 'gold' : 'coral'}">
          <div class="p-big ${ok ? 'gold-text' : 'coral-text'}">${ok ? '✅ 정답! +10점' : (myAns ? '❌ 아쉬워요!' : '⏰ 제출 못 했어요')}</div>
          <div class="p-sub" style="margin-top:4px">내 선택: ${myAns || '없음'} · O ${g.counts.O}명 / X ${g.counts.X}명</div>
        </div>`;
    }
    return `<div class="p-card"><div style="font-size:52px">⭕❌</div><div class="p-big">스피드 OX 퀴즈 준비 중!</div><p class="p-sub" style="margin-top:6px">문제가 나오면 화면의 O / X를 빠르게 터치! 정답이면 <b class="gold-text">+10점</b></p></div><div class="wait-dots">⭕❌</div>`;
  }

  function playText(g) {
    const isEmoji = g.type === 'emoji';
    const name = isEmoji ? '이모지 퀴즈' : '초성·노래 제목 맞히기';
    if (g.phase === 'question') {
      const mine = g.answers ? g.answers.find(a => a.pid === pid) : null;
      const mineOk = !!(mine && mine.ok);
      const promptEl = isEmoji
        ? `<div style="font-size:clamp(56px,18vw,92px);line-height:1.15">${esc(g.prompt)}</div>`
        : `<div class="p-huge gold-text" style="letter-spacing:0.08em">${esc(g.prompt)}</div>`;
      const hints = g.hints.length ? `<div class="p-hints">${g.hints.map((h, i) => `<div class="p-hint">💡 힌트 ${i + 1} · ${esc(h)}</div>`).join('')}</div>` : '';
      let status, form;
      if (mineOk) {
        const pts = g.firstCorrectName === you.name ? 15 : 10;
        status = `<div class="p-card mint"><div class="p-big mint-text">🎯 정답! +${pts}점</div></div>`;
        form = '';
      } else {
        status = g.solved
          ? `<p class="p-sub">이미 <b class="mint-text">${esc(g.firstCorrectName || '')}</b> 님이 정답! 그래도 맞히면 <b class="gold-text">+10점</b>이에요!</p>`
          : `<p class="p-sub">정답을 입력하고 제출! (가장 빠르면 +15점)</p>`;
        form = `<form id="text-answer-form" class="answer-form" autocomplete="off">
            <input id="text-answer-input" class="input" maxlength="40" placeholder="정답 입력" enterkeyhint="send" autocomplete="off">
            <button type="submit" class="btn btn-gold">제출</button>
          </form><div id="answer-feedback" class="p-sub"></div>`;
      }
      return `<span class="badge mint">${esc(g.category || '')}</span>${promptEl}${hints}${status}${form}`;
    }
    if (g.phase === 'result') {
      const rv = g.reveal || { answer: '?' };
      return `<p class="p-title">${isEmoji ? '😀' : '🔤'} ${name}</p><div class="p-giant gold-text">정답: ${esc(rv.answer)}</div><p class="p-sub">${esc(g.prompt || '')}</p><p class="p-sub">다음 문제에서 또 도전! 🔥</p>`;
    }
    return `<div class="p-card"><div style="font-size:52px">${isEmoji ? '😀' : '🔤'}</div><div class="p-big">${name} 준비 중!</div><p class="p-sub" style="margin-top:6px">화면의 ${isEmoji ? '이모지' : '초성'}를 보고 정답을 빠르게 입력해요! 가장 빠른 정답 <b class="gold-text">+15점</b></p></div><div class="wait-dots">${isEmoji ? '😀❓' : 'ㄱㄴㄷ'}</div>`;
  }

  function playBalance(g) {
    if (g.phase === 'question' && g.question) {
      const voted = myVote;
      const dis = voted ? 'disabled' : '';
      return `<p class="p-title">⚖️ 어느 쪽을 고르시나요?</p>
        <div class="balance-pick">
          <button class="balance-opt A ${voted === 'A' ? 'chosen' : ''}" data-action="play:balance" data-payload='{"choice":"A"}' ${dis}>🅰️ ${esc(g.question.a)}</button>
          <button class="balance-opt B ${voted === 'B' ? 'chosen' : ''}" data-action="play:balance" data-payload='{"choice":"B"}' ${dis}>🅱️ ${esc(g.question.b)}</button>
        </div>
        <p class="p-sub">${voted ? `✅ 투표 완료! <b>${voted}</b>를 골랐어요 · 결과는 MC가 공개할 때까지 비밀!` : '한 번만 투표할 수 있어요! (결과는 MC 화면에서 공개)'}</p>`;
    }
    if (g.phase === 'result' && g.question) {
      const total = g.counts.A + g.counts.B;
      const pA = total ? Math.round(g.counts.A / total * 100) : 50;
      const pB = total ? 100 - pA : 50;
      const mine = myVote ? (myVote === 'A' ? g.question.a : g.question.b) : null;
      return `<p class="p-title">⚖️ 결과 발표!</p>
        <div class="balance-side A" style="width:100%;min-height:64px;font-size:22px">🅰️ ${esc(g.question.a)}</div>
        <div class="gauge" style="margin-top:0"><div class="gauge-bar"><div class="gauge-a" style="width:${pA}%">${total ? pA + '%' : ''}</div><div class="gauge-b" style="width:${pB}%">${total ? pB + '%' : ''}</div></div>
          <div class="gauge-labels"><span>A ${g.counts.A}표</span><span>${total ? pA + '% vs ' + pB + '%' : ''}</span><span>B ${g.counts.B}표</span></div></div>
        <div class="balance-side B" style="width:100%;min-height:64px;font-size:22px">🅱️ ${esc(g.question.b)}</div>
        ${mine ? `<p class="p-sub">내 선택: <b>${esc(mine)}</b> — ${myVote === 'A' ? pA : pB}%가 함께했어요!</p>` : '<p class="p-sub">이번엔 투표하지 않았네요!</p>'}`;
    }
    return `<div class="p-card"><div style="font-size:52px">⚖️</div><div class="p-big">극과 극 밸런스 게임 준비 중!</div><p class="p-sub" style="margin-top:6px">A vs B 중 더 끌리는 쪽을 터치!</p></div><div class="wait-dots">⚖️</div>`;
  }

  function playCharades(g) {
    if (g.phase === 'running') {
      const items = [['clap', '👏', '박수'], ['fire', '🔥', '불꽃'], ['laugh', '😂', '웃음'], ['heart', '❤️', '하트']];
      return `<p class="p-title">📣 응원 보내기!</p><p class="p-sub">팀 대표가 몸으로 설명 중! 버튼으로 힘을 보내 주세요 💪</p>
        <div class="cheer-buttons">${items.map(([k, e, l]) => `<button class="cheer-btn" data-cheer="${k}"><span style="font-size:1em">${e}</span><span>${l} <b id="cheer-count-${k}">${g.cheer[k] || 0}</b></span></button>`).join('')}</div>
        <p class="p-sub">⏰ 남은 시간 <b class="gold-text" id="pl-remain">--</b>초</p>`;
    }
    if (g.phase === 'result') {
      return `<div class="p-card gold"><div style="font-size:64px">🏁</div><div class="p-big">끝!</div><div class="p-big gold-text">정답 ${g.score.correct}개 · 패스 ${g.score.pass}개</div><p class="p-sub" style="margin-top:6px">다 같이 박수 👏👏👏</p></div>`;
    }
    return `<div class="p-card"><div style="font-size:52px">🤸</div><div class="p-big">몸으로 말해요 준비 중!</div><p class="p-sub" style="margin-top:6px">팀 대표가 몸으로 설명하면 여기에 <b class="mint-text">응원 버튼</b>이 나타나요!</p></div><div class="wait-dots">🤸</div>`;
  }

  function playSecret(g) {
    if (g.phase === 'active') {
      if (!you.secret) return `<div class="p-card"><div style="font-size:52px">🤫</div><div class="p-big">미션이 곧 배정돼요…</div></div>`;
      const s = you.secret;
      if (you.secretChecked) {
        return `<div class="secret-card checked"><div class="sc-emoji">✅</div><div class="sc-type">확인 완료 · ${esc(s.type)} ${esc(s.emoji)}</div><div class="sc-text">${esc(s.text)}</div></div><p class="p-sub">화면을 다른 사람에게 보여 주지 마세요! 🤫</p>`;
      }
      if (secretFlippedFor !== s.text) {
        return `<div class="secret-card back" data-action="play:secret-flip"><div class="sc-emoji">🤫</div><div class="sc-type">나만 보기</div><div class="p-big">눌러서 확인</div><p class="p-sub" style="color:var(--muted)">다른 사람에게 화면을 보여 주지 마세요!</p></div>`;
      }
      return `<div class="secret-card"><div class="sc-emoji">${esc(s.emoji)}</div><div class="sc-type">${esc(s.type)} 미션</div><div class="sc-text">${esc(s.text)}</div></div>
        <button class="btn btn-mint btn-lg btn-block" data-action="play:secret-ack">✅ 확인했어요!</button>
        <p class="p-sub">확인 완료를 누르면 MC 화면에 체크돼요.</p>`;
    }
    if (g.phase === 'result' && g.summary) {
      const cards = g.summary.map(x => `<div class="secret-sum-card"><b>${esc(x.name)} · ${esc(x.type)} ${esc(x.emoji)}${x.pid === pid ? ' (나)' : ''}</b>${esc(x.text)}</div>`).join('');
      return `<p class="p-title">🤫 전체 공개!</p><div class="secret-summary">${cards}</div>`;
    }
    return `<div class="p-card"><div style="font-size:52px">🤫</div><div class="p-big">금기어·비밀 미션 준비 중!</div><p class="p-sub" style="margin-top:6px">곧 <b class="gold-text">나만의 비밀 카드</b>가 여기에 도착해요. 다른 사람에게는 보이지 않아요!</p></div><div class="wait-dots">🤫</div>`;
  }

  function playTelepathy(g) {
    if (g.phase === 'pick') {
      const chosen = myPick;
      const nums = [];
      for (let i = 1; i <= 10; i++) {
        nums.push(`<button class="num-btn ${chosen === i ? 'chosen' : ''}" data-action="play:tele-pick" data-payload='{"num":${i}}' ${chosen ? 'disabled' : ''}>${i}</button>`);
      }
      return `<p class="p-title">🧠 라운드 ${g.round} · 숫자를 고르세요!</p><p class="p-sub">1~10 중 모두가 같은 숫자를 고르면 성공! (한 번만 선택)</p>
        <div class="num-grid">${nums.join('')}</div>
        <p class="p-sub">${chosen ? `✅ <b>${chosen}</b> 선택 완료! 모두 고를 때까지 기다리는 중… (${g.pickedCount}/${g.total})` : `지금 ${g.pickedCount}/${g.total}명 선택 완료`}</p>`;
    }
    if (g.phase === 'result' && g.counts) {
      const my = (g.picks || []).find(p => p.pid === pid);
      const award = (g.awards || []).find(a => a.pid === pid);
      const pts = award ? award.pts : 0;
      return `<p class="p-title">🧠 텔레파시 결과</p>
        <div class="p-giant ${g.allSame ? 'gold-text' : 'mint-text'}">${g.allSame ? '🎉 성공! 모두 ' + g.top[0] : '최다 선택: ' + g.top.join(', ')}</div>
        <div class="p-card ${pts ? 'gold' : ''}">
          <div class="p-sub">내가 고른 숫자</div>
          <div class="p-huge gold-text">${my ? my.num : '-'}</div>
          <div class="p-big ${pts ? 'gold-text' : 'coral-text'}">${pts ? '✅ +' + pts + '점!' : '😅 아쉬워요…'}</div>
        </div>
        <div class="pill-list">${(g.picks || []).slice().sort((a, b) => a.num - b.num).map(p => `<span class="pill ${p.pid === pid ? 'win' : ''}">${esc(p.name)}: ${p.num}</span>`).join('')}</div>`;
    }
    return `<div class="p-card"><div style="font-size:52px">🧠</div><div class="p-big">텔레파시 숫자 일치 준비 중!</div><p class="p-sub" style="margin-top:6px">모두 1~10 중 숫자를 동시에 선택 → 공개! 최다 득표 숫자 <b class="gold-text">+5점</b>, 전원 일치 <b class="gold-text">+10점</b></p></div><div class="wait-dots">🧠</div>`;
  }

  function playTeambuild(g) {
    let html = '';
    if (you.teamName) {
      const members = state.participants.filter(p => p.teamId === you.teamId).map(p => p.name + (p.id === pid ? ' (나)' : ''));
      html += `<div class="my-team-card" style="background:${you.teamColor || '#F5C451'}"><div class="mt-label">나의 팀</div><div class="mt-name">${esc(you.teamName)}</div><div class="mt-members">${members.map(esc).join(' · ')}</div></div>`;
    } else {
      html += `<div class="p-card"><div style="font-size:52px">🎲</div><div class="p-big">랜덤 팀 빌딩 준비 중!</div><p class="p-sub" style="margin-top:6px">MC가 팀을 나눠 주면 여기에 <b class="gold-text">내 팀</b>이 크게 표시돼요!</p></div>`;
    }
    if (g.dice) {
      const d = g.dice;
      const kindLabel = d.kind === 'penalty' ? '🪑 벌칙 주사위' : d.kind === 'mission' ? '🎯 미션 주사위' : '🥂 건배사 주사위';
      const fresh = (PartyFX.clock.now() - d.at) < 1500;
      html += `<div class="dice-card"><div class="dc-kind">${kindLabel}</div><div class="dc-face ${fresh ? 'rolling' : ''}" id="pl-dice-face">🎲</div><div class="dc-item ${fresh ? 'hidden' : ''}" id="pl-dice-result">${esc(d.item)}</div></div>`;
    }
    return html;
  }

  /* =================================================================
   *  🏅 올림픽 연타 5종 — 참가자 화면
   * ================================================================= */
  const OLY_PLAY = {
    olympic_100m: { icon: '🏃', title: '올림픽 100m 달리기', countdown: '3·2·1 후 출발! 왼발·오른발을 번갈아 연타!', idle: 'MC가 시작하면 [왼발]·[오른발] 버튼이 나타나요. 번갈아 터치하면 전속력, 같은 발 연속은 0.5배!' },
    olympic_swim: { icon: '🏊', title: '자유형 50m 수영', countdown: '3·2·1 후 입수! 왼팔·오른팔을 번갈아 연타!', idle: 'MC가 시작하면 [왼팔]·[오른팔] 버튼이 나타나요. 번갈아 스트로크하면 전속력, 같은 팔 연속은 0.5배!' },
    olympic_weight: { icon: '🏋️', title: '역도 들어올리기', countdown: '3·2·1 후 바벨을 들어올리세요!', idle: 'MC가 시작하면 바벨 버튼이 나타나요. 연타로 60·100·140·180kg을 돌파하세요!' },
    olympic_cycle: { icon: '🚴', title: '사이클 스프린트', countdown: '3·2·1 후 출발! 페달을 계속 밟으세요!', idle: 'MC가 시작하면 [페달] 버튼이 나타나요. 계속 연타해야 속도가 붙어요!' },
    olympic_rowing: { icon: '🚣', title: '조정 보트 레이스', countdown: '3·2·1 후 출발! 노를 힘차게 저으세요!', idle: 'MC가 시작하면 [노 젓기] 버튼이 나타나요. 팀전이면 팀원 모두 함께!' }
  };
  const isOlyType = t => typeof t === 'string' && t.indexOf('olympic_') === 0;

  function resetOlyLocal() {
    olyLocal = { taps: 0, dist: 0, kg: 0, kmh: 0, topKmh: 0, lastSide: null, combo: 0, alt: true, milestone: 0, finished: false, lastAt: 0 };
    olyQueue = [];
    if (olyFlushTimer) { clearTimeout(olyFlushTimer); olyFlushTimer = null; }
  }

  /* 사이클 로컬 물리: 서버와 같은 공식(최대 72km/h, 정지 시 초당 40km/h 감속) */
  function olyCycleStep(L, now) {
    if (!L.lastAt) { L.lastAt = now; return; }
    const dt = now - L.lastAt;
    if (dt <= 0) return;
    const s = dt / 1000;
    const v0 = L.kmh;
    const v1 = Math.max(0, v0 - 40 * s);
    L.dist += ((v0 + v1) / 2 / 3.6) * s;
    L.kmh = v1;
    L.lastAt = now;
  }

  function playOlympic(g) {
    const M = OLY_PLAY[g.type];
    if (!M) return '';
    const title = `<p class="p-title">${M.icon} ${M.title}</p>`;
    if (g.phase === 'countdown') {
      return `${title}<p class="p-sub">${M.countdown}</p><div class="p-huge gold-text" id="pl-cd">3</div><p class="p-sub">${Math.round((g.durationMs || 10000) / 1000)}초 레이스 · 손가락 준비!</p>`;
    }
    if (g.phase === 'running') {
      return `<p class="p-title">${M.icon} ${M.title}</p>` + playOlympicRunning(g);
    }
    if (g.phase === 'result' && g.results) {
      return playOlympicResult(g);
    }
    return `<div class="p-card gold"><div style="font-size:52px">${M.icon}</div><div class="p-big">${M.title} 준비 중!</div><p class="p-sub" style="margin-top:6px">${M.idle}</p></div><div class="wait-dots">${M.icon}</div>`;
  }

  function playOlympicRunning(g) {
    const t = g.type;
    if (t === 'olympic_100m' || t === 'olympic_swim') {
      const swim = t === 'olympic_swim';
      const finish = g.finish || (swim ? 50 : 100);
      const padEmoji = swim ? '🏊' : '🦶';
      const leftLabel = swim ? '왼팔' : '왼발';
      const rightLabel = swim ? '오른팔' : '오른발';
      return `<div class="oly-hud">
          <div class="oh-main"><span id="oly-dist">0.0</span><span>m</span></div>
          <div class="oh-sub">🏁 결승선 <b>${finish}m</b> · 남은 시간 <b id="pl-remain">--</b>초 · 교대 <b id="oly-combo-cnt">0</b>연속</div>
        </div>
        <div class="timerbar" style="max-width:100%"><i id="pl-progress" style="width:100%"></i></div>
        <div class="oly-pads">
          <button class="oly-pad left" data-oly="L"><span class="op-emoji">${padEmoji}</span><span>${leftLabel}</span><small>PC: ← / A</small></button>
          <button class="oly-pad right" data-oly="R"><span class="op-emoji">${padEmoji}</span><span>${rightLabel}</span><small>PC: → / D</small></button>
        </div>
        <p class="p-sub" id="oly-combo">번갈아 터치하면 전속력! 같은 ${swim ? '팔' : '발'} 연속은 0.5배</p>`;
    }
    if (t === 'olympic_weight') {
      return `<div class="oly-hud">
          <div class="oh-main"><span id="oly-kg">0</span><span>kg</span></div>
          <div class="oh-sub">터치 <b id="oly-taps">0</b>회 · 남은 시간 <b id="pl-remain">--</b>초</div>
        </div>
        <div class="oly-gauge"><i id="oly-gauge-fill" style="width:0%"></i></div>
        <div class="oly-milestones" id="oly-milestones"><span data-ms="60">🥉 60</span><span data-ms="100">🥈 100</span><span data-ms="140">🥇 140</span><span data-ms="180">🔥 180</span></div>
        <button class="tap-pad oly-power" data-oly="T"><span class="tp-emoji" id="oly-barbell">🏋️</span><span class="tp-count" id="oly-power-kg">0kg</span><span class="tp-label">바벨을 들어올려라!!</span><span class="tp-time">PC: Space</span></button>`;
    }
    if (t === 'olympic_cycle') {
      return `<div class="oly-hud">
          <div class="oh-main"><span id="oly-dist">0.0</span><span>m</span></div>
          <div class="oh-sub"><b id="oly-kmh">0</b> km/h · 남은 시간 <b id="pl-remain">--</b>초</div>
        </div>
        <div class="timerbar" style="max-width:100%"><i id="pl-progress" style="width:100%"></i></div>
        <button class="tap-pad oly-power" id="oly-cycle-pad" data-oly="T"><span class="tp-emoji">🚴</span><span class="tp-count"><b id="oly-kmh-big">0</b><span style="font-size:0.3em">km/h</span></span><span class="tp-label">페달을 계속 밟아라!</span><span class="tp-time">PC: Space / ← →</span></button>`;
    }
    /* rowing */
    if (g.mode === 'team') {
      const team = state.teams.find(x => x.id === you.teamId);
      return `<div class="p-card" style="${team ? 'border-color:' + team.color : ''}"><div class="p-sub">우리 팀</div><div class="p-big" style="color:${team ? team.color : 'var(--coral)'}">${team ? esc(team.name) : '팀 없음'}</div><div class="p-sub" id="oly-team-rank">순위 집계 중…</div></div>
        <div class="oly-hud">
          <div class="oh-main"><span id="oly-taps-big">0</span><span>회</span></div>
          <div class="oh-sub">내 노 젓기 기여 · 남은 시간 <b id="pl-remain">--</b>초</div>
        </div>
        <button class="tap-pad oly-power" data-oly="T"><span class="tp-emoji">🚣</span><span class="tp-label">노 젓기!!</span><span class="tp-time">PC: Space</span></button>`;
    }
    return `<div class="oly-hud">
        <div class="oh-main"><span id="oly-dist">0.0</span><span>m</span></div>
        <div class="oh-sub">내 노 젓기 <b id="oly-taps">0</b>회 · 남은 시간 <b id="pl-remain">--</b>초</div>
      </div>
      <div class="timerbar" style="max-width:100%"><i id="pl-progress" style="width:100%"></i></div>
      <button class="tap-pad oly-power" data-oly="T"><span class="tp-emoji">🚣</span><span class="tp-label">노 젓기!!</span><span class="tp-time">PC: Space</span></button>`;
  }

  function playOlympicResult(g) {
    const t = g.type;
    const M = OLY_PLAY[t];
    const res = g.results;
    if (res.mode === 'team') {
      const myTeamId = you.teamId;
      const row = (res.ranking || []).find(r => r.teamId === myTeamId);
      const aw = (res.awards || []).find(a => a.teamId === myTeamId);
      let mineHtml;
      if (row) {
        const medal = aw ? (aw.pts === 20 ? '🥇 금메달! +20점' : aw.pts === 15 ? '🥈 은메달! +15점' : '🥉 동메달! +10점') : '아쉬워요… 다음에 또!';
        mineHtml = `<div class="p-card ${aw ? 'gold' : ''}"><div class="p-sub">우리 팀 ${esc(row.name)} · ${row.rank}위</div><div class="p-huge ${aw ? 'gold-text' : 'mint-text'}">${row.dist.toFixed(1)}<span style="font-size:0.35em">m</span></div><div class="p-big ${aw ? 'gold-text' : ''}">${medal}</div><div class="p-sub">팀 총 ${row.total}회 · 평균 ${row.avg}회 · ${row.members}명 · 내 기여 ${olyLocal ? olyLocal.taps : 0}회</div></div>`;
      } else {
        mineHtml = `<div class="p-card"><div class="p-big">이번엔 보트에 타지 않았어요</div><div class="p-sub">팀을 나누면 다음 판부터 함께 타요!</div></div>`;
      }
      const top = (res.top10 || []).slice(0, 5);
      const rows = top.map(r => `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}" style="${r.teamId === myTeamId ? 'outline:2px solid var(--gold)' : ''}"><span class="rk">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위'}</span><span class="nm">${esc(r.name)}${r.teamId === myTeamId ? ' (우리 팀)' : ''}</span><span class="val">${r.dist.toFixed(1)}m</span></div>`).join('');
      const pt = res.playerTop && res.playerTop.length
        ? `<div class="pill-list" style="margin-top:8px"><span class="badge mint">개인 기여 TOP</span>${res.playerTop.slice(0, 5).map(x => `<span class="pill">${esc(x.name)} · ${x.taps}회</span>`).join('')}</div>`
        : '';
      return `<p class="p-title">🚣 조정 보트 결과 · 팀전</p>${mineHtml}<div class="ranking">${rows}</div>${pt}`;
    }
    const mine = (res.ranking || []).find(r => r.pid === pid);
    const aw = (res.awards || []).find(a => a.pid === pid);
    let mineHtml;
    if (mine && mine.value > 0) {
      const medal = aw ? (aw.pts === 20 ? '🥇 금메달! +20점' : aw.pts === 15 ? '🥈 은메달! +15점' : '🥉 동메달! +10점') : `${mine.rank}위`;
      const valHTML = t === 'olympic_weight'
        ? `${Math.round(mine.kg)}<span style="font-size:0.35em">kg</span>`
        : `${mine.dist.toFixed(1)}<span style="font-size:0.35em">m</span>`;
      mineHtml = `<div class="p-card ${aw ? 'gold' : ''}"><div class="p-sub">내 기록${t === 'olympic_cycle' ? ' · 최고 ' + mine.kmh + 'km/h' : ''}</div><div class="p-huge ${aw ? 'gold-text' : 'mint-text'}">${valHTML}</div><div class="p-big ${aw ? 'gold-text' : ''}">${medal}</div><div class="p-sub">${mine.taps}회 터치${mine.finished ? ' · 🏁 결승선 통과!' : ''}</div></div>`;
    } else {
      mineHtml = `<div class="p-card"><div class="p-big">이번엔 기록이 없어요</div><div class="p-sub">다음 레이스에서 다시 도전!</div></div>`;
    }
    const top = (res.top10 || []).slice(0, 5);
    const rows = top.map(r => `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}" style="${r.pid === pid ? 'outline:2px solid var(--gold)' : ''}"><span class="rk">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위'}</span><span class="nm">${esc(r.name)}${r.pid === pid ? ' (나)' : ''}</span><span class="val">${t === 'olympic_weight' ? Math.round(r.kg) + 'kg' : r.dist.toFixed(1) + 'm'}</span></div>`).join('');
    return `<p class="p-title">${M.icon} ${M.title} 결과</p>${mineHtml}<div class="ranking">${rows}</div>`;
  }

  function onOlyTap(side) {
    if (!state || !state.game || !isOlyType(state.game.type)) return;
    const g = state.game;
    if (g.phase !== 'running') return;
    const now = PartyFX.clock.now();
    if (now < g.startsAt - 40 || now > g.endsAt + 120) return;
    if (!olyLocal) resetOlyLocal();
    const L = olyLocal;
    const t = g.type;
    if (t === 'olympic_100m' || t === 'olympic_swim') {
      if (side !== 'L' && side !== 'R') return;
      let mult = 1;
      if (L.lastSide && L.lastSide === side) { mult = 0.5; L.alt = false; L.combo = 1; }
      else { L.alt = true; L.combo = (L.lastSide ? L.combo : 0) + 1; }
      L.lastSide = side;
      L.taps += 1;
      const swim = t === 'olympic_swim';
      const finish = g.finish || (swim ? 50 : 100);
      L.dist = Math.min(finish, L.dist + (swim ? 1 : 2) * mult);
      if (L.dist >= finish) L.finished = true;
      olyQueue.push(side);
      vibrate(10);
    } else if (t === 'olympic_weight') {
      L.taps += 1;
      L.kg = L.taps * 4;
      const ms = [60, 100, 140, 180];
      let hit = 0;
      for (let i = L.milestone; i < ms.length; i++) if (L.kg >= ms[i]) hit = i + 1;
      if (hit > L.milestone) {
        L.milestone = hit;
        vibrate([60, 40, 120]);
        try { PartyFX.audio.tick(); } catch (e) { /* ignore */ }
      } else vibrate(8);
      olyQueue.push('T');
    } else if (t === 'olympic_cycle') {
      olyCycleStep(L, now);
      L.taps += 1;
      L.kmh = Math.min(72, L.kmh + 16);
      if (L.kmh > L.topKmh) L.topKmh = L.kmh;
      L.lastAt = now;
      olyQueue.push('T');
      vibrate(8);
    } else if (t === 'olympic_rowing') {
      L.taps += 1;
      L.dist = L.taps * 2;
      olyQueue.push('T');
      vibrate(10);
    }
    updateOlyHud();
    scheduleOlyFlush();
  }

  function flushOlyQueue() {
    if (!olyQueue.length) return;
    const seq = olyQueue.slice(0, 30);
    olyQueue = olyQueue.slice(30);
    socket.emit('olympic:tap', { seq }, () => {});
    if (olyQueue.length && !olyFlushTimer) scheduleOlyFlush();
  }
  function scheduleOlyFlush() {
    if (olyFlushTimer) return;
    olyFlushTimer = setTimeout(() => { olyFlushTimer = null; flushOlyQueue(); }, 85);
  }

  function updateOlyHud() {
    const g = state && state.game;
    if (!g || !isOlyType(g.type) || !olyLocal) return;
    const L = olyLocal;
    const setText = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
    if (g.type === 'olympic_100m' || g.type === 'olympic_swim') {
      setText('oly-dist', L.dist.toFixed(1));
      setText('oly-combo-cnt', String(L.combo));
      const combo = $('oly-combo');
      if (combo) {
        const word = g.type === 'olympic_swim' ? '팔' : '발';
        combo.textContent = L.alt === false
          ? `⚠️ 같은 ${word} 연속! 반대쪽으로 번갈아 터치!`
          : (L.combo >= 2 ? `🔥 ${L.combo}연속 교대! 전속력!` : `번갈아 터치하면 전속력! 같은 ${word} 연속은 0.5배`);
      }
    } else if (g.type === 'olympic_weight') {
      setText('oly-kg', String(Math.round(L.kg)));
      setText('oly-taps', String(L.taps));
      setText('oly-power-kg', Math.round(L.kg) + 'kg');
      const fill = $('oly-gauge-fill'); if (fill) fill.style.width = Math.min(100, Math.round(L.kg / 180 * 100)) + '%';
      document.querySelectorAll('#oly-milestones span').forEach(el => el.classList.toggle('on', L.kg >= Number(el.dataset.ms)));
      const bar = $('oly-barbell'); if (bar) bar.style.transform = `scale(${1 + Math.min(0.16, L.kg / 1400)})`;
    } else if (g.type === 'olympic_cycle') {
      setText('oly-dist', L.dist.toFixed(1));
      setText('oly-kmh', String(Math.round(L.kmh)));
      setText('oly-kmh-big', String(Math.round(L.kmh)));
      const pad = $('oly-cycle-pad'); if (pad) pad.classList.toggle('boost', L.kmh >= 48);
    } else if (g.type === 'olympic_rowing') {
      setText('oly-taps', String(L.taps));
      setText('oly-taps-big', String(L.taps));
      setText('oly-dist', L.dist.toFixed(1));
      const tr = $('oly-team-rank');
      if (tr && g.mode === 'team' && Array.isArray(g.live)) {
        const team = state.teams.find(x => x.id === you.teamId);
        const idx = team ? g.live.findIndex(r => r.teamId === team.id) : -1;
        tr.innerHTML = idx >= 0
          ? `${esc(team.name)} <b>${idx + 1}위</b> · 보트 ${g.live[idx].dist.toFixed(1)}m (팀 총 ${g.live[idx].total}회 · 평균 ${g.live[idx].avg}회)`
          : '순위 집계 중…';
      }
    }
  }

  /* =================================================================
   *  참가자 액션
   * ================================================================= */
  function ack(event, payload, cb) {
    socket.emit(event, payload, res => {
      res = res || { ok: false };
      if (!res.ok && res.error && !res.already) PartyFX.toast('⚠️ ' + res.error, 'bad');
      cb(res);
    });
  }

  function handlePlayAction(action, payload, el) {
    if (!inPlay || !state) return;
    PartyFX.audio.unlock();
    switch (action) {
      case 'play:card':
        ack('card:flip', { cardId: payload.cardId }, res => {
          if (res.ok) { vibrate(50); PartyFX.audio.tick(); }
        });
        return;
      case 'play:ox':
        ack('ox:answer', { ans: payload.ans }, res => {
          if (res.ok) { vibrate(40); PartyFX.audio.tick(); render(true); }
        });
        return;
      case 'play:bomb-pass':
        ack('bomb:pass', {}, res => {
          if (res.ok) vibrate(50);
        });
        return;
      case 'play:balance':
        ack('balance:vote', { choice: payload.choice }, res => {
          if (res.ok) { myVote = res.choice || (res.already ? payload.choice : myVote); vibrate(40); PartyFX.audio.tick(); render(true); }
        });
        return;
      case 'play:tele-pick':
        ack('telepathy:pick', { num: payload.num }, res => {
          if (res.ok) { myPick = res.num || payload.num; vibrate(40); PartyFX.audio.tick(); render(true); }
        });
        return;
      case 'play:secret-flip':
        if (you && you.secret) {
          secretFlippedFor = you.secret.text;
          vibrate(60);
          PartyFX.audio.tick();
          render(true);
        }
        return;
      case 'play:secret-ack':
        ack('secret:ack', {}, res => {
          if (res.ok) { vibrate(50); PartyFX.audio.win(); render(true); }
        });
        return;
      case 'ui:close-win':
        winClosedRound = state.game.round;
        render(true);
        return;
      default:
        return;
    }
  }

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const action = el.dataset.action;
    let payload = {};
    try { payload = el.dataset.payload ? JSON.parse(el.dataset.payload) : {}; } catch (_) { payload = {}; }
    handlePlayAction(action, payload, el);
  });

  /* ---------- 정답 입력 (초성·이모지) ---------- */
  document.addEventListener('submit', e => {
    const f = e.target.closest('#text-answer-form');
    if (!f) return;
    e.preventDefault();
    const inp = $('text-answer-input');
    if (!inp) return;
    const text = inp.value.trim();
    if (!text || inp.disabled) return;
    ack('text:answer', { text }, res => {
      const fb = $('answer-feedback');
      if (!res.ok) {
        if (res.slow) return;
        if (fb) fb.textContent = '⚠️ ' + (res.error || '다시 시도해 주세요');
        return;
      }
      if (res.correct) {
        if (fb) fb.textContent = `🎯 정답! +${res.pts || 10}점`;
        inp.value = '';
        inp.disabled = true;
        PartyFX.audio.win();
        vibrate(80);
        render(true);
      } else if (res.already) {
        render(true);
      } else {
        if (fb) fb.textContent = `❌ '${text}' — 아쉬워요! 다시 도전!`;
        PartyFX.audio.buzz();
        vibrate(50);
        try { inp.select(); } catch (err) { /* ignore */ }
      }
    });
  });

  /* ---------- 연타 패드 ---------- */
  function flushTaps() {
    if (pendingTaps <= 0) return;
    const c = pendingTaps;
    pendingTaps = 0;
    socket.emit('speedtap:tap', { count: c }, () => {});
  }
  function onTapPad(e) {
    if (e) { try { e.preventDefault(); } catch (err) { /* ignore */ } }
    if (!state || !state.game || state.game.type !== 'speedtap' || state.game.phase !== 'tapping') return;
    const g = state.game;
    const now = PartyFX.clock.now();
    if (now < g.startsAt - 40 || now > g.endsAt + 120) return;
    localCount += 1;
    pendingTaps += 1;
    const el = $('tp-count');
    if (el) el.textContent = Math.max(localCount, (g.counts && g.counts[pid]) || 0);
    if (pendingTaps >= 12) { flushTaps(); return; }
    if (!flushTimer) {
      flushTimer = setTimeout(() => { flushTimer = null; flushTaps(); }, 85);
    }
  }
  document.addEventListener('keydown', e => {
    const g = state && state.game;
    if (!g) return;
    if ((e.key === ' ' || e.code === 'Space') && g.type === 'speedtap' && g.phase === 'tapping') {
      e.preventDefault();
      onTapPad(null);
      return;
    }
    if (!isOlyType(g.type) || g.phase !== 'running' || e.repeat) return;
    const k = e.key;
    if (g.type === 'olympic_100m' || g.type === 'olympic_swim') {
      if (k === 'ArrowLeft' || k === 'a' || k === 'A') { e.preventDefault(); onOlyTap('L'); }
      else if (k === 'ArrowRight' || k === 'd' || k === 'D') { e.preventDefault(); onOlyTap('R'); }
    } else if (k === ' ' || e.code === 'Space' || k === 'ArrowLeft' || k === 'ArrowRight' || k === 'a' || k === 'A' || k === 'd' || k === 'D') {
      e.preventDefault();
      onOlyTap('T');
    }
  });

  /* ---------- 신호등 ---------- */
  function onTrafficTap() {
    if (!state || !state.game || state.game.type !== 'traffic') return;
    const g = state.game;
    if (g.phase === 'waiting') {
      if (trafficLocal.foul) return;
      socket.emit('traffic:tap', {}, res => {
        if (res && res.foul) {
          trafficLocal.foul = true;
          vibrate([200, 80, 200]);
          try { PartyFX.audio.buzz(); } catch (err) { /* ignore */ }
          render(true);
        }
      });
    } else if (g.phase === 'go') {
      if (trafficLocal.tapped || trafficLocal.foul) return;
      const ms = Math.max(0, Math.round(PartyFX.clock.now() - g.greenAt));
      socket.emit('traffic:tap', { ms }, res => {
        if (res && res.foul) { trafficLocal.foul = true; vibrate(120); render(true); return; }
        if (res && res.ok) {
          trafficLocal.tapped = true;
          trafficLocal.ms = res.ms;
          vibrate(55);
          try { PartyFX.audio.tick(); } catch (err) { /* ignore */ }
          render(true);
        }
      });
    }
  }

  /* ---------- 블라인드 스톱워치 ---------- */
  function onTimerStop() {
    if (!state || !state.game || state.game.type !== 'timer' || state.game.phase !== 'running' || timerLocal.stopped) return;
    const g = state.game;
    const now = PartyFX.clock.now();
    if (now < g.goAt - 30) return;
    const ms = Math.max(0, Math.round(now - g.goAt));
    socket.emit('timer:stop', { ms }, res => {
      if (res && res.ok) {
        timerLocal = { stopped: true, ms: res.ms, diffSec: res.diffSec };
        vibrate(80);
        try { PartyFX.audio.go(); } catch (err) { /* ignore */ }
        render(true);
      } else if (res && res.error) {
        PartyFX.toast('⚠️ ' + res.error, 'bad');
      }
    });
  }

  /* ---------- 응원 버튼 ---------- */
  function sendCheer(kind, el) {
    if (!state || !state.game || state.game.type !== 'charades') return;
    socket.emit('charades:cheer', { kind }, res => {
      if (res && res.ok) {
        const c = $('cheer-count-' + kind);
        if (c) c.textContent = Number(c.textContent || 0) + 1;
        vibrate(25);
        if (el) { el.style.transform = 'scale(0.92)'; setTimeout(() => { el.style.transform = ''; }, 90); }
      }
    });
  }

  document.addEventListener('pointerdown', e => {
    const pad = e.target.closest('#tap-pad');
    if (pad) { onTapPad(e); return; }
    const oly = e.target.closest('[data-oly]');
    if (oly) { try { e.preventDefault(); } catch (err) { /* ignore */ } onOlyTap(oly.dataset.oly); return; }
    const ta = e.target.closest('#traffic-area');
    if (ta) { onTrafficTap(); return; }
    const ts = e.target.closest('#timer-stop-btn');
    if (ts) { onTimerStop(); return; }
    const ch = e.target.closest('[data-cheer]');
    if (ch) { sendCheer(ch.dataset.cheer, ch); return; }
  }, { passive: false });

  /* =================================================================
   *  rAF: 시간 기반 동적 업데이트
   * ================================================================= */
  function updatePlayDynamic(now) {
    if (!state || !inPlay) return;
    const g = state.game;
    if (!g) return;

    if (g.type === 'lucky' && g.phase === 'drawing') {
      if (now - luckyRollAt > 70) {
        luckyRollAt = now;
        const el = $('pl-lucky-roll');
        const pool = state.participants.map(p => p.name);
        if (el && pool.length) el.textContent = pool[Math.floor(Math.random() * pool.length)];
      }
    }

    if (g.type === 'speedtap') {
      if (g.phase === 'countdown') {
        const el = $('pl-cd');
        const n = Math.max(1, Math.ceil((g.startsAt - now) / 1000));
        if (el) el.textContent = n;
        if (lastSpeedBeep !== n) { lastSpeedBeep = n; try { PartyFX.audio.tick(); } catch (err) { /* ignore */ } }
      }
      if (g.phase === 'tapping') {
        const rem = Math.max(0, g.endsAt - now);
        const el = $('tp-count');
        if (el) el.textContent = Math.max(localCount, (g.counts && g.counts[pid]) || 0);
        const te = $('tp-time');
        if (te) te.textContent = '남은 시간 ' + (rem / 1000).toFixed(1) + '초';
        if (speedGoSignal !== g.round) {
          speedGoSignal = g.round;
          try { PartyFX.audio.go(); } catch (err) { /* ignore */ }
          vibrate(120);
        }
        if (rem <= 0 && speedEndSignal !== g.round) { speedEndSignal = g.round; flushTaps(); vibrate(200); }
        if (pendingTaps > 0 && !flushTimer) {
          flushTimer = setTimeout(() => { flushTimer = null; flushTaps(); }, 85);
        }
      }
    }

    if (g.type === 'timer' && g.phase === 'countdown') {
      const el = $('pl-cd');
      if (el) el.textContent = Math.max(1, Math.ceil((g.goAt - now) / 1000));
    }
    if (isOlyType(g.type)) {
      if (g.phase === 'countdown') {
        const el = $('pl-cd');
        const n = Math.max(1, Math.ceil((g.startsAt - now) / 1000));
        if (el) el.textContent = n;
        if (lastOlyBeep !== n) { lastOlyBeep = n; try { PartyFX.audio.tick(); } catch (err) { /* ignore */ } }
      }
      if (g.phase === 'running') {
        const rem = Math.max(0, g.endsAt - now);
        const el = $('pl-remain'); if (el) el.textContent = (rem / 1000).toFixed(1);
        const pb = $('pl-progress'); if (pb) pb.style.width = Math.round(rem / (g.durationMs || 10000) * 100) + '%';
        if (g.type === 'olympic_cycle' && olyLocal) olyCycleStep(olyLocal, now);
        if (olyGoSignal !== g.round) {
          olyGoSignal = g.round;
          try { PartyFX.audio.go(); } catch (err) { /* ignore */ }
          vibrate(120);
        }
        if (rem <= 0 && olyEndSignal !== g.round) { olyEndSignal = g.round; flushOlyQueue(); vibrate(200); }
        if (olyQueue.length && !olyFlushTimer) scheduleOlyFlush();
        updateOlyHud();
      }
    }
    if (g.type === 'timer' && g.phase === 'running' && timerGoSignal !== g.round) {
      timerGoSignal = g.round;
      try { PartyFX.audio.go(); } catch (err) { /* ignore */ }
      vibrate(100);
    }

    if (g.type === 'ox' && g.phase === 'question') {
      const rem = Math.max(0, g.endAt - now);
      const el = $('pl-remain'); if (el) el.textContent = (rem / 1000).toFixed(1) + '초';
      const pb = $('pl-progress'); if (pb) pb.style.width = Math.round(rem / (g.timeSec * 1000) * 100) + '%';
    }

    if (g.type === 'charades' && g.phase === 'running') {
      const rem = Math.max(0, g.endsAt - now);
      const el = $('pl-remain'); if (el) el.textContent = Math.ceil(rem / 1000);
      ['clap', 'fire', 'laugh', 'heart'].forEach(k => {
        const c = $('cheer-count-' + k);
        if (c) c.textContent = g.cheer[k] || 0;
      });
    }

    if (g.type === 'teambuild' && g.dice) {
      const face = $('pl-dice-face'), res = $('pl-dice-result');
      if (face && res && now - g.dice.at >= 1500) {
        face.classList.remove('rolling');
        res.classList.remove('hidden');
      }
    }

    if (g.type === 'bomb') {
      if (g.phase === 'active' && g.holderId === pid) {
        if (now - lastBombVib > 550) { lastBombVib = now; vibrate([260, 120, 260]); }
      }
      if (g.phase === 'boom' && bombBoomSignal !== g.round) {
        bombBoomSignal = g.round;
        if (g.boomHolderId === pid) {
          vibrate([500, 150, 500, 150, 900]);
          try { PartyFX.audio.boom(); } catch (err) { /* ignore */ }
        }
      }
    }
  }

  function frame() {
    try { updatePlayDynamic(PartyFX.clock.now()); } catch (e) { /* ignore */ }
    requestAnimationFrame(frame);
  }

  /* =================================================================
   *  부팅
   * ================================================================= */
  initJoinUI();
  requestAnimationFrame(frame);
})();
