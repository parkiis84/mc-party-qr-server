/* =====================================================================
 *  MC 파티 스테이지 — 진행자(MC) / 빔프로젝터 화면 컨트롤러
 *  Socket.IO 실시간 동기화 · 20종 게임 스테이지 렌더링 (15종 + 🏅 올림픽 연타 5종)
 * ===================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = PartyFX.esc;
  const DATA = window.GAME_DATA;
  const GAMES = DATA.GAME_LIST.slice().sort((a, b) => a.no - b.no);
  const GAME_MAP = {};
  GAMES.forEach(g => { GAME_MAP[g.key] = g; });
  const LS_KEY = 'mcparty_host_v1';
  const PRESET_LABELS = DATA.PRESETS;

  /* 게임 설명서 · 개인전/팀전 구분 */
  const GUIDE = DATA.GAME_GUIDE || {};
  const MODE_LABELS = DATA.MODE_LABELS || { solo: '개인전', team: '팀전', both: '개인·팀' };
  const GUIDE_FILTERS = [
    { key: 'all', label: '전체' },
    { key: 'solo', label: '개인전' },
    { key: 'team', label: '팀전' },
    { key: 'both', label: '개인·팀' }
  ];
  let guideFilter = 'all';
  let guideSig = '';
  const gameMode = key => (GUIDE[key] && GUIDE[key].mode) || 'solo';
  const modeLabel = key => MODE_LABELS[gameMode(key)] || '개인전';

  /* 문항 편집 · 수량 설정 */
  const LS_CONTENT_KEY = 'mcparty_content_v1';
  const CE_TABS = [
    { key: 'ox', label: '⭕ OX', unit: '문제' },
    { key: 'choseong', label: '🔤 초성', unit: '문제' },
    { key: 'emoji', label: '😀 이모지', unit: '문제' },
    { key: 'balance', label: '⚖️ 밸런스', unit: '문제' },
    { key: 'charades', label: '🤸 몸으로', unit: '제시어' },
    { key: 'secret', label: '🤫 비밀 미션', unit: '카드' },
    { key: 'roulette', label: '🎡 룰렛', unit: '칸' },
    { key: 'dice', label: '🎲 주사위', unit: '항목' },
    { key: 'cards', label: '🃏 카드', unit: '장' }
  ];
  const CE_DICE_KINDS = [
    { key: 'penalty', label: '🪑 벌칙' },
    { key: 'mission', label: '🎯 미션' },
    { key: 'cheers', label: '🥂 건배사' }
  ];
  const CE_FIELDS = {
    ox: [
      { key: 'q', label: '문제', type: 'textarea', rows: 3, max: 120, required: true, ph: '예: 우리 회사 점심 시간은 12시이다.' },
      { key: 'a', label: '정답', type: 'select', options: [['O', '⭕ O'], ['X', '❌ X']], required: true },
      { key: 'note', label: '해설 (선택)', type: 'text', max: 120, ph: '정답 공개 때 보여 줄 한 줄 해설' },
      { key: 'timeSec', label: '제한 시간(초, 비우면 기본 15초)', type: 'number', min: 5, max: 60 }
    ],
    choseong: [
      { key: 'category', label: '카테고리', type: 'text', max: 12, ph: '예: 초성 단어 / 노래 제목' },
      { key: 'prompt', label: '초성·제시어 (화면에 크게 표시)', type: 'text', max: 24, required: true, ph: '예: ㅅㄱㅅ' },
      { key: 'answer', label: '정답', type: 'text', max: 30, required: true, ph: '예: 삼겹살' },
      { key: 'accept', label: '추가 정답 (쉼표로 구분, 선택)', type: 'text', max: 200, ph: '예: 삼겹살, 돼지고기' },
      { key: 'hints', label: '힌트 (한 줄에 하나씩, 최대 5개)', type: 'textarea', rows: 2, max: 300, ph: '첫 번째 힌트' }
    ],
    emoji: [
      { key: 'category', label: '카테고리', type: 'text', max: 12, ph: '예: 영화 / 음식' },
      { key: 'prompt', label: '이모지 (화면에 크게 표시)', type: 'text', max: 24, required: true, ph: '예: 🦁👑' },
      { key: 'answer', label: '정답', type: 'text', max: 30, required: true, ph: '예: 라이온킹' },
      { key: 'accept', label: '추가 정답 (쉼표로 구분, 선택)', type: 'text', max: 200, ph: '예: 라이온 킹' },
      { key: 'hints', label: '힌트 (한 줄에 하나씩, 최대 5개)', type: 'textarea', rows: 2, max: 300 }
    ],
    balance: [
      { key: 'a', label: '🅰️ 선택지 A', type: 'text', max: 40, required: true, ph: '예: 민트초코' },
      { key: 'b', label: '🅱️ 선택지 B', type: 'text', max: 40, required: true, ph: '예: 마라탕' }
    ],
    charades: [
      { key: 'word', label: '제시어', type: 'text', max: 20, required: true, ph: '예: 코끼리' },
      { key: 'cat', label: '카테고리', type: 'text', max: 12, ph: '예: 동물' }
    ],
    secret: [
      { key: 'type', label: '카드 종류', type: 'select', options: [['미션', '🎭 미션'], ['금기어', '🤐 금기어']], required: true },
      { key: 'emoji', label: '이모지', type: 'text', max: 4, ph: '예: 🎯' },
      { key: 'text', label: '미션 문구', type: 'textarea', rows: 2, max: 120, required: true, ph: '예: 옆 사람에게 진심 어린 칭찬 3가지 말하기' }
    ],
    roulette: [
      { key: 'label', label: '룰렛 항목 이름', type: 'text', max: 24, required: true, ph: '예: 🎁 골드 상품권' }
    ],
    dice: [
      { key: 'label', label: '주사위 항목 문구', type: 'text', max: 40, required: true, ph: '예: 🎤 노래 한 소절 부르기' }
    ]
  };
  let content = null;       // 서버 방의 문항 콘텐츠 사본 (host 전용)
  const ce = { game: 'ox', diceKind: 'penalty', editing: -1, form: {}, error: '' };

  const socket = io({ reconnection: true, reconnectionDelay: 800, reconnectionAttempts: 30 });

  let room = null;          // { code, pin, joinUrl, qrDataUrl }
  let state = null;
  let controlsSig = '';
  let stageSig = '';
  let gameBarBuilt = false;
  let luckyRollAt = 0;
  let lastCelebrateAt = 0;

  const serverNow = () => PartyFX.clock.now();
  const conn = () => (state ? state.participants.filter(p => p.connected) : []);
  const pName = id => {
    const p = state && state.participants.find(x => x.id === id);
    return p ? p.name : '?';
  };
  function signed(sec) { return (sec >= 0 ? '+' : '-') + Math.abs(sec).toFixed(2); }

  /* =================================================================
   *  연결 / 방 입장
   * ================================================================= */
  socket.on('connect', () => {
    PartyFX.clock.sync(socket);
    if (room && !socket._firstConnect) {
      socket.emit('host:resume', { code: room.code, pin: room.pin }, res => {
        if (res && res.ok) applyRoomInfo(res, 'resume');
      });
    }
    socket._firstConnect = false;
  });
  socket.on('disconnect', () => {
    if (room) PartyFX.toast('⚠️ 서버 연결이 끊겼어요. 다시 연결하는 중…', 'bad');
  });
  socket.on('room:update', s => {
    if (!room) return;
    state = s;
    renderAll();
  });
  socket.on('content:update', c => {
    if (!c) return;
    content = c;
    saveLocalContent();
    if (ce.editing === -1) renderContentModal();
  });
  socket.on('celebrate', ev => {
    if (!ev) return;
    const now = Date.now();
    if (now - lastCelebrateAt < 500) return;
    lastCelebrateAt = now;
    showCelebrate(ev.text || '🎉 축하합니다!');
  });

  function showCelebrate(text) {
    PartyFX.confetti($('fx-canvas'), { count: 240, duration: 3600 });
    try { PartyFX.audio.win(); } catch (e) { /* ignore */ }
    const old = $('celebrate-banner');
    if (old) old.remove();
    const b = document.createElement('div');
    b.id = 'celebrate-banner';
    b.className = 'celebrate-banner';
    b.textContent = text;
    document.body.appendChild(b);
    setTimeout(() => { if (b.parentNode) b.remove(); }, 3400);
  }

  function applyRoomInfo(info, mode) {
    room = { code: info.code, pin: info.pin || (room && room.pin), joinUrl: info.joinUrl, qrDataUrl: info.qrDataUrl };
    try { localStorage.setItem(LS_KEY, JSON.stringify({ code: room.code, pin: room.pin })); } catch (e) { /* ignore */ }
    state = info.state;
    if (info.content) content = info.content;
    if (mode) syncSavedContentToRoom(mode);
    $('setup-screen').classList.add('hidden');
    $('host-app').classList.remove('hidden');
    $('room-code').textContent = room.code;
    $('qr-img').src = room.qrDataUrl;
    $('join-url').textContent = room.joinUrl;
    gameBarBuilt = false;
    controlsSig = '';
    stageSig = '';
    renderAll();
  }

  function readSaved() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { return null; }
  }

  /* --- 시작 화면 버튼 --- */
  $('create-btn').addEventListener('click', () => {
    PartyFX.audio.unlock();
    const pin = $('setup-pin').value.trim();
    const preset = $('setup-preset').value;
    $('setup-err').textContent = '';
    $('create-btn').disabled = true;
    socket.emit('host:create', { pin: pin || undefined, preset }, res => {
      $('create-btn').disabled = false;
      if (res && res.ok) applyRoomInfo(res, 'create');
      else $('setup-err').textContent = (res && res.error) || '방을 만들지 못했어요.';
    });
  });
  $('resume-btn').addEventListener('click', () => {
    const code = $('resume-code').value.trim();
    const pin = $('resume-pin').value.trim();
    $('setup-err').textContent = '';
    if (!/^\d{4}$/.test(code)) { $('setup-err').textContent = '4자리 방 코드를 입력해 주세요.'; return; }
    socket.emit('host:resume', { code, pin }, res => {
      if (res && res.ok) applyRoomInfo(res, 'resume');
      else $('setup-err').textContent = (res && res.error) || '이어할 수 없어요.';
    });
  });
  $('setup-pin').addEventListener('keydown', e => { if (e.key === 'Enter') $('create-btn').click(); });

  /* =================================================================
   *  진행자 액션
   * ================================================================= */
  function act(action, payload) {
    return new Promise(resolve => {
      socket.emit('host:action', { action, payload: payload || {} }, res => {
        res = res || { ok: false, error: '응답이 없어요' };
        if (res.ok === false) {
          if (res.locked) {
            openPinModal();
            $('pin-err').textContent = '잠금을 먼저 풀어 주세요.';
          } else {
            PartyFX.toast('⚠️ ' + (res.error || '실행할 수 없어요'), 'bad');
            try { PartyFX.audio.buzz(); } catch (e) { /* ignore */ }
          }
        }
        resolve(res);
      });
    });
  }

  async function handleUiAction(action, payload, el) {
    PartyFX.audio.unlock();
    switch (action) {
      case 'ui:qr-modal': return openQrModal();
      case 'ui:pin-modal': return openPinModal();
      case 'ui:close-modal': { const m = $(payload && payload.id); if (m) m.classList.add('hidden'); return; }
      case 'ui:lock-toggle':
        if (state && state.locked) return openPinModal();
        return act('host:lock');
      case 'ui:unlock': {
        const pin = $('pin-input').value.trim();
        const r = await act('host:unlock', { pin });
        if (r && r.ok) {
          $('pin-modal').classList.add('hidden');
          $('pin-input').value = '';
          $('pin-err').textContent = '';
          PartyFX.toast('🔓 잠금을 풀었어요');
        } else if (r) {
          $('pin-err').textContent = r.error || 'PIN이 올바르지 않아요.';
        }
        return;
      }
      case 'ui:new-room':
        if (window.confirm('새 방을 만들까요? 지금 방의 참가자·점수는 사라집니다.')) {
          try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
          location.reload();
        }
        return;
      case 'ui:celebrate': return act('celebrate', { text: '🎉 축하합니다!' });
      case 'ui:reset-scores':
        if (window.confirm('모든 팀·참가자 점수를 0으로 초기화할까요?')) await act('teams:resetScores');
        return;
      /* --- 문항 편집 · 수량 설정 --- */
      case 'ui:content-edit': return ceOpen(payload && payload.game);
      case 'ui:content-close': { $('content-modal').classList.add('hidden'); return; }
      /* --- 게임 설명서 --- */
      case 'ui:guide-open': return openGuide();
      case 'ui:guide-filter': {
        const want = payload && payload.filter;
        if (GUIDE_FILTERS.some(f => f.key === want)) guideFilter = want;
        renderGuide(true);
        return;
      }
      case 'ui:guide-run': {
        const key = payload && payload.game;
        if (!GAME_MAP[key]) return;
        $('guide-modal').classList.add('hidden');
        return act('game:select', { type: key });
      }
      case 'ui:content-tab': {
        if (CE_TABS.some(t => t.key === payload.game)) ce.game = payload.game;
        ce.editing = -1; ce.error = ''; ce.form = {};
        renderContentModal();
        return;
      }
      case 'ui:content-dicekind': {
        if (CE_DICE_KINDS.some(d => d.key === payload.kind)) ce.diceKind = payload.kind;
        ce.editing = -1; ce.error = ''; ce.form = {};
        renderContentModal();
        return;
      }
      case 'ui:content-qty-step': {
        if (ceGameActive()) return;
        return ceApplyQuantity(ceQtyValue() + Number(payload.delta || 0));
      }
      case 'ui:content-qty-set': {
        if (ceGameActive()) return;
        return ceApplyQuantity(Number(payload.qty));
      }
      case 'ui:content-add': {
        if (ceGameActive() || !content) return;
        ce.editing = -2; ce.error = ''; ce.form = ceDefaults();
        renderContentModal();
        ceFocusEditor();
        return;
      }
      case 'ui:content-edit-item': {
        if (ceGameActive()) return;
        const it = ceItems()[payload.index];
        if (it === undefined) return;
        ce.editing = Number(payload.index); ce.error = ''; ce.form = ceToForm(it);
        renderContentModal();
        ceFocusEditor();
        return;
      }
      case 'ui:content-delete-item': {
        if (ceGameActive()) return;
        const idx = Number(payload.index);
        const list = ceItems();
        if (idx < 0 || idx >= list.length) return;
        if (list.length <= ceMinItems()) {
          PartyFX.toast('⚠️ 최소 ' + ceMinItems() + '개 항목은 남겨야 해요', 'bad');
          return;
        }
        if (!window.confirm((idx + 1) + '번 항목을 삭제할까요?\n' + ceTitle(list[idx]).slice(0, 40))) return;
        const next = list.slice(); next.splice(idx, 1);
        if (ce.editing === idx) { ce.editing = -1; ce.form = {}; }
        else if (ce.editing > idx) ce.editing -= 1;
        return ceApplyList(next);
      }
      case 'ui:content-save': return ceSaveItem();
      case 'ui:content-cancel': {
        ce.editing = -1; ce.error = ''; ce.form = {};
        renderContentModal();
        return;
      }
      case 'ui:content-reset': {
        if (ceGameActive() || !content) return;
        const tab = ceTabMeta(ce.game);
        if (!window.confirm(tab.label + ' 문항을 기본 문제로 되돌릴까요?\n직접 추가·수정한 내용과 수량이 초기화돼요.')) return;
        const kind = ce.game;
        const r = await act('content:reset', { game: kind });
        if (r && r.ok) {
          if (r.content) content = r.content;
          ce.editing = -1; ce.error = ''; ce.form = {};
          saveLocalContent();
          renderContentModal();
          PartyFX.toast('↺ 기본 문제로 되돌렸어요');
        }
        return;
      }
      case 'speedtap:start': {
        const sel = $('ctl-speedtap-dur');
        return act('speedtap:start', { durationMs: Number(sel ? sel.value : 10) * 1000 });
      }
      case 'olympic:start': {
        const sel = $('ctl-olympic-dur');
        return act('olympic:start', { durationMs: Number(sel ? sel.value : 10) * 1000 });
      }
      case 'ox:start':
      case 'ox:next': {
        const sel = $('ctl-ox-time');
        return act(action, { timeSec: Number(sel ? sel.value : 15) });
      }
      case 'charades:start': {
        const sel = $('ctl-charades-dur');
        return act('charades:start', { durationSec: Number(sel ? sel.value : 60) });
      }
      case 'teambuild:shuffle': {
        const sel = $('ctl-team-count');
        return act('teambuild:shuffle', { teamCount: Number(sel ? sel.value : 4) });
      }
      case 'teams:setup': {
        const sel = $('team-count');
        return act('teams:setup', { count: Number(sel ? sel.value : 4) });
      }
      case 'teams:declareWinner':
        return act('teams:declareWinner', {});
      default:
        return act(action, payload || {});
    }
  }

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const action = el.dataset.action;
    let payload = {};
    try { payload = el.dataset.payload ? JSON.parse(el.dataset.payload) : {}; } catch (_) { payload = {}; }
    handleUiAction(action, payload, el);
  });

  document.addEventListener('change', e => {
    const el = e.target.closest('[data-change]');
    if (!el) return;
    PartyFX.audio.unlock();
    const action = el.dataset.change;
    if (action === 'lucky:setCount') act('lucky:setCount', { count: Number(el.value) });
    else if (action === 'roulette:template') act('roulette:template', { preset: el.value });
    else if (action === 'timer:setTarget') act('timer:setTarget', { targetSec: Number(el.value) });
    else if (action === 'content:qty' || action === 'content:qty-range') {
      if (ceGameActive()) { renderContentModal(); return; }
      ceApplyQuantity(Number(el.value));
    }
  });
  $('preset-select').addEventListener('change', e => {
    act('preset:set', { preset: e.target.value });
  });

  /* --- 모달 --- */
  function openQrModal() {
    if (!room) return;
    $('qr-big-img').src = room.qrDataUrl;
    $('qr-big-code').textContent = '방 코드 ' + room.code;
    $('qr-big-url').textContent = room.joinUrl;
    $('qr-modal').classList.remove('hidden');
  }
  function openPinModal() {
    $('pin-err').textContent = '';
    $('pin-input').value = '';
    $('pin-modal').classList.remove('hidden');
    setTimeout(() => { try { $('pin-input').focus(); } catch (e) { /* ignore */ } }, 60);
  }
  $('pin-input').addEventListener('keydown', e => { if (e.key === 'Enter') handleUiAction('ui:unlock'); });
  document.querySelectorAll('.modal').forEach(m => {
    m.addEventListener('click', e => { if (e.target === m) m.classList.add('hidden'); });
  });

  /* =================================================================
   *  게임 설명서 모달 — 20종 요약 · 개인전/팀전/개인·팀 필터 · 빠른 시작
   * ================================================================= */
  function openGuide() {
    guideFilter = 'all';
    guideSig = '';
    $('guide-modal').classList.remove('hidden');
    renderGuide(true);
    const box = $('guide-modal').querySelector('.guide-box');
    if (box) box.scrollTop = 0;
  }

  function guideCounts() {
    const c = { all: GAMES.length, solo: 0, team: 0, both: 0 };
    GAMES.forEach(g => { const m = gameMode(g.key); if (c[m] != null) c[m] += 1; });
    return c;
  }

  function renderGuide(force) {
    const modal = $('guide-modal');
    if (!modal || modal.classList.contains('hidden')) return;
    const active = (state && state.game && state.game.type) || null;
    const sig = guideFilter + '|' + (active || '');
    if (!force && sig === guideSig) return;
    guideSig = sig;

    const counts = guideCounts();
    $('guide-filters').innerHTML = GUIDE_FILTERS.map(f =>
      `<button class="guide-tab ${guideFilter === f.key ? 'active' : ''}" data-action="ui:guide-filter" data-payload='{"filter":"${f.key}"}'>${f.label} <b>${counts[f.key] || 0}</b></button>`
    ).join('');

    const list = GAMES.filter(g => guideFilter === 'all' || gameMode(g.key) === guideFilter);
    const listEl = $('guide-list');
    listEl.innerHTML = list.map(g => {
      const gd = GUIDE[g.key] || {};
      const gm = gameMode(g.key);
      const isActive = active === g.key;
      return `<article class="guide-card ${isActive ? 'current' : ''}" data-guide="${g.key}">
        <div class="guide-card-head">
          <span class="guide-no">${g.no}</span>
          <span class="guide-icon">${g.icon}</span>
          <h3 class="guide-name">${esc(g.name)}</h3>
          <span class="mode-badge mode-${gm}">${modeLabel(g.key)}</span>
          ${isActive ? '<span class="guide-now">▶ 지금 진행 중</span>' : ''}
          <button class="btn btn-gold btn-sm guide-run" data-action="ui:guide-run" data-payload='{"game":"${g.key}"}'>${isActive ? '이 게임으로 ▶' : '바로 시작 ▶'}</button>
        </div>
        <p class="guide-summary">${esc(gd.summary || g.desc)}</p>
        <div class="guide-rows">
          <div class="guide-row"><span class="guide-k">📱 하객은</span><span class="guide-v">${esc(gd.player || '')}</span></div>
          <div class="guide-row"><span class="guide-k">🎛️ 진행자는</span><span class="guide-v">${esc(gd.host || '')}</span></div>
          <div class="guide-row"><span class="guide-k">🏆 점수·승리</span><span class="guide-v">${esc(gd.scoring || '')}</span></div>
          <div class="guide-row"><span class="guide-k">⏱️ 시간</span><span class="guide-v">${esc(gd.time || '')}</span></div>
        </div>
        <div class="guide-tip"><span>🎤 멘트</span>${esc(gd.tip || '')}</div>
      </article>`;
    }).join('');
  }

  /* =================================================================
   *  문항 편집 · 수량 설정 — 모달 렌더링 & 서버 반영
   * ================================================================= */
  function ceTabMeta(key) { return CE_TABS.find(t => t.key === key) || CE_TABS[0]; }
  function ceItems() {
    if (!content) return [];
    if (ce.game === 'dice') return ((content.dice.items || {})[ce.diceKind] || []).slice();
    if (ce.game === 'cards') return [];
    return ((content[ce.game] && content[ce.game].items) || []);
  }
  function ceMinItems() { return ce.game === 'roulette' ? 2 : 1; }
  function ceMinQty() { return ce.game === 'cards' ? 4 : 1; }
  function ceMaxQty() { return ce.game === 'cards' ? 24 : ceItems().length; }
  function ceQtyValue() {
    if (!content) return 0;
    if (ce.game === 'cards') return content.cards.quantity;
    if (ce.game === 'dice' || ce.game === 'roulette') return ceItems().length;
    return content[ce.game].quantity || ceItems().length;
  }
  function ceGameActive() {
    if (!state || !state.game || !state.game.type) return false;
    const g = state.game;
    if (ce.game === 'dice' || ce.game === 'cards') return false;
    if (g.type !== ce.game) return false;
    if (ce.game === 'roulette') return g.phase === 'spinning';
    return g.phase !== 'idle';
  }
  function ceTitle(it) {
    switch (ce.game) {
      case 'ox': return it.q;
      case 'choseong':
      case 'emoji': return it.prompt + '  →  ' + it.answer;
      case 'balance': return it.a + '  VS  ' + it.b;
      case 'charades': return it.word;
      case 'secret': return (it.emoji || '') + ' ' + it.text;
      default: return String(it);
    }
  }
  function ceSub(it) {
    switch (ce.game) {
      case 'ox': {
        const parts = ['정답 ' + (it.a === 'O' ? '⭕ O' : '❌ X')];
        if (it.note) parts.push(it.note);
        if (it.timeSec) parts.push('⏱ ' + it.timeSec + '초');
        return parts.join(' · ');
      }
      case 'choseong':
      case 'emoji': {
        const parts = [it.category || ''];
        if (it.accept && it.accept.length) parts.push('추가 정답 ' + it.accept.length + '개');
        parts.push('힌트 ' + ((it.hints || []).length) + '개');
        return parts.filter(Boolean).join(' · ');
      }
      case 'charades': return it.cat || '';
      case 'secret': return it.type || '';
      default: return '';
    }
  }
  function ceDefaults() {
    if (ce.game === 'ox') return { q: '', a: 'O', note: '', timeSec: '' };
    if (ce.game === 'secret') return { type: '미션', emoji: '', text: '' };
    return {};
  }
  function ceToForm(it) {
    const out = {};
    for (const f of (CE_FIELDS[ce.game] || [])) {
      let v = it && typeof it === 'object' ? it[f.key] : (f.key === 'label' ? it : '');
      if (Array.isArray(v)) v = f.key === 'hints' ? v.join('\n') : v.join(', ');
      out[f.key] = v == null ? '' : String(v);
    }
    return out;
  }
  function ceReadForm() {
    const out = {};
    for (const f of (CE_FIELDS[ce.game] || [])) {
      const el = $('ce-f-' + f.key);
      out[f.key] = el ? String(el.value) : '';
    }
    return out;
  }
  function ceFocusEditor() {
    const ed = $('ce-editor');
    if (ed && ed.scrollIntoView) { try { ed.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ } }
    const first = document.querySelector('#ce-editor .input, #ce-editor .textarea, #ce-editor .select');
    if (first) { try { first.focus(); } catch (e) { /* ignore */ } }
  }

  function ceTabsHTML() {
    return CE_TABS.map(t => `<button class="ce-tab ${t.key === ce.game ? 'active' : ''}" data-action="ui:content-tab" data-payload='{"game":"${t.key}"}'>${t.label}</button>`).join('');
  }

  function ceQtyHTML() {
    if (!content) return '';
    const locked = ceGameActive();
    const dis = locked ? 'disabled' : '';
    const unit = ceTabMeta(ce.game).unit;
    if (ce.game === 'dice') return `<div class="ce-qty-note">🎲 주사위는 굴릴 때마다 항목 중 하나가 무작위로 나와요. 종류별 항목을 자유롭게 고칠 수 있어요.</div>`;
    if (ce.game === 'roulette') return `<div class="ce-qty-note">🎡 룰렛은 항목 수가 곧 칸 수예요 (2~12개).</div>`;
    if (ce.game === 'cards') {
      const v = content.cards.quantity;
      return `<div class="ce-qty-row">
          <span class="ce-qty-label">🃏 카드 수</span>
          <button class="ce-step" data-action="ui:content-qty-step" data-payload='{"delta":-1}' aria-label="카드 수 줄이기" ${dis}>−</button>
          <input id="ce-qty-input" class="input ce-qty-input" type="number" inputmode="numeric" min="4" max="24" value="${v}" data-change="content:qty" ${dis}>
          <button class="ce-step" data-action="ui:content-qty-step" data-payload='{"delta":1}' aria-label="카드 수 늘리기" ${dis}>＋</button>
          <span class="ce-qty-max">/ 최대 24장</span>
        </div>
        <input id="ce-qty-range" class="ce-range" type="range" min="4" max="24" step="1" value="${v}" data-change="content:qty-range" aria-label="카드 수 슬라이더" ${dis}>
        <div class="ce-qty-hint">카드판에 <b class="gold-text">${v}장</b>을 펼칩니다. (기본 16장 · 4~24장)</div>`;
    }
    const items = ceItems();
    const max = Math.max(1, items.length);
    const v = Math.min(max, content[ce.game].quantity || max);
    const chips = [1, 3, 5, 10, 20, 50, max].filter((n, i, a) => n <= max && a.indexOf(n) === i).map(n =>
      `<button class="ce-chip ${n === v ? 'active' : ''}" data-action="ui:content-qty-set" data-payload='{"qty":${n}}' ${dis}>${n === max ? '전체 ' + max : n + unit}</button>`).join('');
    return `<div class="ce-qty-row">
        <span class="ce-qty-label">진행할 ${unit} 수</span>
        <button class="ce-step" data-action="ui:content-qty-step" data-payload='{"delta":-1}' aria-label="수량 줄이기" ${dis || (v <= 1 ? 'disabled' : '')}>−</button>
        <input id="ce-qty-input" class="input ce-qty-input" type="number" inputmode="numeric" min="1" max="${max}" value="${v}" data-change="content:qty" ${dis}>
        <button class="ce-step" data-action="ui:content-qty-step" data-payload='{"delta":1}' aria-label="수량 늘리기" ${dis || (v >= max ? 'disabled' : '')}>＋</button>
        <span class="ce-qty-max">/ 전체 ${max}${unit}</span>
      </div>
      <input id="ce-qty-range" class="ce-range" type="range" min="1" max="${max}" step="1" value="${v}" data-change="content:qty-range" aria-label="수량 슬라이더" ${dis}>
      <div class="ce-qty-chips">${chips}</div>
      <div class="ce-qty-hint">전체 ${max}${unit} 중 앞에서부터 <b class="gold-text">${v}${unit}</b>만 진행합니다. (기본값: 전체)</div>`;
  }

  function ceListHTML() {
    if (!content) return '';
    const locked = ceGameActive();
    const dis = locked ? 'disabled' : '';
    if (ce.game === 'cards') return `<div class="ce-note">🃏 카드 보드는 카드 수(4~24장)만 조절할 수 있어요. 카드 내용은 뒤집을 때마다 무작위로 섞여요.</div>`;
    let html = '';
    if (ce.game === 'dice') {
      html += `<div class="ce-subtabs">${CE_DICE_KINDS.map(d => {
        const n = ((content.dice.items || {})[d.key] || []).length;
        return `<button class="ce-subtab ${ce.diceKind === d.key ? 'active' : ''}" data-action="ui:content-dicekind" data-payload='{"kind":"${d.key}"}'>${d.label} (${n})</button>`;
      }).join('')}</div>`;
    }
    const items = ceItems();
    const unit = ceTabMeta(ce.game).unit;
    html += `<div class="ce-list-head"><span>전체 <b>${items.length}</b>${unit}</span><span class="muted">${ce.game === 'roulette' ? '2~12개' : ce.game === 'dice' ? '종류별 1~60개' : '최대 ' + (ce.game === 'charades' ? 120 : 100) + '개'}</span></div>`;
    html += items.map((it, i) => `
      <div class="ce-item${ce.editing === i ? ' editing' : ''}">
        <span class="ce-no">${i + 1}</span>
        <div class="ce-item-body">
          <div class="ce-item-title">${esc(ceTitle(it))}</div>
          ${ceSub(it) ? `<div class="ce-item-sub">${esc(ceSub(it))}</div>` : ''}
        </div>
        <div class="ce-item-btns">
          <button class="ce-mini" data-action="ui:content-edit-item" data-payload='{"index":${i}}' aria-label="${i + 1}번 항목 수정" title="수정" ${dis}>✏️<span>수정</span></button>
          <button class="ce-mini danger" data-action="ui:content-delete-item" data-payload='{"index":${i}}' aria-label="${i + 1}번 항목 삭제" title="삭제" ${dis}>🗑️<span>삭제</span></button>
        </div>
      </div>`).join('');
    return html;
  }

  function ceFormHTML() {
    const fields = CE_FIELDS[ce.game] || [];
    const f = ce.form || {};
    const inputs = fields.map(fd => {
      const id = 'ce-f-' + fd.key;
      const v = f[fd.key] == null ? '' : String(f[fd.key]);
      if (fd.type === 'textarea') {
        return `<label class="clabel" for="${id}">${esc(fd.label)}</label><textarea id="${id}" class="textarea ce-textarea" rows="${fd.rows || 2}" placeholder="${esc(fd.ph || '')}">${esc(v)}</textarea>`;
      }
      if (fd.type === 'select') {
        return `<label class="clabel" for="${id}">${esc(fd.label)}</label><select id="${id}" class="select">${fd.options.map(([val, lab]) => `<option value="${esc(val)}" ${v === val ? 'selected' : ''}>${esc(lab)}</option>`).join('')}</select>`;
      }
      const num = fd.type === 'number';
      return `<label class="clabel" for="${id}">${esc(fd.label)}</label><input id="${id}" class="input" type="${num ? 'number' : 'text'}" ${num ? `min="${fd.min}" max="${fd.max}" inputmode="numeric"` : ''} value="${esc(v)}" placeholder="${esc(fd.ph || '')}" autocomplete="off" ${!num && fd.max ? `maxlength="${fd.max}"` : ''}>`;
    }).join('');
    const title = ce.editing >= 0 ? `✏️ ${ce.editing + 1}번 항목 수정` : '➕ 새 항목 추가';
    let diceNote = '';
    if (ce.game === 'dice') {
      const dk = CE_DICE_KINDS.find(d => d.key === ce.diceKind);
      diceNote = `<div class="ce-form-sub">${dk ? dk.label : ''} 주사위에 넣을 문구</div>`;
    }
    return `<div class="ce-form">
        <div class="ce-form-title">${title}</div>
        ${diceNote}
        ${ce.error ? `<div class="ce-err">⚠️ ${esc(ce.error)}</div>` : ''}
        ${inputs}
        <div class="ce-form-btns">
          <button class="btn btn-gold btn-lg" data-action="ui:content-save">${ce.editing >= 0 ? '💾 저장' : '➕ 추가'}</button>
          <button class="btn btn-ghost btn-lg" data-action="ui:content-cancel">취소</button>
        </div>
      </div>`;
  }

  function renderContentModal() {
    const modal = $('content-modal');
    if (!modal || modal.classList.contains('hidden') || !content) return;
    const locked = ceGameActive();
    $('ce-tabs').innerHTML = ceTabsHTML();
    $('ce-qty').innerHTML = ceQtyHTML();
    $('ce-lockmsg').innerHTML = locked ? `<div class="ce-lock">⏹ <b>${esc(ceTabMeta(ce.game).label)}</b> 게임이 진행 중이에요. 게임 화면의 <b>[↺ 처음부터/초기화]</b>를 누른 뒤 편집해 주세요.</div>` : '';
    $('ce-list').innerHTML = ceListHTML();
    $('ce-editor').innerHTML = ce.editing !== -1 ? ceFormHTML() : '';
    $('ce-foot').innerHTML = [
      ce.editing === -1 ? `<button class="btn btn-mint ce-foot-btn" data-action="ui:content-add" ${locked ? 'disabled' : ''}>＋ 새 항목 추가</button>` : '',
      `<button class="btn btn-ghost ce-foot-btn" data-action="ui:content-reset" ${locked ? 'disabled' : ''}>↺ 기본 문제로 초기화</button>`,
      `<button class="btn btn-gold ce-foot-btn" data-action="ui:content-close">완료</button>`
    ].join('');
  }

  function ceOpen(gameKey) {
    if (!content) { PartyFX.toast('⚠️ 방에 연결된 뒤에 편집할 수 있어요', 'bad'); return; }
    const curType = state && state.game && state.game.type;
    const map = { teambuild: 'dice' };
    let want = gameKey || (curType && (CE_TABS.some(t => t.key === curType) ? curType : map[curType])) || ce.game;
    if (!CE_TABS.some(t => t.key === want)) want = 'ox';
    ce.game = want;
    ce.editing = -1; ce.error = ''; ce.form = {};
    $('content-modal').classList.remove('hidden');
    renderContentModal();
  }

  async function ceApplyQuantity(qty) {
    if (!content) return;
    const g = ce.game;
    if (g === 'dice' || g === 'roulette') return;
    qty = Math.floor(Number(qty));
    if (!Number.isFinite(qty)) { renderContentModal(); return; }
    qty = Math.max(ceMinQty(), Math.min(ceMaxQty(), qty));
    return pushContent(g, g === 'cards' ? null : ceItems(), qty);
  }

  async function pushContent(game, items, quantity) {
    const payload = { game };
    if (game === 'dice') payload.items = content.dice.items;
    else if (game !== 'cards') payload.items = items;
    if (quantity != null) payload.quantity = quantity;
    const r = await act('content:set', payload);
    if (r && r.ok) {
      if (r.content) content = r.content;
      saveLocalContent();
      renderContentModal();
    }
    return r;
  }

  async function ceApplyList(list) {
    const g = ce.game;
    let r;
    if (g === 'dice') {
      const items = {
        penalty: (content.dice.items.penalty || []).slice(),
        mission: (content.dice.items.mission || []).slice(),
        cheers: (content.dice.items.cheers || []).slice()
      };
      items[ce.diceKind] = list;
      r = await act('content:set', { game: 'dice', items });
    } else if (g === 'roulette') {
      r = await act('content:set', { game: 'roulette', items: list });
    } else {
      const q = Math.min(content[g].quantity || list.length, Math.max(1, list.length));
      r = await act('content:set', { game: g, items: list, quantity: Math.max(1, q) });
    }
    if (r && r.ok) {
      if (r.content) content = r.content;
      ce.editing = -1; ce.error = ''; ce.form = {};
      saveLocalContent();
      renderContentModal();
    } else if (r) {
      ce.error = r.error || '적용하지 못했어요.';
      renderContentModal();
    }
    return r;
  }

  async function ceSaveItem() {
    if (!content || ceGameActive()) return;
    const g = ce.game;
    const form = ceReadForm();
    for (const f of (CE_FIELDS[g] || [])) {
      if (f.required && !String(form[f.key] || '').trim()) {
        ce.form = form;
        ce.error = f.label.replace(/\s*\(.*\)/, '') + ' 항목을 입력해 주세요.';
        renderContentModal();
        return;
      }
    }
    const wasEdit = ce.editing >= 0;
    const list = ceItems().slice();
    let item;
    if (g === 'roulette' || g === 'dice') item = String(form.label || '').trim();
    else if (g === 'ox') {
      item = { q: form.q, a: form.a, note: form.note };
      if (String(form.timeSec || '').trim() !== '') item.timeSec = Number(form.timeSec);
    } else if (g === 'choseong' || g === 'emoji') {
      item = { category: form.category, prompt: form.prompt, answer: form.answer, accept: form.accept, hints: form.hints };
    } else if (g === 'balance') {
      item = { a: form.a, b: form.b };
    } else if (g === 'charades') {
      item = { word: form.word, cat: form.cat };
    } else if (g === 'secret') {
      item = { type: form.type, emoji: form.emoji, text: form.text };
    }
    if (ce.editing >= 0) list[ce.editing] = item; else list.push(item);
    ce.form = form;
    const r = await ceApplyList(list);
    if (r && r.ok) PartyFX.toast(wasEdit ? '✏️ 항목을 수정했어요' : '➕ 항목을 추가했어요');
  }

  /* ---------- localStorage 자동 저장 · 방 시작/재접속 시 반영 ---------- */
  function defaultClientContent() {
    const d = DATA || {};
    const ox = (d.OX_QUIZ || []).map(q => ({ q: q.q, a: q.a, note: q.note || '' }));
    const choseong = (d.CHOSEONG_QUIZ || []).map(q => ({ category: q.category, prompt: q.prompt, answer: q.answer, accept: (q.accept || []).slice(), hints: (q.hints || []).slice() }));
    const emoji = (d.EMOJI_QUIZ || []).map(q => ({ category: q.category, prompt: q.prompt, answer: q.answer, accept: (q.accept || []).slice(), hints: (q.hints || []).slice() }));
    const balance = (d.BALANCE_QUIZ || []).map(q => ({ a: q.a, b: q.b }));
    const charades = (d.CHARADES || []).map(c => ({ word: c.word, cat: c.cat }));
    const secret = (d.SECRET_MISSIONS || []).map(m => ({ type: m.type, emoji: m.emoji, text: m.text }));
    const dice = {
      penalty: ((d.DICE || {}).penalty || []).slice(),
      mission: ((d.DICE || {}).mission || []).slice(),
      cheers: ((d.DICE || {}).cheers || []).slice()
    };
    return {
      ox: { items: ox, quantity: ox.length },
      choseong: { items: choseong, quantity: choseong.length },
      emoji: { items: emoji, quantity: emoji.length },
      balance: { items: balance, quantity: balance.length },
      charades: { items: charades, quantity: charades.length },
      secret: { items: secret, quantity: secret.length },
      dice: { items: dice, quantity: dice.penalty.length },
      cards: { quantity: 16 }
    };
  }
  function isServerContentDefault(kind, srv) {
    if (!srv) return false;
    const def = defaultClientContent();
    if (kind === 'roulette') {
      const tpls = Object.values((DATA && DATA.ROULETTE_TEMPLATES) || {});
      const cur = JSON.stringify(srv.items || []);
      return tpls.some(t => JSON.stringify(t) === cur);
    }
    if (kind === 'cards') return srv.quantity === 16;
    if (kind === 'dice') return JSON.stringify(def.dice.items) === JSON.stringify(srv.items);
    return JSON.stringify(def[kind]) === JSON.stringify({ items: srv.items, quantity: srv.quantity });
  }
  function saveLocalContent() {
    if (!content) return;
    try { localStorage.setItem(LS_CONTENT_KEY, JSON.stringify(content)); } catch (e) { /* ignore */ }
  }
  function readLocalContent() {
    try {
      const c = JSON.parse(localStorage.getItem(LS_CONTENT_KEY) || 'null');
      return c && typeof c === 'object' ? c : null;
    } catch (e) { return null; }
  }
  function syncSavedContentToRoom(mode) {
    if (!content) return;
    const saved = readLocalContent();
    if (!saved) return;
    const jobs = [];
    for (const t of CE_TABS) {
      const kind = t.key;
      const sv = saved[kind];
      if (!sv) continue;
      const srv = content[kind];
      if (JSON.stringify(sv) === JSON.stringify(srv)) continue;
      // 기존 방을 이어할 때는 서버에 이미 저장된 편집 내용을 우선 보존한다.
      if (mode === 'resume' && !isServerContentDefault(kind, srv)) continue;
      if (kind !== 'cards' && kind !== 'dice' && !Array.isArray(sv.items)) continue;
      jobs.push({ kind, sv });
    }
    if (!jobs.length) { saveLocalContent(); return; }
    (async () => {
      for (const job of jobs) {
        const payload = { game: job.kind };
        if (job.kind === 'dice') payload.items = job.sv.items;
        else if (job.kind === 'cards') payload.quantity = job.sv.quantity;
        else {
          payload.items = job.sv.items;
          if (job.sv.quantity != null) payload.quantity = job.sv.quantity;
        }
        await act('content:set', payload);
      }
      saveLocalContent();
    })();
  }

  /* =================================================================
   *  공통 렌더링
   * ================================================================= */
  function renderAll() {
    if (!state || !room) return;
    renderHeader();
    renderParticipants();
    renderTeams();
    renderGameBar();
    renderStage();
    renderControls();
    renderGuide();
  }

  function renderHeader() {
    $('room-code').textContent = state.code;
    $('p-count').textContent = conn().length + '명';
    const ps = $('preset-select');
    if (ps && document.activeElement !== ps) ps.value = state.preset;
    const lb = $('lock-btn');
    if (state.locked) { lb.textContent = '🔓 잠금 해제'; lb.classList.add('btn-gold'); lb.classList.remove('btn-ghost'); }
    else { lb.textContent = '🔒 잠금'; lb.classList.remove('btn-gold'); lb.classList.add('btn-ghost'); }
  }

  function renderParticipants() {
    const box = $('participants');
    const list = state.participants.slice().sort((a, b) => (Number(b.connected) - Number(a.connected)) || (b.score - a.score) || a.name.localeCompare(b.name));
    if (!list.length) {
      box.innerHTML = `<div class="plist-empty">아직 참가자가 없어요.<br>왼쪽 <b>QR코드</b>를 폰 카메라로 찍게 해 주세요!</div>`;
      return;
    }
    box.innerHTML = list.map(p => {
      const team = state.teams.find(t => t.id === p.teamId);
      return `<div class="plist-item ${p.connected ? '' : 'offline'}">
        <span class="dot"></span>
        ${team ? `<span class="tm" style="background:${team.color}" title="${esc(team.name)}"></span>` : ''}
        <span class="nm">${esc(p.name)}</span>
        <span class="sc">${p.score}점</span>
      </div>`;
    }).join('');
  }

  function renderTeams() {
    const box = $('teams');
    $('t-count').textContent = state.teams.length + '팀';
    if (!state.teams.length) {
      box.innerHTML = `<div class="plist-empty">아직 팀이 없어요.<br>아래에서 팀 수를 고르고 <b>[팀 나누기]</b>를 누르세요!</div>`;
      return;
    }
    box.innerHTML = state.teams.map(t => {
      const members = state.participants.filter(p => p.teamId === t.id).map(p => p.name);
      const win = state.winner && state.winner.teamId === t.id;
      return `<div class="team-row" style="border-left-color:${t.color}">
        <div style="width:100%">
          <div class="row" style="flex-wrap:nowrap">
            <span class="tname">${win ? '🏆 ' : ''}${esc(t.name)}</span>
            <span class="tscore" style="color:${t.color}">${t.score}점</span>
            <span class="team-btns">
              <button class="btn btn-ghost" data-action="teams:score" data-payload='{"teamId":"${t.id}","delta":-1}'>−1</button>
              <button class="btn btn-ghost" data-action="teams:score" data-payload='{"teamId":"${t.id}","delta":1}'>+1</button>
              <button class="btn btn-gold" data-action="teams:score" data-payload='{"teamId":"${t.id}","delta":5}'>+5</button>
            </span>
          </div>
          <div class="tmeta">${members.length ? members.map(esc).join(' · ') : '멤버 없음'}</div>
        </div>
      </div>`;
    }).join('');
  }

  function renderGameBar() {
    const bar = $('game-bar');
    if (!gameBarBuilt) {
      const gameBtn = g => {
        const gm = gameMode(g.key);
        return `<button class="game-btn${g.no > 15 ? ' olympic-btn' : ''}" data-action="game:select" data-payload='{"type":"${g.key}"}' data-game="${g.key}" data-mode="${gm}" title="${esc(g.name)} — ${esc(g.desc)} (${modeLabel(g.key)})"><span class="no">${g.no}</span><span class="ic">${g.icon}</span><span class="gname">${esc(g.short)}</span><span class="mode-badge mode-${gm}">${modeLabel(g.key)}</span></button>`;
      };
      const mainGames = GAMES.filter(g => g.no <= 15);
      const olympicGames = GAMES.filter(g => g.no > 15);
      let html = `<div class="game-row game-row-main"><button class="game-btn lobby-btn" data-action="game:select" data-payload='{"type":null}' data-game="lobby"><span class="no">대기</span><span class="ic">📱</span><span>대기 화면</span></button>` + mainGames.map(gameBtn).join('') + `</div>`;
      if (olympicGames.length) {
        html += `<div class="game-row game-row-olympic"><div class="game-group-label" title="16~20번 올림픽 연타 5종 — 금·은·동 시상대"><span class="gg-ic">🏅</span><span class="gg-text"><b>올림픽 연타 5종</b><small>100m 달리기 · 자유형 수영 · 역도 · 사이클 · 조정 보트</small></span></div>` + olympicGames.map(gameBtn).join('') + `</div>`;
      }
      bar.innerHTML = html;
      gameBarBuilt = true;
    }
    const active = (state.game && state.game.type) || 'lobby';
    bar.querySelectorAll('.game-btn').forEach(b => b.classList.toggle('active', b.dataset.game === active));
  }

  function renderStage() {
    const stage = $('stage');
    const g = state.game || { type: null, phase: 'idle' };
    let html;
    switch (g.type) {
      case 'lucky': html = stageLucky(g); break;
      case 'roulette': html = stageRoulette(g); break;
      case 'cards': html = stageCards(g); break;
      case 'speedtap': html = stageSpeedtap(g); break;
      case 'traffic': html = stageTraffic(g); break;
      case 'timer': html = stageTimer(g); break;
      case 'bomb': html = stageBomb(g); break;
      case 'ox': html = stageOx(g); break;
      case 'choseong':
      case 'emoji': html = stageText(g); break;
      case 'balance': html = stageBalance(g); break;
      case 'charades': html = stageCharades(g); break;
      case 'secret': html = stageSecret(g); break;
      case 'telepathy': html = stageTelepathy(g); break;
      case 'teambuild': html = stageTeambuild(g); break;
      case 'olympic_100m':
      case 'olympic_swim':
      case 'olympic_weight':
      case 'olympic_cycle':
      case 'olympic_rowing': html = stageOlympic(g); break;
      default: html = stageLobby();
    }
    if (state.locked) {
      html += `<div class="lock-cover"><div class="big">🔒</div><h2>진행자 화면이 잠겨 있어요</h2><p>참가자가 MC 화면을 조작할 수 없도록 잠금 상태입니다.</p><button class="btn btn-gold btn-lg" data-action="ui:pin-modal">🔓 PIN 입력하고 잠금 해제</button></div>`;
    }
    stage.innerHTML = html;
  }

  function renderControls() {
    const g = state.game || { type: null, phase: 'idle' };
    const sig = controlsSignature(g) + '|' + (state.locked ? '1' : '0') + '|' + contentSig();
    if (sig === controlsSig) return;
    controlsSig = sig;
    $('stage-controls').innerHTML = controlsHTML(g);
  }

  function contentSig() {
    if (!content) return 'nc';
    return CE_TABS.map(t => {
      if (t.key === 'cards') return 'c' + content.cards.quantity;
      if (t.key === 'dice') return 'd' + content.dice.items.penalty.length + '/' + content.dice.items.mission.length + '/' + content.dice.items.cheers.length;
      return t.key + (content[t.key].quantity || 0) + ':' + (content[t.key].items || []).length;
    }).join(',');
  }

  function controlsSignature(g) {
    const t = g.type || 'lobby';
    const p = g.phase || 'idle';
    switch (t) {
      case 'lucky': return [t, p, g.winnerCount, g.drawing ? 1 : 0].join('|');
      case 'roulette': return [t, p, g.spinning ? 1 : 0, g.items.length, g.result ? g.result.at : 0].join('|');
      case 'timer': return [t, p, g.targetSec].join('|');
      case 'ox': return [t, p, g.qIndex, g.timeSec, g.total].join('|');
      case 'choseong':
      case 'emoji': return [t, p, g.qIndex, g.hintsShown, g.hintsTotal, g.total].join('|');
      case 'balance': return [t, p, g.qIndex, g.total].join('|');
      case 'telepathy': return [t, p, g.round].join('|');
      case 'teambuild': return [t, p, state.teams.length].join('|');
      case 'cards': return [t, p, g.total].join('|');
      case 'olympic_100m':
      case 'olympic_swim':
      case 'olympic_weight':
      case 'olympic_cycle':
      case 'olympic_rowing': return [t, p, Math.round((g.durationMs || 10000) / 1000)].join('|');
      default: return [t, p].join('|');
    }
  }

  /* =================================================================
   *  스테이지 HTML — 게임별
   * ================================================================= */
  function stageLobby() {
    const cs = conn().length;
    return `
      <div class="stage-head"><span class="stage-icon">📱</span><span class="stage-title">폰으로 QR을 찍고 입장하세요!</span></div>
      <img src="${room.qrDataUrl}" alt="QR" style="width:min(29vh,290px);border-radius:20px;background:#fff;padding:10px;margin:4px auto">
      <div class="giant gold-text" style="letter-spacing:0.14em">방 코드 ${esc(state.code)}</div>
      <div class="pill-list" style="margin-top:10px">
        <span class="pill">① 폰 카메라 앱 열기</span><span class="pill">② QR 스캔</span><span class="pill">③ 닉네임 입력 → 입장!</span>
      </div>
      <p class="stage-sub">앱 설치·회원가입 없이 1초 입장 · 지금 <b class="mint-text">${cs}명</b> 접속 · 아래 20개 게임 버튼 중 하나를 누르면 모두의 폰이 즉시 전환!</p>
      ${state.winner ? `<div class="solved-banner">🏆 우승: ${esc(state.winner.name)} (${state.winner.score}점)</div>` : ''}`;
  }

  function stageLucky(g) {
    const names = conn().map(p => p.name);
    let body;
    if (g.drawing) {
      const slots = Array.from({ length: Math.max(1, g.winnerCount) }, () => `<span class="lucky-name" data-slot>🎲</span>`).join('');
      body = `<div class="stage-sub">두구두구두구… 행운의 주인공은?!</div><div class="lucky-roll-box" id="lucky-roll">${slots}</div>`;
    } else if (g.phase === 'result' && g.winners.length) {
      body = `<div class="stage-sub">🎉 축하합니다! 당첨자 발표 (${g.round}회차 · 응모 ${g.eligibleCount}명)</div>
        <div class="lucky-roll-box">${g.winners.map(w => `<span class="lucky-winner ${g.winners.length > 2 ? 'small' : ''}">${esc(w.name)}</span>`).join('')}</div>`;
    } else {
      body = `<p class="stage-sub">접속한 참가자 <b class="mint-text">${names.length}명</b>이 자동 응모돼 있어요. 아래 <b class="gold-text">뽑기</b>를 누르면 황금 폭죽과 함께 당첨자가 공개됩니다!</p>
        <div class="pill-list">${names.slice(0, 24).map(n => `<span class="pill">${esc(n)}</span>`).join('') || '<span class="muted">아직 참가자가 없어요</span>'}</div>`;
    }
    return `<div class="stage-head"><span class="stage-icon">🎰</span><span class="stage-title">럭키 번호·이름 추첨</span><span class="badge">${g.round}회차</span></div>${body}`;
  }

  function stageRoulette(g) {
    let below;
    if (g.phase === 'result' && g.result) below = `<div class="roulette-result">🎯 ${esc(g.result.label)}</div>`;
    else if (g.spinning) below = `<div class="stage-sub" style="font-size:clamp(18px,1.8vw,28px);font-weight:900;color:var(--gold)">🎡 룰렛이 돌아가는 중…!</div>`;
    else below = `<div class="stage-sub">룰렛 항목 ${g.items.length}개 · 아래 <b class="gold-text">룰렛 돌리기</b>를 누르세요</div>`;
    return `<div class="stage-head"><span class="stage-icon">🎡</span><span class="stage-title">황금 룰렛 돌리기</span><span class="badge">${g.items.length}칸</span></div>
      <canvas id="roulette-canvas" class="roulette-canvas" width="640" height="640"></canvas>${below}`;
  }

  function stageCards(g) {
    const cols = g.total <= 16 ? 4 : (g.total <= 20 ? 5 : 6);
    const tiles = g.cards.map(c => c.revealed
      ? `<div class="card-tile revealed ${c.points < 0 ? 'neg' : ''}"><span class="ce">${esc(c.emoji)}</span><span>${esc(c.label)}</span><span class="cb">${esc(c.byName || '')}</span></div>`
      : `<div class="card-tile back"></div>`).join('');
    return `<div class="stage-head"><span class="stage-icon">🃏</span><span class="stage-title">행운의 카드 뒤집기</span><span class="badge">${g.flippedCount} / ${g.total}</span></div>
      <p class="stage-sub">참가자들이 각자 폰에서 카드를 <b class="gold-text">한 장씩 선착순</b>으로 뒤집어요! (+30점 보물부터 꽝·-5점까지)</p>
      <div class="cardgrid cols-${cols}" style="max-width:${cols >= 5 ? 860 : 660}px">${tiles}</div>
      ${g.phase === 'done' ? `<div class="solved-banner">모든 카드를 뒤집었어요! 다시 하려면 [다시 섞기]</div>` : ''}`;
  }

  function stageSpeedtap(g) {
    const head = `<div class="stage-head"><span class="stage-icon">⚡</span><span class="stage-title">광속 연타 배틀</span><span class="badge">${g.round}회차</span></div>`;
    if (g.phase === 'countdown') {
      return `${head}<div class="stage-sub">3 · 2 · 1 후 모두의 폰에서 동시에 시작!</div><div class="countdown-huge" id="dyn-cd">3</div>`;
    }
    if (g.phase === 'tapping') {
      const arr = Object.entries(g.counts).map(([pid, c]) => ({ name: pName(pid), c })).sort((a, b) => b.c - a.c).slice(0, 8);
      const max = Math.max(1, ...arr.map(a => a.c));
      const cards = arr.length
        ? arr.map((a, i) => `<div class="tap-card"><span>${i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : (i + 1) + '위'} ${esc(a.name)}</span><span class="tc-num">${a.c}</span><div class="tc-bar"><i style="width:${Math.round(a.c / max * 100)}%"></i></div></div>`).join('')
        : '<div class="muted">아직 터치가 없어요! 모두 폰 화면을 연타 중…</div>';
      return `${head}<div class="stage-sub">🔥 지금 연타 중! 남은 시간 <b class="gold-text" id="dyn-remain">--</b></div>
        <div class="timerbar" style="max-width:820px"><i id="dyn-progress" style="width:100%"></i></div>
        <div class="tap-preview">${cards}</div>`;
    }
    if (g.phase === 'result' && g.results) {
      const top = g.results.top10 || [];
      const max = Math.max(1, ...top.map(r => r.count));
      const rows = top.map(r => `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}"><span class="rk">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위'}</span><span class="nm">${esc(r.name)}</span><span class="val">${r.count}회</span><span class="bar" style="width:${Math.round(r.count / max * 160)}px"></span></div>`).join('');
      const ts = g.results.teamStats || [];
      const teamStats = ts.length ? `<div class="teamstat">${ts.map(t => `<div class="ts" style="border-left-color:${t.color}">${esc(t.name)}<b>총 ${t.total}회</b>평균 ${t.avg}회 · ${t.members.length}명</div>`).join('')}</div>` : '';
      return `${head}<div class="stage-sub">🏁 결과 발표! TOP 10 & 팀 기록 (1~3위 +20 / +15 / +10점)</div><div class="ranking">${rows || '<div class="muted">기록이 없어요</div>'}</div>${teamStats}`;
    }
    return `${head}<p class="stage-sub">시작을 누르면 <b class="gold-text">3·2·1 카운트다운</b> 후 모두의 폰에서 <b class="gold-text">${Math.round(g.durationMs / 1000)}초</b> 연타가 시작돼요. 1~3위에게 <b class="gold-text">+20 / +15 / +10점</b>!</p>`;
  }

  function stageTraffic(g) {
    const head = `<div class="stage-head"><span class="stage-icon">🚦</span><span class="stage-title">신호등 반응속도</span><span class="badge">${g.round}회차</span></div>`;
    const light = `<div class="traffic-light"><div class="tl-lamp ${g.phase === 'waiting' ? 'on-red' : ''}"></div><div class="tl-lamp"></div><div class="tl-lamp ${g.phase === 'go' ? 'on-green' : ''}"></div></div>`;
    if (g.phase === 'idle') return `${head}${light}<p class="stage-sub">시작을 누르면 빨간불이 켜지고 <b class="gold-text">불규칙한 순간</b> 초록불로 바뀝니다. 초록불 순간 <b class="mint-text">가장 빨리 터치</b>한 사람이 승리! 빨간불에 누르면 부정출발 😱</p>`;
    if (g.phase === 'waiting') return `${head}${light}<div class="stage-sub" style="font-size:clamp(20px,2vw,32px);font-weight:900;color:var(--coral)">🔴 빨간불… 모두 손가락을 대고 기다리는 중!</div><p class="stage-sub">부정출발 ${g.fouls.length}명 · 터치 완료 ${g.finishedCount}명</p>`;
    if (g.phase === 'go') return `${head}${light}<div class="stage-sub" style="font-size:clamp(28px,3vw,52px);font-weight:900;color:var(--mint)">🟢 초록불! 지금 터치!!</div><p class="stage-sub">터치 완료 ${g.finishedCount}명 · 부정출발 ${g.fouls.length}명</p>`;
    const res = g.results || { ranking: [], fouls: [], awards: [] };
    const rows = res.ranking.map(r => `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}"><span class="rk">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위'}</span><span class="nm">${esc(r.name)}</span><span class="val">${r.ms}ms</span></div>`).join('');
    return `${head}${light}<div class="stage-sub">🏁 반응속도 결과 (1~3위 +20 / +15 / +10점)</div><div class="ranking">${rows || '<div class="muted">유효 기록이 없어요</div>'}</div>${res.fouls.length ? `<div class="pill-list" style="margin-top:10px"><span class="badge coral">부정출발 😱</span>${res.fouls.map(n => `<span class="pill">${esc(n)}</span>`).join('')}</div>` : ''}`;
  }

  function stageTimer(g) {
    const head = `<div class="stage-head"><span class="stage-icon">⏱️</span><span class="stage-title">정확히 ${g.targetSec}초 맞추기</span><span class="badge">${g.round}회차</span></div>`;
    if (g.phase === 'countdown') return `${head}<div class="stage-sub">3 · 2 · 1 후 모두의 블라인드 스톱워치가 몰래 시작돼요!</div><div class="countdown-huge" id="dyn-cd">3</div>`;
    if (g.phase === 'running') return `${head}<div class="stage-sub">🙈 화면에 시간을 숨겼어요! 모두 감으로 멈추는 중…</div><div class="stopwatch-face blind">??.??<span style="font-size:0.4em">초</span></div><p class="stage-sub">목표: 정확히 <b class="gold-text">${g.targetSec}초</b> · 지금까지 <b class="mint-text">${g.stoppedCount}명</b> 정지</p>`;
    if (g.phase === 'result' && g.results) {
      const rows = g.results.ranking.slice(0, 10).map(r => `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}"><span class="rk">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위'}</span><span class="nm">${esc(r.name)}</span><span class="val">${signed(r.diffSec)}초</span></div>`).join('');
      return `${head}<div class="stage-sub">🏁 목표 ${g.results.targetSec}초 — 오차가 가장 작은 순위! (1~3위 +20 / +15 / +10점)</div><div class="ranking">${rows || '<div class="muted">기록이 없어요</div>'}</div>${g.results.missed.length ? `<p class="stage-sub" style="margin-top:8px">시간 초과: ${g.results.missed.map(esc).join(', ')}</p>` : ''}`;
    }
    return `${head}<div class="stopwatch-face">${g.targetSec}.00<span style="font-size:0.4em">초</span></div><p class="stage-sub">시작 → 3·2·1 → 모두의 스톱워치가 <b class="gold-text">몰래</b> 출발! 화면에 시간이 보이지 않아요. 정확히 <b class="gold-text">${g.targetSec}초</b>라고 느껴질 때 STOP! 오차 ±0.00초 순위!</p>`;
  }

  function stageBomb(g) {
    const head = `<div class="stage-head"><span class="stage-icon">💣</span><span class="stage-title">폭탄 돌리기</span><span class="badge">${g.round}회차</span></div>`;
    if (g.phase === 'active') return `${head}<div class="bomb-stage danger"><div class="bomb-emoji">💣</div><div class="stage-sub">지금 폭탄을 들고 있는 사람은…</div><div class="bomb-holder-name">${esc(g.holderName)}</div></div><p class="stage-sub">🔥 지금까지 <b class="gold-text">${g.passCount}번</b> 패스! 보유자 폰이 빨갛게 번쩍이며 진동해요!</p>`;
    if (g.phase === 'boom') return `${head}<div class="bomb-stage"><div class="bomb-emoji">💥</div><div class="stage-sub">펑!</div><div class="bomb-holder-name">${esc(g.boomHolderName || '')}</div></div><p class="stage-sub">폭탄이 터졌습니다! 다음 판은 [시작]을 누르세요.</p>`;
    return `${head}<div class="bomb-emoji">💣</div><p class="stage-sub">폭탄이 무작위로 옮겨 다닙니다! 보유자 폰이 <b class="coral-text">빨갛게 번쩍이고 진동</b>하면 얼른 다른 사람에게 패스! 시간이 되면 <b class="coral-text">펑!</b> · 2명 이상 접속해야 시작할 수 있어요</p>`;
  }

  function stageOx(g) {
    const head = `<div class="stage-head"><span class="stage-icon">⭕</span><span class="stage-title">스피드 OX 퀴즈</span>${g.qIndex >= 0 ? `<span class="badge">문제 ${g.qIndex + 1} / ${g.total}</span>` : ''}</div>`;
    if (g.phase === 'idle' || !g.question) return `${head}<p class="stage-sub">총 <b class="gold-text">${g.total}문제</b> · 모든 폰에서 O / X 터치 → 화면에 실시간 집계! · 정답자 <b class="gold-text">+10점</b> 자동 가산 · 제한시간 ${g.timeSec}초 · MC가 직접 문제를 추가할 수도 있어요</p>`;
    const total = g.counts.O + g.counts.X;
    const pctO = total ? Math.round(g.counts.O / total * 100) : 0;
    const pctX = total ? 100 - pctO : 0;
    const bars = `<div class="ox-bars">
      <div class="ox-bar-row O"><span class="lbl">O</span><div class="ox-bar-track"><div class="ox-bar-fill" style="width:${pctO}%"></div></div><span class="pc">${g.counts.O}명 ${pctO}%</span></div>
      <div class="ox-bar-row X"><span class="lbl">X</span><div class="ox-bar-track"><div class="ox-bar-fill" style="width:${pctX}%"></div></div><span class="pc">${g.counts.X}명 ${pctX}%</span></div>
    </div>`;
    if (g.phase === 'question') {
      return `${head}<div class="ox-question">${esc(g.question.q)}</div>${bars}
        <div class="timerbar"><i id="dyn-progress" style="width:100%"></i></div>
        <p class="stage-sub" style="margin-top:6px">남은 시간 <b class="gold-text" id="dyn-remain">--</b> · 제출 <b class="mint-text">${g.answeredCount}명</b></p>`;
    }
    const rv = g.reveal || { answer: '?', note: '', correct: [] };
    return `${head}<div class="ox-question" style="font-size:clamp(20px,2vw,34px);opacity:0.85">${esc(g.question.q)}</div>
      <div class="giant ${rv.answer === 'O' ? 'mint-text' : 'coral-text'}" style="margin:6px 0">정답은 ${rv.answer}!</div>
      ${rv.note ? `<p class="stage-sub">${esc(rv.note)}</p>` : ''}${bars}
      <div class="pill-list" style="margin-top:10px">${rv.correct.length ? `<span class="badge mint">정답자 ${rv.correct.length}명 +10점</span>` + rv.correct.map(c => `<span class="pill win">${esc(c.name)}</span>`).join('') : '<span class="badge coral">정답자 없음</span>'}</div>`;
  }

  function stageText(g) {
    const isEmoji = g.type === 'emoji';
    const icon = isEmoji ? '😀' : '🔤';
    const title = isEmoji ? '이모지 퀴즈' : '초성·노래 제목 맞히기';
    const head = `<div class="stage-head"><span class="stage-icon">${icon}</span><span class="stage-title">${title}</span>${g.qIndex >= 0 ? `<span class="badge">문제 ${g.qIndex + 1} / ${g.total}</span>` : ''}</div>`;
    if (g.phase === 'idle' || !g.prompt) {
      return `${head}<p class="stage-sub">총 <b class="gold-text">${g.total}문제</b> · 화면의 ${isEmoji ? '이모지' : '초성'}를 보고 참가자 폰으로 빠르게 정답 입력! · <b class="gold-text">가장 빠른 정답 +15점</b>, 이후 정답 +10점 · 힌트는 버튼으로 하나씩 공개</p><div class="prompt-emoji" style="opacity:0.35">${isEmoji ? '😀❓' : 'ㄱㄴㄷ❓'}</div>`;
    }
    const promptEl = isEmoji ? `<div class="prompt-emoji">${esc(g.prompt)}</div>` : `<div class="prompt-huge">${esc(g.prompt)}</div>`;
    const hints = g.hints.length ? `<div class="hint-list">${g.hints.map((h, i) => `<div class="hint-item">💡 힌트 ${i + 1} · ${esc(h)}</div>`).join('')}</div>` : '';
    const feed = g.answers.length ? `<div class="feed">${g.answers.slice(-6).reverse().map(a => `<div class="feed-item ${a.ok ? 'ok' : ''}"><span class="fn">${esc(a.name)}</span><span>${a.ok ? '✅' : '❌'} ${esc(a.text)}</span></div>`).join('')}</div>` : '';
    if (g.phase === 'result') {
      const rv = g.reveal || { answer: '?' };
      return `${head}<span class="badge mint">${esc(g.category || '')}</span>${promptEl}<div class="reveal-answer">정답: ${esc(rv.answer)}</div>${hints}${feed}`;
    }
    const status = g.solved
      ? `<div class="solved-banner">🎯 ${esc(g.firstCorrectName || '')} 정답! (힌트 ${g.hintsShown}/${g.hintsTotal})</div>`
      : `<p class="stage-sub">정답을 기다리는 중… · 힌트 ${g.hintsShown}/${g.hintsTotal}</p>`;
    return `${head}<span class="badge mint">${esc(g.category || '')}</span>${promptEl}${hints}${status}${feed}`;
  }

  function stageBalance(g) {
    const head = `<div class="stage-head"><span class="stage-icon">⚖️</span><span class="stage-title">극과 극 밸런스 게임</span>${g.qIndex >= 0 ? `<span class="badge">문제 ${g.qIndex + 1} / ${g.total}</span>` : ''}</div>`;
    if (g.phase === 'idle' || !g.question) return `${head}<p class="stage-sub">총 <b class="gold-text">${g.total}문제</b> · 모든 폰에서 A/B 투표 → 화면에 <b class="gold-text">실시간 % 게이지</b>! (참가자 폰에는 결과 공개 전까지 %가 숨겨져요)</p>`;
    const total = g.counts.A + g.counts.B;
    const pA = total ? Math.round(g.counts.A / total * 100) : 50;
    const pB = total ? 100 - pA : 50;
    const gauge = `<div class="gauge"><div class="gauge-bar"><div class="gauge-a" style="width:${pA}%">${total ? pA + '%' : ''}</div><div class="gauge-b" style="width:${pB}%">${total ? pB + '%' : ''}</div></div>
      <div class="gauge-labels"><span>A · ${g.counts.A}표</span><span>${g.phase === 'result' ? (pA === pB ? '무승부!' : '승리: ' + (pA > pB ? 'A' : 'B')) : `투표 ${g.votedCount}/${g.totalVoters}명`}</span><span>B · ${g.counts.B}표</span></div></div>`;
    let voters = '';
    if (g.phase === 'result' && g.votes) {
      const vals = Object.values(g.votes);
      const aNames = vals.filter(v => v.choice === 'A').map(v => v.name);
      const bNames = vals.filter(v => v.choice === 'B').map(v => v.name);
      voters = `<div class="pill-list" style="margin-top:10px"><span class="badge mint">A</span>${aNames.map(n => `<span class="pill">${esc(n)}</span>`).join('')}<span class="badge coral">B</span>${bNames.map(n => `<span class="pill">${esc(n)}</span>`).join('')}</div>`;
    }
    return `${head}<div class="balance-wrap"><div class="balance-side A">🅰️ ${esc(g.question.a)}</div><div class="balance-vs">VS</div><div class="balance-side B">🅱️ ${esc(g.question.b)}</div></div>${gauge}${voters}`;
  }

  function stageCharades(g) {
    const head = `<div class="stage-head"><span class="stage-icon">🤸</span><span class="stage-title">몸으로 말해요</span><span class="badge">${g.round}회차</span></div>`;
    if (g.phase === 'running') {
      const cheer = `<div class="cheer-row"><span class="cheer-chip" data-cheer="clap">👏 ${g.cheer.clap}</span><span class="cheer-chip" data-cheer="fire">🔥 ${g.cheer.fire}</span><span class="cheer-chip" data-cheer="laugh">😂 ${g.cheer.laugh}</span><span class="cheer-chip" data-cheer="heart">❤️ ${g.cheer.heart}</span></div>`;
      return `${head}<span class="badge mint">${esc(g.cat || '')}</span><div class="charades-word">${esc(g.word || '')}</div>
        <div class="charades-meta"><span class="charades-score">✅ 정답 ${g.score.correct}</span><span class="charades-score">⏭ 패스 ${g.score.pass}</span><span class="charades-score gold-text">⏰ <span id="dyn-remain">--</span>초</span></div>
        <div class="timerbar" style="max-width:820px"><i id="dyn-progress" style="width:100%"></i></div>${cheer}`;
    }
    if (g.phase === 'result') return `${head}<div style="font-size:clamp(40px,5vw,84px);font-weight:900">⏰ 종료!</div><div class="charades-meta"><span class="charades-score mint-text">✅ 정답 ${g.score.correct}개</span><span class="charades-score coral-text">⏭ 패스 ${g.score.pass}개</span></div><p class="stage-sub">참가자 응원: 👏 ${g.cheer.clap} · 🔥 ${g.cheer.fire} · 😂 ${g.cheer.laugh} · ❤️ ${g.cheer.heart}</p>`;
    return `${head}<div class="prompt-emoji">🤸</div><p class="stage-sub">팀 대표가 화면의 제시어를 <b class="gold-text">몸으로 설명</b>! 진행자가 [정답]·[패스]를 누르면 다음 제시어로 넘어갑니다. 참가자 폰에는 <b class="mint-text">응원 버튼</b>(👏🔥😂❤️)이 켜져요. 제한시간 60초!</p>`;
  }

  function stageSecret(g) {
    const head = `<div class="stage-head"><span class="stage-icon">🤫</span><span class="stage-title">금기어 · 비밀 미션 카드</span></div>`;
    if (g.phase === 'active') {
      const chips = state.participants.map(p => `<div class="secret-chip ${g.checked[p.id] ? 'done' : ''}">${g.checked[p.id] ? '✅' : '⏳'} ${esc(p.name)}</div>`).join('');
      return `${head}<div class="stage-sub">🤫 각자 폰에 <b class="gold-text">서로 다른 비밀 미션</b>이 배정됐어요 — 본인만 볼 수 있어요!</div>
        <div class="giant gold-text">${g.checkedCount} / ${g.total} 확인 완료</div>
        <div class="secret-grid">${chips}</div>
        <p class="stage-sub" style="margin-top:8px">모두 확인했으면 [전체 공개]로 어떤 미션이었는지 함께 볼 수 있어요!</p>`;
    }
    if (g.phase === 'result' && g.summary) {
      const cards = g.summary.map(s => `<div class="secret-sum-card"><b>${esc(s.name)} · ${esc(s.type)} ${esc(s.emoji)}</b>${esc(s.text)}</div>`).join('');
      return `${head}<div class="stage-sub">👁 전체 공개! 이제 다 같이 확인해요</div><div class="secret-summary">${cards}</div>`;
    }
    return `${head}<div class="prompt-emoji">🤫</div><p class="stage-sub">버튼을 누르면 접속한 참가자마다 <b class="gold-text">서로 다른 비밀 미션·금기어 카드</b>가 자동 배정됩니다. 카드는 <b class="mint-text">본인 폰에서만</b> 확인되고, 진행자 화면에는 누가 확인했는지만 보여요. (미션 30장)</p>`;
  }

  function stageTelepathy(g) {
    const head = `<div class="stage-head"><span class="stage-icon">🧠</span><span class="stage-title">텔레파시 숫자 일치 게임</span><span class="badge">${g.round}라운드</span></div>`;
    if (g.phase === 'pick') {
      const done = g.pickedCount;
      return `${head}<div style="font-size:clamp(70px,8vw,130px);font-weight:900;color:var(--gold);line-height:1.05">${done} / ${g.total}</div>
        <p class="stage-sub">모두가 <b class="gold-text">1~10</b> 중 숫자를 몰래 고르는 중… 아직인 사람 ${Math.max(0, g.total - done)}명</p>
        <div class="timerbar" style="max-width:820px"><i style="width:${g.total ? Math.round(done / g.total * 100) : 0}%"></i></div>
        <p class="stage-sub" style="margin-top:8px">모두 고르면 <b class="gold-text">[동시 공개]</b>! 최다 득표 숫자를 고른 사람 <b class="mint-text">+5점</b>, 전원 일치하면 <b class="gold-text">+10점</b>!</p>`;
    }
    if (g.phase === 'result' && g.counts) {
      const max = Math.max(1, ...Object.values(g.counts));
      const cols = Object.keys(g.counts).map(k => {
        const c = g.counts[k];
        const isTop = g.top && g.top.includes(Number(k));
        return `<div class="tele-col ${isTop ? 'top' : ''}"><span class="tc">${c ? c : ''}</span><div class="tb" style="height:${Math.max(4, Math.round(c / max * 130))}px"></div><span class="tn">${k}</span></div>`;
      }).join('');
      const picks = (g.picks || []).slice().sort((a, b) => a.num - b.num).map(p => `<span class="pill">${esc(p.name)}: ${p.num}</span>`).join('');
      return `${head}<div class="giant ${g.allSame ? 'gold-text' : 'mint-text'}">${g.allSame ? '🎉 텔레파시 성공! 모두 ' + g.top[0] : '💡 최다 선택: ' + g.top.join(', ')}</div>
        <div class="tele-bars">${cols}</div>
        <div class="pill-list" style="margin-top:10px">${picks}</div>`;
    }
    return `${head}<div class="prompt-emoji">🧠</div><p class="stage-sub">모든 폰이 <b class="gold-text">1~10</b> 중에서 동시에 숫자를 고르면 한꺼번에 공개! 가장 많은 사람이 고른 숫자를 고르면 <b class="mint-text">+5점</b>, 전원이 같은 숫자를 고르면 <b class="gold-text">+10점</b>!</p>`;
  }

  function stageTeambuild(g) {
    const head = `<div class="stage-head"><span class="stage-icon">🎲</span><span class="stage-title">랜덤 팀 빌딩 & 벌칙·미션 주사위</span>${state.teams.length ? `<span class="badge">${state.teams.length}팀</span>` : ''}</div>`;
    let teamsHtml = '';
    if (state.teams.length) {
      teamsHtml = `<div class="team-cols">${state.teams.map(t => {
        const members = state.participants.filter(p => p.teamId === t.id).map(p => p.name);
        return `<div class="team-col" style="border-top-color:${t.color}"><h4 style="color:${t.color}">${esc(t.name)}</h4><div class="members">${members.map(esc).join('<br>') || '—'}</div><div class="n">${members.length}명</div></div>`;
      }).join('')}</div>`;
    }
    let diceHtml;
    const d = g.dice;
    if (d) {
      const kindLabel = d.kind === 'penalty' ? '🪑 벌칙 주사위' : d.kind === 'mission' ? '🎯 미션 주사위' : '🥂 건배사 주사위';
      const fresh = (serverNow() - d.at) < 1500;
      diceHtml = `<div class="dice-box"><span class="badge">${kindLabel}</span><div class="dice-face ${fresh ? 'rolling' : ''}" id="dyn-dice-face">🎲</div><div class="dice-result ${fresh ? 'hidden' : ''}" id="dyn-dice-result">${esc(d.item)}</div></div>`;
    } else {
      diceHtml = `<div class="dice-box"><div class="dice-face" style="opacity:0.4">🎲</div><p class="stage-sub">아래에서 <b class="gold-text">벌칙·미션·건배사 주사위</b>를 굴려 보세요!</p></div>`;
    }
    let guide = '';
    if (!state.teams.length) guide = `<p class="stage-sub">접속한 실제 참가자 <b class="mint-text">${conn().length}명</b>을 원하는 팀 수로 <b class="gold-text">1초 만에 자동 배정</b>! 각자 폰에 자기 팀이 크게 표시돼요.</p>`;
    else if (g.phase === 'teams') guide = `<p class="stage-sub">🎉 팀 배정 완료! 각자 폰에서 자기 팀을 확인하세요.</p>`;
    return `${head}${guide}${teamsHtml}${diceHtml}`;
  }

  /* =================================================================
   *  🏅 올림픽 연타 5종 스테이지
   * ================================================================= */
  const OLYMPIC_UI = {
    olympic_100m: {
      icon: '🏃', title: '올림픽 100m 달리기', unit: 'm',
      countdown: '3 · 2 · 1 후 모두의 트랙이 열립니다! 왼발·오른발 교대 연타!',
      runningNote: '🏃 육상 트랙 100m — 왼발·오른발 교대 연타! 같은 발 연속은 0.5배 · 먼저 100m를 넘으면 바로 시상식!',
      idle: '하객 모두 [왼발]·[오른발]을 번갈아 연타! 같은 발을 연속으로 누르면 0.5배로 느려지고, 번갈아 누르면 전속력(2m)으로 달려요. 먼저 100m 결승선을 통과하거나 제한시간이 끝나면 🥇🥈🥉 시상식이 열립니다.'
    },
    olympic_swim: {
      icon: '🏊', title: '자유형 50m 수영', unit: 'm',
      countdown: '3 · 2 · 1 후 입수! 왼팔·오른팔 교대 스트로크!',
      runningNote: '🏊 자유형 50m — 왼팔·오른팔 교대 스트로크! 같은 팔 연속은 0.5배 · 먼저 50m를 터치하면 바로 시상식!',
      idle: '하객 모두 [왼팔]·[오른팔]을 번갈아 연타! 같은 팔을 연속으로 누르면 0.5배로 느려지고, 번갈아 누르면 전속력(1m)으로 헤엄쳐요. 먼저 50m를 터치하거나 제한시간이 끝나면 🥇🥈🥉 시상식!'
    },
    olympic_weight: {
      icon: '🏋️', title: '역도 들어올리기', unit: 'kg',
      countdown: '3 · 2 · 1 후 바벨을 들어올리세요!',
      runningNote: '🏋️ 바벨 연타 1회 = 4kg · 60kg 🥉 → 100kg 🥈 → 140kg 🥇 → 180kg 🔥신기록!',
      idle: '하객 모두 화면의 바벨 버튼을 고속 연타! 터치 1회마다 4kg씩 무게가 올라가고 게이지가 차오릅니다. 60kg 🥉 → 100kg 🥈 → 140kg 🥇 → 180kg 신기록을 넘기면 단계별 축하 연출!'
    },
    olympic_cycle: {
      icon: '🚴', title: '사이클 스프린트', unit: 'm',
      countdown: '3 · 2 · 1 후 출발! 페달을 계속 밟으세요!',
      runningNote: '🚴 페달 연타 템포로 속도(km/h) 상승 · 48km/h 이상 부스트 ⚡ · 손을 멈추면 감속!',
      idle: '하객 모두 [페달] 버튼을 연타! 연타가 이어지면 속도가 붙어 부스트가 켜지고, 손을 멈추면 초당 40km/h씩 줄어듭니다. 최고 72km/h로 가장 멀리 달린 사람이 금메달!'
    },
    olympic_rowing: {
      icon: '🚣', title: '조정 보트 레이스', unit: 'm',
      countdown: '3 · 2 · 1 후 출발! 팀원 모두 함께 노를 저으세요!',
      runningNote: '🚣 노 젓기 연타! 팀전 모드는 팀원 평균 연타로 보트가 전진해요(인원이 달라도 공정!).',
      idle: '팀이 나뉜 방에서는 팀별 보트가 팀원들의 노 젓기 평균(총합÷인원)으로 전진하는 팀 대항 레이스! 팀이 없는 방에서는 개인 보트 TOP 8로 자동 전환됩니다. (노 젓기 1회 = 2m, 0회는 제외)'
    }
  };
  const isOlympicType = t => Object.prototype.hasOwnProperty.call(OLYMPIC_UI, t);

  function olyValueText(t, r) {
    if (t === 'olympic_weight') return `${Math.round(r.kg || 0)}kg`;
    if (t === 'olympic_cycle') return `${(r.dist || 0).toFixed(1)}m · 최고 ${r.kmh || r.topKmh || 0}km/h`;
    if (t === 'olympic_rowing' && r.avg != null) return `평균 ${r.avg}회 · ${(r.dist || 0).toFixed(1)}m`;
    return `${(r.dist || 0).toFixed(1)}m`;
  }

  function olyLaneHTML(t, g, r, i) {
    const rk = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : (i + 1) + '위';
    const team = state.teams.find(x => x.id === r.teamId);
    const color = r.color || (team && team.color);
    const dot = color ? `<span class="ol-dot" style="background:${color}"></span>` : '';
    let track, val;
    if (t === 'olympic_weight') {
      const kg = Math.round(r.kg || 0);
      track = `<div class="ol-track weight"><div class="ol-fill" style="width:${Math.min(100, Math.round(kg / 200 * 100))}%"></div><div class="ol-ticks"></div></div>`;
      val = `${kg}kg<small>${r.taps}회 터치</small>`;
    } else if (t === 'olympic_cycle') {
      const pct = Math.max(2, Math.min(96, Math.round((r.dist || 0) / 160 * 100)));
      const boost = (r.kmh || 0) >= 48;
      track = `<div class="ol-track road"><span class="ol-runner" style="left:${pct}%">🚴</span></div>`;
      val = `${(r.dist || 0).toFixed(1)}m<small class="${boost ? 'ol-boost' : ''}">${r.kmh || 0} km/h${boost ? ' ⚡' : ''}</small>`;
    } else if (t === 'olympic_rowing') {
      const pct = Math.max(2, Math.min(96, Math.round((r.dist || 0) / 80 * 100)));
      track = `<div class="ol-track pool"><span class="ol-runner" style="left:${pct}%">🚣</span></div>`;
      val = g.mode === 'team'
        ? `${(r.dist || 0).toFixed(1)}m<small>총 ${r.total}회 · 평균 ${r.avg}회 · ${r.members}명</small>`
        : `${(r.dist || 0).toFixed(1)}m<small>${r.taps}회 노 젓기</small>`;
    } else {
      const finish = g.finish || (t === 'olympic_swim' ? 50 : 100);
      const pct = Math.max(2, Math.min(96, Math.round((r.dist || 0) / finish * 100)));
      const swim = t === 'olympic_swim';
      track = `<div class="ol-track ${swim ? 'pool' : 'track'}"><div class="ol-ticks"></div><div class="ol-flag"></div><span class="ol-runner" style="left:${pct}%">${swim ? '🏊' : '🏃'}</span></div>`;
      val = `${(r.dist || 0).toFixed(1)}/${finish}m<small>${r.taps}터치</small>`;
    }
    return `<div class="oly-lane ${i === 0 ? 'top1' : ''}"><span class="ol-rank">${rk}</span><span class="ol-name">${dot}${esc(r.name)}</span>${track}<span class="ol-val">${val}</span></div>`;
  }

  function olyPodiumHTML(t, res) {
    const aw = res.awards || [];
    const order = [[1, 'silver', '🥈'], [0, 'gold', '🥇'], [2, 'bronze', '🥉']];
    return `<div class="oly-podium">` + order.map(([idx, cls, medal]) => {
      const a = aw[idx];
      if (!a) return `<div class="oly-step ${cls} empty"><div class="op-medal">${medal}</div><div class="op-name">—</div></div>`;
      return `<div class="oly-step ${cls}"><div class="op-medal">${medal}</div><div class="op-name">${esc(a.name)}</div><div class="op-val">${olyValueText(t, a)}</div><div class="op-pts">+${a.pts}점</div></div>`;
    }).join('') + `</div>`;
  }

  function stageOlympic(g) {
    const t = g.type;
    const M = OLYMPIC_UI[t];
    const modeBadge = t === 'olympic_rowing'
      ? `<span class="badge ${g.mode === 'team' ? 'mint' : ''}">${g.mode === 'team' ? '🚣 팀전 모드' : '🚣 개인전 모드'}</span>`
      : '';
    const head = `<div class="stage-head"><span class="stage-icon">${M.icon}</span><span class="stage-title">${M.title}</span><span class="badge">${g.round}회차</span>${modeBadge}</div>`;

    if (g.phase === 'countdown') {
      return `${head}<div class="stage-sub">${M.countdown}</div><div class="countdown-huge" id="dyn-cd">3</div><p class="stage-sub">${Math.round((g.durationMs || 10000) / 1000)}초 레이스 · 준비!</p>`;
    }
    if (g.phase === 'running') {
      const rows = g.live || [];
      const lanes = rows.length
        ? rows.map((r, i) => olyLaneHTML(t, g, r, i)).join('')
        : `<div class="muted" style="padding:14px">${t === 'olympic_rowing' ? '아직 노 젓기가 없어요! 모두 폰을 연타 중…' : '아직 터치가 없어요! 모두 폰을 연타 중…'}</div>`;
      return `${head}<div class="oly-lanes">${lanes}</div>
        <div class="stage-sub">${M.runningNote}</div>
        <div class="timerbar" style="max-width:900px"><i id="dyn-progress" style="width:100%"></i></div>
        <p class="stage-sub">남은 시간 <b class="gold-text" id="dyn-remain">--</b></p>`;
    }
    if (g.phase === 'result' && g.results) {
      const res = g.results;
      const rows = (res.top10 || []).slice(0, 10).map(r => {
        const rk = r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank + '위';
        const team = state.teams.find(x => x.id === r.teamId);
        const dot = res.mode === 'team' && r.color ? `<span class="ol-dot" style="background:${r.color}"></span>` : '';
        return `<div class="rank-row ${r.rank <= 3 ? 'top' + r.rank : ''}"><span class="rk">${rk}</span><span class="nm">${dot}${esc(r.name)}${res.mode !== 'team' && team ? ` <small class="muted">${esc(team.name)}</small>` : ''}</span><span class="val">${olyValueText(t, r)}</span></div>`;
      }).join('');
      const extra = res.mode === 'team' && res.playerTop && res.playerTop.length
        ? `<div class="pill-list" style="margin-top:8px"><span class="badge mint">개인 기여 TOP</span>${res.playerTop.slice(0, 5).map(x => `<span class="pill">${esc(x.name)}${x.teamName ? ' (' + esc(x.teamName) + ')' : ''} · ${x.taps}회</span>`).join('')}</div>`
        : '';
      return `${head}<div class="stage-sub">${res.mode === 'team' ? '🚣 팀 보트 결과 — 팀원 평균 연타로 순위를 매겼어요! (1~3위 팀 +20 / +15 / +10점)' : '🏁 시상대 — 거리·무게 순 1~3위 +20 / +15 / +10점'}</div>${olyPodiumHTML(t, res)}<div class="ranking">${rows || '<div class="muted">기록이 없어요</div>'}</div>${extra}`;
    }
    return `${head}<div class="prompt-emoji">${M.icon}</div><p class="stage-sub">${M.idle}</p>
      <div class="pill-list"><span class="pill">제한시간 8·10·15초</span><span class="pill">🥇 +20점</span><span class="pill">🥈 +15점</span><span class="pill">🥉 +10점</span>${t === 'olympic_rowing' ? '<span class="pill">팀 있으면 자동 팀전 모드</span><span class="pill">팀 없으면 개인 보트 TOP 8</span>' : '<span class="pill">0회 기록은 제외</span>'}</div>`;
  }

  /* =================================================================
   *  컨트롤(하단 조작 바) HTML
   * ================================================================= */
  function btn(label, action, cls, payload, disabled) {
    const p = payload ? ` data-payload="${esc(JSON.stringify(payload))}"` : '';
    return `<button class="btn ${cls || ''}" data-action="${action}"${p} ${disabled ? 'disabled' : ''}>${label}</button>`;
  }
  function opt(v, label, selected) { return `<option value="${v}" ${selected ? 'selected' : ''}>${label}</option>`; }

  function controlsHTML(g) {
    const t = g.type || 'lobby';
    const p = g.phase || 'idle';
    switch (t) {
      case 'lucky':
        return `<label class="clabel">당첨 인원</label>
          <select id="ctl-lucky-count" class="select" data-change="lucky:setCount">${[1, 2, 3, 5, 10].map(n => opt(n, n + '명', Number(g.winnerCount) === n)).join('')}</select>
          ${btn('🎰 뽑기!', 'lucky:draw', 'btn-gold btn-lg', null, g.drawing)}
          ${btn('🎉 축하 폭죽', 'ui:celebrate', 'btn-ghost')}
          ${btn('↺ 초기화', 'lucky:reset', 'btn-ghost')}`;
      case 'roulette':
        return `<label class="clabel">템플릿</label>
          <select id="ctl-roulette-tpl" class="select" data-change="roulette:template">${Object.keys(PRESET_LABELS).map(k => opt(k, '템플릿: ' + PRESET_LABELS[k], false)).join('')}</select>
          ${btn('🎡 룰렛 돌리기', 'roulette:spin', 'btn-gold btn-lg', null, g.spinning)}
          ${btn('📝 항목 편집 · 수량', 'ui:content-edit', 'btn-ghost', { game: 'roulette' })}
          ${btn('↺ 초기화', 'roulette:reset', 'btn-ghost')}`;
      case 'cards':
        return `${btn('🔄 다시 섞기', 'cards:deal', 'btn-gold btn-lg')}
          ${btn('📝 카드 수량', 'ui:content-edit', 'btn-ghost', { game: 'cards' })}
          ${btn('↺ 초기화', 'cards:reset', 'btn-ghost')}
          ${btn('🎉 축하 폭죽', 'ui:celebrate', 'btn-ghost')}`;
      case 'speedtap':
        return `<label class="clabel">제한시간</label>
          <select id="ctl-speedtap-dur" class="select">${[5, 10, 15].map(n => opt(n, n + '초', n === 10)).join('')}</select>
          ${btn('⚡ 시작', 'speedtap:start', 'btn-gold btn-lg', null, p === 'countdown' || p === 'tapping')}
          ${btn('↺ 초기화', 'speedtap:reset', 'btn-ghost')}`;
      case 'traffic':
        return `${btn('🚦 시작', 'traffic:start', 'btn-gold btn-lg', null, p === 'waiting' || p === 'go')}
          ${btn('↺ 초기화', 'traffic:reset', 'btn-ghost')}`;
      case 'bomb':
        return `${btn('💣 시작', 'bomb:start', 'btn-gold btn-lg', null, p === 'active')}
          ${btn('🎉 축하 폭죽', 'ui:celebrate', 'btn-ghost')}
          ${btn('↺ 초기화', 'bomb:reset', 'btn-ghost')}`;
      case 'timer':
        return `<label class="clabel">목표 시간</label>
          <select id="ctl-timer-target" class="select" data-change="timer:setTarget" ${(p === 'countdown' || p === 'running') ? 'disabled' : ''}>${[5, 7, 10, 15].map(n => opt(n, n + '초', Number(g.targetSec) === n)).join('')}</select>
          ${btn('▶ 시작', 'timer:start', 'btn-gold btn-lg', null, p === 'countdown' || p === 'running')}
          ${btn('↺ 초기화', 'timer:reset', 'btn-ghost')}`;
      case 'ox': {
        let btns = '';
        if (p === 'question') btns += btn('⏹ 정답 공개', 'ox:reveal', 'btn-coral btn-lg');
        else if (p === 'result') btns += btn('다음 문제 ▶', 'ox:next', 'btn-gold btn-lg');
        else btns += btn('▶ 문제 시작', 'ox:start', 'btn-gold btn-lg');
        return `<label class="clabel">제한시간</label>
          <select id="ctl-ox-time" class="select">${[10, 15, 20].map(n => opt(n, n + '초', n === 15)).join('')}</select>
          ${btns}
          ${btn('📝 문항 편집 · 수량', 'ui:content-edit', 'btn-ghost', { game: 'ox' })}
          ${btn('↺ 처음부터', 'ox:reset', 'btn-ghost')}`;
      }
      case 'choseong':
      case 'emoji': {
        let btns = '';
        if (p === 'question') {
          btns += btn(`💡 힌트 공개 (${g.hintsShown}/${g.hintsTotal})`, 'text:hint', 'btn-mint btn-lg', null, g.hintsShown >= g.hintsTotal);
          btns += btn('⏹ 정답 공개', 'text:reveal', 'btn-coral btn-lg');
          btns += btn('다음 문제 ▶', 'text:next', 'btn-gold btn-lg');
        } else if (p === 'result') {
          btns += btn('다음 문제 ▶', 'text:next', 'btn-gold btn-lg');
        } else {
          btns += btn('▶ 문제 시작', 'text:start', 'btn-gold btn-lg');
        }
        return `${btns}${btn('📝 문항 편집 · 수량', 'ui:content-edit', 'btn-ghost', { game: t })}${btn('↺ 처음부터', 'text:reset', 'btn-ghost')}`;
      }
      case 'balance': {
        let btns = '';
        if (p === 'question') btns += btn('⏹ 결과 공개', 'balance:reveal', 'btn-coral btn-lg');
        else if (p === 'result') btns += btn('다음 문제 ▶', 'balance:next', 'btn-gold btn-lg');
        else btns += btn('▶ 문제 시작', 'balance:start', 'btn-gold btn-lg');
        return `${btns}${btn('📝 문항 편집 · 수량', 'ui:content-edit', 'btn-ghost', { game: 'balance' })}${btn('↺ 처음부터', 'balance:reset', 'btn-ghost')}`;
      }
      case 'charades':
        if (p === 'running') {
          return `${btn('✅ 정답 → 다음', 'charades:correct', 'btn-mint btn-lg')}
            ${btn('⏭ 패스 → 다음', 'charades:pass', 'btn-ghost btn-lg')}
            ${btn('⏹ 종료', 'charades:end', 'btn-coral')}`;
        }
        return `<label class="clabel">제한시간</label>
          <select id="ctl-charades-dur" class="select">${[30, 60, 90].map(n => opt(n, n + '초', n === 60)).join('')}</select>
          ${btn('▶ 시작', 'charades:start', 'btn-gold btn-lg')}
          ${btn('📝 제시어 편집 · 수량', 'ui:content-edit', 'btn-ghost', { game: 'charades' })}
          ${btn('↺ 초기화', 'charades:reset', 'btn-ghost')}`;
      case 'secret':
        if (p === 'active') return `${btn('👁 전체 공개', 'secret:revealAll', 'btn-coral btn-lg')}${btn('🔄 다시 배정', 'secret:assign', 'btn-ghost')}${btn('↺ 초기화', 'secret:reset', 'btn-ghost')}`;
        return `${btn('🤫 비밀 미션 배정', 'secret:assign', 'btn-gold btn-lg')}${btn('📝 미션 카드 편집 · 수량', 'ui:content-edit', 'btn-ghost', { game: 'secret' })}${btn('↺ 초기화', 'secret:reset', 'btn-ghost')}`;
      case 'telepathy':
        if (p === 'pick') return `${btn('🎯 동시 공개', 'telepathy:reveal', 'btn-gold btn-lg')}${btn('↺ 초기화', 'telepathy:reset', 'btn-ghost')}`;
        return `${btn('▶ 라운드 시작', 'telepathy:start', 'btn-gold btn-lg')}${btn('↺ 초기화', 'telepathy:reset', 'btn-ghost')}`;
      case 'teambuild':
        return `<label class="clabel">팀 수</label>
          <select id="ctl-team-count" class="select">${[2, 3, 4, 5, 6, 7, 8].map(n => opt(n, n + '팀', n === (state.teams.length || 4))).join('')}</select>
          ${btn('🎲 팀 나누기', 'teambuild:shuffle', 'btn-mint btn-lg')}
          ${btn('🪑 벌칙 주사위', 'teambuild:roll', 'btn-coral', { dice: 'penalty' })}
          ${btn('🎯 미션 주사위', 'teambuild:roll', 'btn-gold', { dice: 'mission' })}
          ${btn('🥂 건배사 주사위', 'teambuild:roll', 'btn-mint', { dice: 'cheers' })}
          ${btn('📝 주사위 문항 편집', 'ui:content-edit', 'btn-ghost', { game: 'dice' })}
          ${btn('↺ 초기화', 'teambuild:reset', 'btn-ghost')}`;
      case 'olympic_100m':
      case 'olympic_swim':
      case 'olympic_weight':
      case 'olympic_cycle':
      case 'olympic_rowing': {
        const dur = Math.round((g.durationMs || 10000) / 1000);
        return `<label class="clabel">제한시간</label>
          <select id="ctl-olympic-dur" class="select" ${p === 'countdown' || p === 'running' ? 'disabled' : ''}>${[8, 10, 15].map(n => opt(n, n + '초', n === dur)).join('')}</select>
          ${btn('🏁 시작', 'olympic:start', 'btn-gold btn-lg', null, p === 'countdown' || p === 'running')}
          ${btn('↺ 초기화', 'olympic:reset', 'btn-ghost')}`;
      }
      default:
        return `<span class="clabel">아래 20개 게임 버튼 중 하나를 누르면 모든 참가자 폰이 즉시 그 게임으로 바뀝니다 · 참가자가 모이면 시작하세요!</span>${btn('📝 문항 편집 · 수량', 'ui:content-edit', 'btn-gold', { game: null })}${btn('🎉 축하 폭죽', 'ui:celebrate', 'btn-ghost')}`;
    }
  }

  /* =================================================================
   *  룰렛 캔버스 그리기
   * ================================================================= */
  function drawWheel(canvas, items, angleDeg) {
    const ctx = canvas.getContext('2d');
    const S = canvas.width;
    const cx = S / 2, cy = S / 2, R = S / 2 - 16;
    ctx.clearRect(0, 0, S, S);
    const n = Math.max(1, items.length);
    const seg = (Math.PI * 2) / n;
    const base = -Math.PI / 2 + (angleDeg * Math.PI) / 180;
    const palette = [['#F5C451', '#1c1503'], ['#2b3558', '#F4F6FF'], ['#FF5E7E', '#2a0810'], ['#2CE5B5', '#04231b']];
    for (let i = 0; i < n; i++) {
      const a0 = base + i * seg;
      const a1 = a0 + seg;
      const pal = palette[i % palette.length];
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R, a0, a1);
      ctx.closePath();
      ctx.fillStyle = pal[0];
      ctx.fill();
      ctx.strokeStyle = 'rgba(15,19,34,0.65)';
      ctx.lineWidth = 4;
      ctx.stroke();
      // 라벨
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a0 + seg / 2);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pal[1];
      const fs = Math.max(18, Math.min(36, Math.round(520 / n)));
      ctx.font = `900 ${fs}px 'Pretendard','Apple SD Gothic Neo','Malgun Gothic',sans-serif`;
      let label = String(items[i]);
      if (label.length > 13) label = label.slice(0, 12) + '…';
      ctx.fillText(label, R - 24, 0);
      ctx.restore();
    }
    // 중앙 원
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.16, 0, Math.PI * 2);
    ctx.fillStyle = '#0F1322';
    ctx.fill();
    ctx.strokeStyle = '#F5C451';
    ctx.lineWidth = 8;
    ctx.stroke();
    ctx.fillStyle = '#F5C451';
    ctx.font = `900 ${Math.round(S * 0.06)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🎡', cx, cy + 2);
    // 상단 포인터
    ctx.beginPath();
    ctx.moveTo(cx, 10);
    ctx.lineTo(cx - 26, 62);
    ctx.lineTo(cx + 26, 62);
    ctx.closePath();
    ctx.fillStyle = '#FF5E7E';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  /* =================================================================
   *  실시간 동적 업데이트 (rAF)
   * ================================================================= */
  function updateDynamic(now) {
    if (!state || !state.game) return;
    const g = state.game;
    if (g.type === 'teambuild' && g.dice) {
      const face = $('dyn-dice-face'), res = $('dyn-dice-result');
      if (face && res && now - g.dice.at >= 1500) {
        face.classList.remove('rolling');
        res.classList.remove('hidden');
      }
    }
    if (g.type === 'speedtap' && g.phase === 'countdown') {
      const el = $('dyn-cd'); if (el) el.textContent = Math.max(1, Math.ceil((g.startsAt - now) / 1000));
    }
    if (g.type === 'speedtap' && g.phase === 'tapping') {
      const rem = Math.max(0, g.endsAt - now);
      const el = $('dyn-remain'); if (el) el.textContent = (rem / 1000).toFixed(1) + '초';
      const pb = $('dyn-progress'); if (pb) pb.style.width = Math.round(rem / g.durationMs * 100) + '%';
    }
    if (g.type === 'ox' && g.phase === 'question') {
      const rem = Math.max(0, g.endAt - now);
      const el = $('dyn-remain'); if (el) el.textContent = (rem / 1000).toFixed(1) + '초';
      const pb = $('dyn-progress'); if (pb) pb.style.width = Math.round(rem / (g.timeSec * 1000) * 100) + '%';
    }
    if (g.type === 'timer' && g.phase === 'countdown') {
      const el = $('dyn-cd'); if (el) el.textContent = Math.max(1, Math.ceil((g.goAt - now) / 1000));
    }
    if (g.type === 'charades' && g.phase === 'running') {
      const rem = Math.max(0, g.endsAt - now);
      const el = $('dyn-remain'); if (el) el.textContent = Math.ceil(rem / 1000);
      const pb = $('dyn-progress'); if (pb) pb.style.width = Math.round(rem / (g.durationSec * 1000) * 100) + '%';
    }
    if (isOlympicType(g.type)) {
      if (g.phase === 'countdown') {
        const el = $('dyn-cd'); if (el) el.textContent = Math.max(1, Math.ceil((g.startsAt - now) / 1000));
      }
      if (g.phase === 'running') {
        const rem = Math.max(0, g.endsAt - now);
        const el = $('dyn-remain'); if (el) el.textContent = (rem / 1000).toFixed(1) + '초';
        const pb = $('dyn-progress'); if (pb) pb.style.width = Math.round(rem / (g.durationMs || 10000) * 100) + '%';
      }
    }
    if (g.type === 'lucky' && g.phase === 'drawing') {
      if (now - luckyRollAt > 70) {
        luckyRollAt = now;
        const slots = document.querySelectorAll('#lucky-roll [data-slot]');
        const pool = conn().map(p => p.name);
        if (pool.length) slots.forEach(el => { el.textContent = pool[Math.floor(Math.random() * pool.length)]; });
      }
    }
    if (g.type === 'roulette') {
      const c = $('roulette-canvas');
      if (c) {
        let angle = 0;
        if (g.spinning) {
          const t = Math.max(0, Math.min(1, (now - g.spinStartAt) / Math.max(1, g.spinEndAt - g.spinStartAt)));
          const e = 1 - Math.pow(1 - t, 3);
          angle = g.fromAngle + (g.targetAngle - g.fromAngle) * e;
        } else if (g.phase === 'result') angle = g.targetAngle;
        drawWheel(c, g.items, angle);
      }
    }
  }

  function frame() {
    try { updateDynamic(serverNow()); } catch (e) { /* ignore */ }
    requestAnimationFrame(frame);
  }

  /* =================================================================
   *  부팅: 저장된 방 이어하기
   * ================================================================= */
  socket.on('connect', () => {
    const saved = readSaved();
    if (saved && saved.code && saved.pin && !room) {
      socket.emit('host:resume', { code: saved.code, pin: saved.pin }, res => {
        if (res && res.ok) applyRoomInfo(res, 'resume');
        else {
          try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
          if (res && res.code === 'BAD_PIN') $('setup-err').textContent = '저장된 방의 PIN이 바뀌었어요. 방 코드와 PIN을 직접 입력해 주세요.';
          if ($('resume-code') && saved.code) $('resume-code').value = saved.code;
        }
      });
    }
  });

  requestAnimationFrame(frame);
})();
