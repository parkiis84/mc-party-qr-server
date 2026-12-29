# -*- coding: utf-8 -*-
"""
MC 파티 스테이지 — 🏅 올림픽 연타 5종 Playwright(Chromium) E2E 검증
  · /host 하단 게임 바: 대기 + 20종 버튼 + '🏅 올림픽 연타 5종' 구분 라벨이 1440x900 화면 안에 잘림 없이 표시
  · 16~20번 5종을 실제 UI 버튼으로 전환·시작: 3·2·1 카운트다운 → 참가자 패드(왼발/오른발·왼팔/오른팔·바벨·페달·노 젓기)
    → 진행자 레인/게이지 실시간 표시
  · 100m 달리기: 교대 터치 2m / 같은 발 연속 1m(0.5배) → 진행 중 화면 캡처(downloads/qr_game_olympic_race.png)
    → 🥇🥈🥉 시상대 + 점수(+20/+15) 결과 확인
  · 조정 보트: 팀 없는 방 = '개인전 모드' → 팀을 나누면 '팀전 모드' 자동 전환 + 팀 시상대 확인
  · 스크린샷: downloads/qr_game_olympic_host.png · downloads/qr_game_olympic_race.png
  · JS 오류 0건
실행:  python3 test/olympic_browser_test.py
"""
import os
import sys
import time
import subprocess
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DL_DIR = os.environ.get('OLYMPIC_SHOT_DIR', os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads')))
SHOT_HOST = os.path.join(DL_DIR, 'qr_game_olympic_host.png')
SHOT_RACE = os.path.join(DL_DIR, 'qr_game_olympic_race.png')
PORT = int(os.environ.get('TEST_PORT', '3995'))
BASE = f'http://127.0.0.1:{PORT}'
os.makedirs(DL_DIR, exist_ok=True)

errors = []
checks = []


def attach(page, name):
    page.on('pageerror', lambda e: errors.append(f'[{name}] pageerror: {e}'))

    def on_console(m):
        if m.type == 'error' and 'favicon' not in m.text:
            errors.append(f'[{name}] console.error: {m.text}')
    page.on('console', on_console)


def ok(cond, msg):
    if not cond:
        raise AssertionError(msg)
    checks.append(msg)
    print('   ✓ ' + msg)


def wait_sel(page, sel, timeout=9000):
    page.wait_for_selector(sel, timeout=timeout)


def create_room(page):
    page.goto(BASE + '/host', wait_until='networkidle')
    page.fill('#setup-pin', '2580')
    page.click('#create-btn')
    wait_sel(page, '#host-app:not(.hidden)')
    page.wait_for_function("document.getElementById('room-code').textContent.trim().length === 4")
    return page.inner_text('#room-code').strip()


def new_player(browser, code, name):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
    p = ctx.new_page()
    attach(p, name)
    p.goto(BASE + '/?room=' + code, wait_until='networkidle')
    p.fill('#join-name', name)
    p.click('#join-btn')
    wait_sel(p, '#play-app:not(.hidden)')
    return p


def tap(page, selector, n=1, gap=0.03):
    for _ in range(n):
        page.dispatch_event(selector, 'pointerdown')
        time.sleep(gap)


def select_duration(host, sec):
    host.select_option('#ctl-olympic-dur', str(sec))
    time.sleep(0.12)


def start_race(host):
    host.click('[data-action="olympic:start"]')


def wait_running(host, player, pad_selector, timeout=9000):
    """카운트다운 → 진행 중(패드 표시)까지 대기. 카운트다운 화면도 함께 확인."""
    wait_sel(host, '#dyn-cd', timeout=4000)
    wait_sel(player, pad_selector, timeout=timeout)
    time.sleep(0.15)


def main():
    env = dict(os.environ)
    env['PORT'] = str(PORT)
    server = subprocess.Popen(['node', 'server.js'], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        ready = False
        for _ in range(80):
            try:
                with urllib.request.urlopen(BASE + '/api/health', timeout=1) as r:
                    if r.status == 200:
                        ready = True
                        break
            except Exception:
                time.sleep(0.15)
        if not ready:
            raise RuntimeError('server not ready')

        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)

            # ================= 진행자 화면 1440x900 =================
            hctx = browser.new_context(viewport={'width': 1440, 'height': 900})
            host = hctx.new_page()
            attach(host, 'host')
            code = create_room(host)
            ok(len(code) == 4, f'방 생성 → 4자리 코드 {code}')

            p1 = new_player(browser, code, '일송')
            p2 = new_player(browser, code, '영탁')
            host.wait_for_function("document.getElementById('p-count').textContent.indexOf('2명') >= 0", timeout=5000)
            ok(True, '참가자 2명 입구 → 진행자 화면 2명 표시')

            # ---------- 게임 바: 20종 + 🏅 올림픽 구분 영역 ----------
            bar = host.evaluate("""() => {
                const bar = document.getElementById('game-bar');
                const rect = bar.getBoundingClientRect();
                const games = Array.from(bar.querySelectorAll('.game-btn[data-game]:not([data-game="lobby"])')).map(b => {
                    const r = b.getBoundingClientRect();
                    return { key: b.dataset.game, w: Math.round(r.width), h: Math.round(r.height),
                             top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
                             badge: (b.querySelector('.mode-badge') || {}).textContent || '' };
                });
                const label = bar.querySelector('.game-group-label');
                const lr = label ? label.getBoundingClientRect() : null;
                const oly = Array.from(bar.querySelectorAll('.game-row-olympic .game-btn')).map(b => b.dataset.game);
                return {
                    barTop: Math.round(rect.top), barBottom: Math.round(rect.bottom), barH: Math.round(rect.height),
                    vh: window.innerHeight, vw: window.innerWidth, games, oly,
                    labelText: label ? label.innerText : '',
                    labelBox: lr ? { top: Math.round(lr.top), bottom: Math.round(lr.bottom), left: Math.round(lr.left), right: Math.round(lr.right) } : null,
                    overflowX: document.documentElement.scrollWidth - window.innerWidth
                };
            }""")
            ok(len(bar['games']) == 20, f"게임 바에 20종 버튼 존재 ({len(bar['games'])}개)")
            ok('올림픽 연타 5종' in bar['labelText'], f"올림픽 구분 라벨 표시: {bar['labelText'].splitlines()[0]!r}")
            ok(bar['oly'] == ['olympic_100m', 'olympic_swim', 'olympic_weight', 'olympic_cycle', 'olympic_rowing'],
               f"올림픽 구분 줄 버튼 순서 16~20번: {bar['oly']}")
            ok(bar['barBottom'] <= bar['vh'] and bar['barTop'] >= 0,
               f"게임 바 2줄이 화면 안에 표시 (bar {bar['barTop']}~{bar['barBottom']} / vh {bar['vh']}, 높이 {bar['barH']}px)")
            ok(all(g['w'] >= 44 and g['h'] >= 44 and g['bottom'] <= bar['vh'] + 1 and g['right'] <= bar['vw'] + 1 for g in bar['games']),
               f"20종 버튼 모두 잘리지 않고 표시 (최소 {min(g['w'] for g in bar['games'])}x{min(g['h'] for g in bar['games'])}px)")
            ok(bar['overflowX'] <= 1, f"1440x900 가로 넘침 없음 (overflow {bar['overflowX']}px)")
            ok(bar['labelBox'] and bar['labelBox']['right'] > bar['labelBox']['left'] and bar['labelBox']['bottom'] <= bar['vh'],
               '올림픽 구분 라벨 박스 표시')

            # ================= 16) 🏃 올림픽 100m 달리기 =================
            print('\n[16) 🏃 올림픽 100m 달리기]')
            host.click('[data-game="olympic_100m"]'); time.sleep(0.4)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('올림픽 100m 달리기') >= 0", timeout=4000)
            wait_sel(host, '[data-action="olympic:start"]')
            opts = host.evaluate("() => Array.from(document.querySelectorAll('#ctl-olympic-dur option')).map(o => o.value + ':' + o.selected)")
            ok(opts == ['8:false', '10:true', '15:false'], f'제한시간 선택 8·10·15초 (기본 10초): {opts}')
            ok(host.evaluate("() => document.querySelector('[data-game=\"olympic_100m\"]').classList.contains('active')"), '게임 바에서 100m 버튼 활성 표시')
            p1.wait_for_function("document.getElementById('play-main').innerText.indexOf('올림픽 100m 달리기') >= 0", timeout=4000)
            ok(True, '참가자 폰도 100m 준비 화면으로 즉시 전환')

            # 호스트 화면 스크린샷 (20종 버튼 + 올림픽 구분 라벨 + 100m 선택 상태)
            time.sleep(0.3)
            host.screenshot(path=SHOT_HOST)
            ok(os.path.exists(SHOT_HOST), f'진행자 화면(20종 버튼+올림픽 구분) 스크린샷 저장: {SHOT_HOST}')

            select_duration(host, 8)
            start_race(host)
            wait_sel(host, '#dyn-cd', timeout=4000)
            ok('3 · 2 · 1' in host.inner_text('#stage'), '시작 → 진행자 화면 3·2·1 카운트다운 표시')
            p1.wait_for_function("!!document.getElementById('pl-cd')", timeout=3000)
            ok(True, '참가자 폰에도 카운트다운 표시')
            wait_running(host, p1, '[data-oly="L"]', timeout=9000)
            ok(p1.is_visible('[data-oly="L"]') and p1.is_visible('[data-oly="R"]') and '왼발' in p1.inner_text('[data-oly="L"]') and '오른발' in p1.inner_text('[data-oly="R"]'),
               '참가자 패드: [왼발] · [오른발] 버튼 표시')
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('아직 터치가 없어요') >= 0", timeout=3000)
            ok(host.locator('#stage .oly-lane').count() == 0 and '아직 터치가 없어요' in host.inner_text('#stage'), '진행자 화면: 아직 터치 없음 안내')

            # 교대 2m / 같은 발 연속 1m(0.5배) 를 실제 UI 로 확인
            tap(p1, '[data-oly="L"]', 1); time.sleep(0.12)
            ok(p1.inner_text('#oly-dist').strip() == '2.0', f"L 첫 터치 → 2.0m (표시 {p1.inner_text('#oly-dist').strip()})")
            tap(p1, '[data-oly="R"]', 1); time.sleep(0.12)
            ok(p1.inner_text('#oly-dist').strip() == '4.0', 'R 교대 터치 → 4.0m (+2m)')
            tap(p1, '[data-oly="R"]', 1); time.sleep(0.12)
            ok(p1.inner_text('#oly-dist').strip() == '5.0', '같은 발(R) 연속 → 5.0m (+1m, 0.5배)')
            ok('같은 발 연속' in p1.inner_text('#oly-combo'), '연속 터치 시 \"같은 발 연속!\" 안내')
            # 다시 교대로 이어 달리기: 14쌍(L,R) = 28회 × 2m = +56m → 61.0m
            for i in range(14):
                tap(p1, '[data-oly="L"]', 1, gap=0.015)
                tap(p1, '[data-oly="R"]', 1, gap=0.015)
            time.sleep(0.35)
            ok(p1.inner_text('#oly-dist').strip() == '61.0', f"교대 28회 추가(×2m) → 61.0m (표시 {p1.inner_text('#oly-dist').strip()})")
            # p2 는 같은 발만 4회 → 5.0m
            tap(p2, '[data-oly="L"]', 4, gap=0.03)
            time.sleep(0.35)

            host.wait_for_function("() => { const el = document.querySelector('#stage .oly-lane.top1 .ol-val'); return el && parseFloat(el.textContent) >= 40; }", timeout=5000)
            ok(host.locator('#stage .oly-lane').count() == 2, '진행자 화면: 실시간 레인 2명 표시')
            top_lane = host.inner_text('#stage .oly-lane.top1')
            ok('일송' in top_lane and '/100m' in top_lane and '61' in top_lane, f'1위 레인: {top_lane.replace(chr(10), " ")[:60]}')
            ok(host.locator('#stage .oly-lane .ol-runner').count() == 2, '레인 위 러너 아이콘(🏃) 실시간 전진')
            ok(host.locator('#dyn-remain').count() == 1 and '초' in host.inner_text('#dyn-remain'), '남은 시간 표시')

            # 진행 중 진행자 화면 스크린샷
            host.screenshot(path=SHOT_RACE)
            ok(os.path.exists(SHOT_RACE), f'올림픽 레이스 진행 중 스크린샷 저장: {SHOT_RACE}')

            # 결과: 시상대
            wait_sel(host, '.oly-podium', timeout=15000)
            time.sleep(0.4)
            podium = host.evaluate("""() => Array.from(document.querySelectorAll('#stage .oly-step')).map(s => ({
                cls: s.className, name: (s.querySelector('.op-name') || {}).textContent || '',
                val: (s.querySelector('.op-val') || {}).textContent || '', pts: (s.querySelector('.op-pts') || {}).textContent || ''
            }))""")
            gold = [s for s in podium if 'gold' in s['cls']][0]
            silver = [s for s in podium if 'silver' in s['cls']][0]
            ok(gold['name'].strip() == '일송' and '61.0m' in gold['val'] and '+20점' in gold['pts'],
               f"시상대 금메달(🥇): {gold['name'].strip()} {gold['val']} {gold['pts']}")
            ok(silver['name'].strip() == '영탁' and '5.0m' in silver['val'] and '+15점' in silver['pts'],
               f"시상대 은메달(🥈): {silver['name'].strip()} {silver['val']} {silver['pts']}")
            ok(host.locator('#stage .rank-row').count() == 2 and '🏁 시상대' in host.inner_text('#stage'), '결과 랭킹 + 시상대 제목 표시')
            p1.wait_for_function("document.getElementById('play-main').innerText.indexOf('금메달') >= 0", timeout=4000)
            ok('금메달' in p1.inner_text('#play-main') and '+20점' in p1.inner_text('#play-main') and '61.0' in p1.inner_text('#play-main'),
               '참가자 폰: 내 기록 61.0m · 🥇 금메달! +20점 결과 표시')
            p1.wait_for_function("document.getElementById('me-score').textContent.indexOf('20점') >= 0", timeout=4000)
            ok('20점' in p1.inner_text('#me-score'), '참가자 헤더 점수에 +20점 반영')
            ok('은메달' in p2.inner_text('#play-main') and '+15점' in p2.inner_text('#play-main'), 'p2 폰: 은메달 +15점 표시')

            # ================= 17) 🏊 자유형 50m 수영 =================
            print('\n[17) 🏊 자유형 50m 수영]')
            host.click('[data-game="olympic_swim"]'); time.sleep(0.4)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('자유형 50m 수영') >= 0", timeout=4000)
            select_duration(host, 8)
            start_race(host)
            wait_running(host, p1, '[data-oly="L"]', timeout=9000)
            ok('왼팔' in p1.inner_text('[data-oly="L"]') and '오른팔' in p1.inner_text('[data-oly="R"]'), '참가자 패드: [왼팔] · [오른팔] 스트로크 버튼')
            for i in range(10):
                tap(p1, '[data-oly="L"]' if i % 2 == 0 else '[data-oly="R"]', 1, gap=0.02)
            time.sleep(0.35)
            ok(p1.inner_text('#oly-dist').strip() == '10.0', f"교대 스트로크 10회 → 10.0m / 50m (표시 {p1.inner_text('#oly-dist').strip()})")
            host.wait_for_function("() => { const el = document.querySelector('#stage .oly-lane.top1 .ol-val'); return el && parseFloat(el.textContent) >= 9; }", timeout=5000)
            ok(host.locator('#stage .ol-track.pool').count() >= 1 and '/50m' in host.inner_text('#stage .oly-lane.top1'),
               '진행자 화면: 파란 수영장 레인 + 10.0/50m 표시')

            # ================= 18) 🏋️ 역도 들어올리기 =================
            print('\n[18) 🏋️ 역도 들어올리기]')
            host.click('[data-game="olympic_weight"]'); time.sleep(0.4)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('역도 들어올리기') >= 0", timeout=4000)
            select_duration(host, 8)
            start_race(host)
            wait_running(host, p1, '[data-oly="T"]', timeout=9000)
            ok(p1.locator('#oly-milestones span').count() == 4 and '바벨' in p1.inner_text('[data-oly="T"]'), '참가자 패드: 바벨 연타 버튼 + 60·100·140·180kg 단계 표시')
            tap(p1, '[data-oly="T"]', 16, gap=0.02)
            time.sleep(0.2)
            ok(p1.inner_text('#oly-kg').strip() == '64', f"바벨 16연타 → 64kg (표시 {p1.inner_text('#oly-kg').strip()}kg)")
            ok(p1.inner_text('#oly-power-kg').strip() == '64kg', '패드 중앙에도 64kg 표시')
            on_chips = p1.evaluate("() => Array.from(document.querySelectorAll('#oly-milestones span.on')).map(s => s.dataset.ms)")
            ok(on_chips == ['60'], f'60kg 단계 칩 활성화: {on_chips}')
            host.wait_for_function("() => { const el = document.querySelector('#stage .oly-lane.top1 .ol-val'); return el && parseInt(el.textContent) >= 60; }", timeout=5000)
            ok(host.locator('#stage .oly-lane .ol-fill').count() >= 1 and 'kg' in host.inner_text('#stage .oly-lane.top1'), '진행자 화면: 바벨 게이지 + kg 랭킹')

            # ================= 19) 🚴 사이클 스프린트 =================
            print('\n[19) 🚴 사이클 스프린트]')
            host.click('[data-game="olympic_cycle"]'); time.sleep(0.4)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('사이클 스프린트') >= 0", timeout=4000)
            select_duration(host, 8)
            start_race(host)
            wait_running(host, p1, '#oly-cycle-pad', timeout=9000)
            ok('페달' in p1.inner_text('#oly-cycle-pad'), '참가자 패드: 페달 연타 버튼 표시')
            tap(p1, '#oly-cycle-pad', 6, gap=0.02)
            kmh_now = int(p1.inner_text('#oly-kmh-big').strip())
            ok(kmh_now >= 60, f"페달 6연타 → 최고 속도(72km/h 부근, 감속 반영) 표시: {kmh_now}km/h")
            ok('boost' in (p1.get_attribute('#oly-cycle-pad', 'class') or ''), '48km/h 이상 → 부스트 이펙트(boost) 켜짐')
            time.sleep(0.35)
            ok(float(p1.inner_text('#oly-dist')) > 1.0, f"속도에 따라 누적 거리 증가 ({p1.inner_text('#oly-dist').strip()}m)")
            host.wait_for_function("() => { const el = document.querySelector('#stage .oly-lane.top1 .ol-val'); return el && el.textContent.indexOf('km/h') >= 0; }", timeout=5000)
            ok(host.locator('#stage .ol-track.road').count() >= 1 and 'km/h' in host.inner_text('#stage .oly-lane.top1'), '진행자 화면: 트랙 위 사이클 + 실시간 km/h')

            # ================= 20) 🚣 조정 보트 — 개인전 모드(팀 없음) =================
            print('\n[20) 🚣 조정 보트 — 팀 없음 → 개인전 모드]')
            host.click('[data-game="olympic_rowing"]'); time.sleep(0.4)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('조정 보트 레이스') >= 0", timeout=4000)
            ok('개인전 모드' in host.inner_text('#stage .stage-head'), '팀 없는 방 → 자동 \'🚣 개인전 모드\' 배지')
            select_duration(host, 8)
            start_race(host)
            wait_running(host, p1, '[data-oly="T"]', timeout=9000)
            ok('개인전 모드' in host.inner_text('#stage .stage-head') and '노 젓기' in p1.inner_text('[data-oly="T"]'),
               '레이스 중에도 개인전 모드 배지 + 참가자 [노 젓기] 버튼')
            tap(p1, '[data-oly="T"]', 8, gap=0.02)
            time.sleep(0.35)
            ok(p1.inner_text('#oly-dist').strip() == '16.0' and p1.inner_text('#oly-taps').strip() == '8', f"개인 보트 8회 → 16.0m (표시 {p1.inner_text('#oly-dist').strip()}m)")
            host.wait_for_function("() => { const el = document.querySelector('#stage .oly-lane.top1 .ol-val'); return el && parseFloat(el.textContent) >= 15; }", timeout=5000)
            ok(host.locator('#stage .oly-lane').count() == 1 and '일송' in host.inner_text('#stage .oly-lane.top1'), '진행자 화면: 개인 보트 레인 1명(일송 16m)')

            # ================= 20) 🚣 조정 보트 — 팀 나누기 → 팀전 모드 =================
            print('\n[20) 🚣 조정 보트 — 팀 나누면 → 팀전 모드]')
            host.click('#team-shuffle-btn'); time.sleep(0.5)
            host.wait_for_function("document.getElementById('t-count').textContent.indexOf('2팀') >= 0", timeout=4000)
            ok(host.locator('#teams .team-row').count() == 2, '팀 점수판: 2팀 자동 배정')
            host.click('[data-game="olympic_rowing"]'); time.sleep(0.4)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('팀전 모드') >= 0", timeout=4000)
            ok('팀전 모드' in host.inner_text('#stage .stage-head'), '팀이 있는 방 → 자동 \'🚣 팀전 모드\' 배지로 전환')
            select_duration(host, 8)
            start_race(host)
            wait_running(host, p1, '[data-oly="T"]', timeout=9000)
            ok('우리 팀' in p1.inner_text('#play-main') and '노 젓기' in p1.inner_text('[data-oly="T"]'),
               '참가자 폰: 우리 팀 카드 + [노 젓기] 버튼')
            p1_team = p1.inner_text('#me-team').strip()
            p2_team = p2.inner_text('#me-team').strip()
            ok(p1_team != p2_team and p1_team and p2_team, f'두 참가자가 서로 다른 팀 배정: {p1_team} / {p2_team}')
            tap(p1, '[data-oly="T"]', 12, gap=0.02)
            tap(p2, '[data-oly="T"]', 6, gap=0.02)
            p1.wait_for_function("() => { const el = document.getElementById('oly-team-rank'); return el && el.textContent.indexOf('1위') >= 0 && parseFloat((el.textContent.split('보트 ')[1] || '0')) >= 20; }", timeout=5000)
            ok(p1.inner_text('#oly-taps-big').strip() == '12', f"p1 내 기여 12회 표시 (표시 {p1.inner_text('#oly-taps-big').strip()})")
            ok('1위' in p1.inner_text('#oly-team-rank') and p1_team in p1.inner_text('#oly-team-rank'),
               f"참가자 폰 소속 팀 순위·보트 거리 표시: {p1.inner_text('#oly-team-rank')[:60]}")
            host.wait_for_function("() => { const el = document.querySelector('#stage .oly-lane.top1 .ol-val'); return el && el.textContent.indexOf('평균') >= 0 && parseFloat(el.textContent) >= 20; }", timeout=5000)
            ok(host.locator('#stage .oly-lane').count() == 2 and '총 12회' in host.inner_text('#stage .oly-lane.top1') and '평균 12회' in host.inner_text('#stage .oly-lane.top1'),
               f"진행자 화면: 팀 보트 2척 + 총합·평균 표시 ({host.inner_text('#stage .oly-lane.top1').replace(chr(10), ' ')[:60]})")

            wait_sel(host, '.oly-podium', timeout=15000)
            time.sleep(0.4)
            t_podium = host.evaluate("""() => Array.from(document.querySelectorAll('#stage .oly-step')).map(s => ({
                cls: s.className, name: (s.querySelector('.op-name') || {}).textContent || '',
                val: (s.querySelector('.op-val') || {}).textContent || '', pts: (s.querySelector('.op-pts') || {}).textContent || ''
            }))""")
            t_gold = [s for s in t_podium if 'gold' in s['cls']][0]
            t_silver = [s for s in t_podium if 'silver' in s['cls']][0]
            ok(t_gold['name'].strip() == p1_team and '평균 12회' in t_gold['val'] and '24.0m' in t_gold['val'] and '+20점' in t_gold['pts'],
               f"조정 팀전 시상대 금메달: {t_gold['name'].strip()} {t_gold['val']} {t_gold['pts']}")
            ok(t_silver['name'].strip() == p2_team and '평균 6회' in t_silver['val'] and '12.0m' in t_silver['val'] and '+15점' in t_silver['pts'],
               f"조정 팀전 시상대 은메달: {t_silver['name'].strip()} {t_silver['val']} {t_silver['pts']}")
            ok('개인 기여 TOP' in host.inner_text('#stage'), '진행자 화면: 개인 기여 TOP 표시')
            p1.wait_for_function("document.getElementById('play-main').innerText.indexOf('조정 보트 결과') >= 0", timeout=4000)
            ok('금메달' in p1.inner_text('#play-main') and '내 기여 12회' in p1.inner_text('#play-main'),
               '참가자 폰: 팀 금메달 + 내 기여 12회 표시')

            browser.close()

        ok(len(errors) == 0, f'JS 오류 0건 (pageerror/console.error {len(errors)}건)')
        print('\n==============================================================')
        print(f' ✅ 올림픽 연타 5종 E2E 통과: {len(checks)}개 확인 · JS 오류 0건')
        print(f' 📸 진행자 화면(20종 + 올림픽 구분): {SHOT_HOST}')
        print(f' 📸 올림픽 레이스 진행 중: {SHOT_RACE}')
        print('==============================================================')
        return 0
    except Exception as e:
        print('\n❌ E2E 실패:', e)
        if errors:
            print('JS errors:')
            for x in errors:
                print('  ', x)
        return 1
    finally:
        try:
            server.terminate()
            server.wait(timeout=5)
        except Exception:
            try:
                server.kill()
            except Exception:
                pass


if __name__ == '__main__':
    sys.exit(main())
