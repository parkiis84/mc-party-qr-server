# -*- coding: utf-8 -*-
"""
MC 파티 스테이지 — 게임 설명서 · 개인전/팀전 구분 Playwright(Chromium) E2E 검증
  · 진행자 화면(/host) 하단 20종 게임 버튼(15종 + 🏅 올림픽 연타 5종 구분 줄)에 개인전/팀전/개인·팀 배지 표시 확인
  · 헤더 [📖 설명서] 버튼 → 설명서 모달 열림 · 전체/개인전/팀전/개인·팀 필터 탭
  · 20종 카드(한 줄 요약 · 하객/진행자/점수/시간 · 멘트 · 바로 시작) · 현재 게임 하이라이트
  · 빠른 실행(바로 시작 ▶) → 모달 닫히고 해당 게임으로 즉시 전환
  · 모바일 390px: 필터 탭·버튼 44px 이상 · 가로 넘침 없음
  · 스크린샷: downloads/qr_game_guide_host.png · downloads/qr_game_guide_modal.png
실행:  python3 test/guide_browser_test.py
"""
import os
import sys
import time
import subprocess
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DL_DIR = os.environ.get('GUIDE_SHOT_DIR', os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads')))
SHOT_HOST = os.path.join(DL_DIR, 'qr_game_guide_host.png')
SHOT_MODAL = os.path.join(DL_DIR, 'qr_game_guide_modal.png')
SHOT_MOBILE = os.environ.get('GUIDE_MOBILE_SHOT', os.path.abspath(os.path.join(ROOT, '..', '..', 'scratch', 'qr_game_guide_modal_mobile.png')))
PORT = int(os.environ.get('TEST_PORT', '3996'))
BASE = f'http://127.0.0.1:{PORT}'
os.makedirs(DL_DIR, exist_ok=True)
os.makedirs(os.path.dirname(SHOT_MOBILE), exist_ok=True)

errors = []
checks = []


def attach(page, name):
    page.on('pageerror', lambda e: errors.append(f'[{name}] pageerror: {e}'))

    def on_console(m):
        if m.type == 'error' and 'favicon' not in m.text:
            errors.append(f'[{name}] console.error: {m.text}')
    page.on('console', on_console)
    page.on('dialog', lambda d: d.accept())


def ok(cond, msg):
    if not cond:
        raise AssertionError(msg)
    checks.append(msg)
    print('   ✓ ' + msg)


def wait_sel(page, sel, timeout=8000):
    page.wait_for_selector(sel, timeout=timeout)


def create_room(page):
    page.goto(BASE + '/host', wait_until='networkidle')
    page.fill('#setup-pin', '2580')
    page.click('#create-btn')
    wait_sel(page, '#host-app:not(.hidden)')
    page.wait_for_function("document.getElementById('room-code').textContent.trim().length === 4")
    return page.inner_text('#room-code').strip()


def modal_cards(page):
    return page.evaluate("""() => Array.from(document.querySelectorAll('#guide-list .guide-card')).map(c => ({
        key: c.dataset.guide,
        name: (c.querySelector('.guide-name') || {}).textContent || '',
        badge: (c.querySelector('.mode-badge') || {}).textContent || '',
        current: c.classList.contains('current'),
        summary: (c.querySelector('.guide-summary') || {}).textContent || '',
        rows: c.querySelectorAll('.guide-row').length,
        tip: (c.querySelector('.guide-tip') || {}).textContent || '',
        run: (c.querySelector('.guide-run') || {}).textContent || ''
    }))""")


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

            # ================= 진행자 화면 (데스크톱 1440x900) =================
            hctx = browser.new_context(viewport={'width': 1440, 'height': 900})
            host = hctx.new_page()
            attach(host, 'host')
            code = create_room(host)
            ok(len(code) == 4, f'방 생성 → 4자리 코드 {code}')

            # ---------- 헤더 버튼 ----------
            wait_sel(host, '#guide-btn')
            ok(host.inner_text('#guide-btn').strip() == '📖 설명서', '헤더에 [📖 설명서] 버튼 표시')
            ok(host.get_attribute('#guide-btn', 'data-action') == 'ui:guide-open', '설명서 버튼 data-action=ui:guide-open')
            btns = host.evaluate("""() => Array.from(document.querySelectorAll('.host-top .top-right > *')).map(e => e.id || e.tagName)""")
            ok('content-btn' in btns and 'guide-btn' in btns and abs(btns.index('guide-btn') - btns.index('content-btn')) == 1,
               f'설명서 버튼이 📝 문항 편집 바로 옆 ({btns})')

            # ---------- 게임 선택 버튼의 개인전/팀전 배지 ----------
            badges = host.evaluate("""() => Array.from(document.querySelectorAll('#game-bar .game-btn[data-game]:not([data-game="lobby"])')).map(b => ({
                key: b.dataset.game, badge: (b.querySelector('.mode-badge') || {}).textContent || '',
                h: Math.round((b.querySelector('.mode-badge') || {getBoundingClientRect: () => ({height: 0})}).getBoundingClientRect().height)
            }))""")
            ok(len(badges) == 20, '게임 선택 버튼 20종 모두 존재')
            ok(all(b['badge'] for b in badges), '20종 게임 버튼 모두에 개인전/팀전 배지 표시')
            cnt = {'개인전': 0, '팀전': 0, '개인·팀': 0}
            for b in badges:
                cnt[b['badge']] = cnt.get(b['badge'], 0) + 1
            ok(cnt == {'개인전': 11, '팀전': 3, '개인·팀': 6}, f'게임 버튼 배지 집계: {cnt}')
            bmap = {b['key']: b['badge'] for b in badges}
            ok(bmap['ox'] == '개인전' and bmap['charades'] == '팀전' and bmap['teambuild'] == '팀전'
               and bmap['speedtap'] == '개인·팀' and bmap['roulette'] == '개인·팀',
               '대표 배지 확인 — OX 개인전 · 몸으로 말해요/팀 빌딩 팀전 · 광속 연타/룰렛 개인·팀')
            ok(bmap['olympic_100m'] == '개인·팀' and bmap['olympic_swim'] == '개인·팀' and bmap['olympic_weight'] == '개인·팀'
               and bmap['olympic_cycle'] == '개인·팀' and bmap['olympic_rowing'] == '팀전',
               '올림픽 5종 배지 — 100m·수영·역도·사이클 개인·팀 / 조정 보트 팀전')
            # 🏅 올림픽 연타 5종 구분 줄
            oly_label = host.inner_text('#game-bar .game-group-label').strip()
            ok('올림픽 연타 5종' in oly_label, f'게임 바에 올림픽 구분 라벨 표시: {oly_label!r}')
            oly_btns = host.evaluate("""() => Array.from(document.querySelectorAll('#game-bar .game-row-olympic .game-btn')).map(b => b.dataset.game)""")
            ok(oly_btns == ['olympic_100m', 'olympic_swim', 'olympic_weight', 'olympic_cycle', 'olympic_rowing'],
               f'올림픽 구분 줄에 16~20번 5버튼 배치: {oly_btns}')
            ok(all(b['h'] >= 11 for b in badges), f'게임 버튼 배지 모두 보이는 크기 (최소 높이 {min(b["h"] for b in badges)}px)')
            bar_bottom = host.evaluate("() => Math.round(document.getElementById('game-bar').getBoundingClientRect().bottom)")
            vh = host.evaluate("() => window.innerHeight")
            ok(abs(bar_bottom - vh) <= 2, f'20종 2줄 게임 바가 1440x900 화면 안에 잘리지 않고 표시 (bottom {bar_bottom} / {vh})')
            ok(host.evaluate("() => document.documentElement.scrollWidth - window.innerWidth") <= 1, '데스크톱 1440px 가로 넘침 없음')

            # 현재 게임을 하나 선택(첫 카드가 하이라이트되도록 1번 럭키 추첨) 후 배지 화면 스크린샷
            host.click('[data-game="lucky"]')
            wait_sel(host, '.stage-head')
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('럭키 번호·이름 추첨') >= 0", timeout=4000)
            time.sleep(0.4)
            host.screenshot(path=SHOT_HOST)
            ok(os.path.exists(SHOT_HOST), f'진행자 화면(개인전/팀전 배지) 스크린샷 저장: {SHOT_HOST}')

            # ---------- 설명서 모달 열기 ----------
            host.click('#guide-btn')
            wait_sel(host, '#guide-modal:not(.hidden)')
            ok('게임 설명서' in host.inner_text('#guide-modal'), '#guide-btn → 게임 설명서 모달 열림')
            ok(host.evaluate("() => document.getElementById('guide-modal').querySelector('.guide-box').scrollTop") == 0, '설명서 모달은 맨 위부터 표시')

            tabs = host.evaluate("""() => Array.from(document.querySelectorAll('#guide-filters .guide-tab')).map(t => t.textContent.replace(/\\s+/g, ' ').trim())""")
            ok(len(tabs) == 4 and '전체 20' in tabs[0] and '개인전 11' in tabs[1] and '팀전 3' in tabs[2] and '개인·팀 6' in tabs[3],
               f'필터 탭 4종(전체/개인전/팀전/개인·팀) + 개수 표시: {tabs}')

            cards = modal_cards(host)
            ok(len(cards) == 20, '전체 필터 → 설명서 카드 20종')
            ok(all(c['summary'] and len(c['summary']) > 10 and c['rows'] == 4 and c['tip'] and c['run'] for c in cards),
               '20종 카드 모두 한 줄 요약 · 4행(하객/진행자/점수/시간) · 현장 멘트 · 빠른 실행 버튼 포함')
            ok(all(c['badge'] in ('개인전', '팀전', '개인·팀') for c in cards), '20종 카드 모두 개인전/팀전/개인·팀 배지 표시')
            cur = [c for c in cards if c['current']]
            ok(len(cur) == 1 and cur[0]['key'] == 'lucky', f'현재 선택 중인 게임 자동 하이라이트: {cur[0]["name"] if cur else None}')
            ok('지금 진행 중' in host.inner_text('#guide-list [data-guide="lucky"]'), '현재 게임 카드에 "▶ 지금 진행 중" 표시 + [이 게임으로 ▶]')
            ok('이 게임으로' in cur[0]['run'], '현재 게임 카드의 빠른 실행 버튼 라벨 = 이 게임으로 ▶')

            # 모달 스크린샷
            host.screenshot(path=SHOT_MODAL)
            ok(os.path.exists(SHOT_MODAL), f'설명서 모달 스크린샷 저장: {SHOT_MODAL}')

            # ---------- 필터 탭 ----------
            host.click('#guide-filters .guide-tab[data-payload*="team"]')
            host.wait_for_function("document.querySelectorAll('#guide-list .guide-card').length === 3", timeout=4000)
            team_cards = modal_cards(host)
            ok(sorted(c['name'] for c in team_cards) == sorted(['몸으로 말해요', '랜덤 팀 빌딩·주사위', '조정 보트 레이스']) and all(c['badge'] == '팀전' for c in team_cards),
               '팀전 필터 → 몸으로 말해요 · 랜덤 팀 빌딩·주사위 · 조정 보트 레이스 3종 (모두 팀전 배지)')
            ok(host.get_attribute('#guide-filters .guide-tab.active', 'data-payload') == '{"filter":"team"}', '팀전 탭 활성 표시')

            host.click('#guide-filters .guide-tab[data-payload*="solo"]')
            host.wait_for_function("document.querySelectorAll('#guide-list .guide-card').length === 11", timeout=4000)
            solo_cards = modal_cards(host)
            ok(len(solo_cards) == 11 and all(c['badge'] == '개인전' for c in solo_cards) and any(c['key'] == 'lucky' and c['current'] for c in solo_cards),
               '개인전 필터 → 11종 (모두 개인전 배지, 현재 게임 lucky 카드 하이라이트 유지)')

            host.click('#guide-filters .guide-tab[data-payload*="both"]')
            host.wait_for_function("document.querySelectorAll('#guide-list .guide-card').length === 6", timeout=4000)
            both_cards = modal_cards(host)
            ok(sorted(c['name'] for c in both_cards) == sorted(['황금 룰렛 돌리기', '10초 광속 연타 배틀', '올림픽 100m 달리기', '자유형 50m 수영', '역도 들어올리기', '사이클 스프린트']) and all(c['badge'] == '개인·팀' for c in both_cards) and not any(c['current'] for c in both_cards),
               '개인·팀 필터 → 황금 룰렛 · 광속 연타 + 올림픽 4종(100m·수영·역도·사이클) = 6종 (현재 게임 lucky 는 숨김)')

            host.click('#guide-filters .guide-tab[data-payload*="all"]')
            host.wait_for_function("document.querySelectorAll('#guide-list .guide-card').length === 20", timeout=4000)
            ok(len(modal_cards(host)) == 20, '전체 필터로 복귀 → 20종')

            # ---------- 빠른 실행: 설명서에서 몸으로 말해요 시작 ----------
            host.click('#guide-list [data-guide="charades"] .guide-run')
            host.wait_for_function("document.getElementById('guide-modal').classList.contains('hidden')", timeout=4000)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('몸으로 말해요') >= 0", timeout=4000)
            ok('몸으로 말해요' in host.inner_text('#stage'), '설명서 [바로 시작 ▶] → 모달 닫히고 몸으로 말해요로 즉시 전환')
            ok(host.evaluate("document.querySelector('[data-game=\"charades\"]').classList.contains('active')"), '게임 바에서 몸으로 말해요 버튼 활성화')
            time.sleep(0.4)
            host.click('#guide-btn')
            wait_sel(host, '#guide-modal:not(.hidden)')
            ch = host.evaluate("""() => { const c = document.querySelector('#guide-list [data-guide="charades"]'); return { current: c.classList.contains('current'), text: c.innerText }; }""")
            ok(ch['current'] and '지금 진행 중' in ch['text'], '게임 전환 후 설명서를 다시 열면 몸으로 말해요 카드가 하이라이트')

            # ---------- 닫기 버튼 두 곳 ----------
            host.click('#guide-modal .modal-close [data-action="ui:close-modal"]')
            host.wait_for_function("document.getElementById('guide-modal').classList.contains('hidden')", timeout=4000)
            ok(True, '설명서 ✕ 닫기 버튼 동작')
            host.click('#guide-btn')
            wait_sel(host, '#guide-modal:not(.hidden)')
            host.click('#guide-modal .guide-foot [data-action="ui:close-modal"]')
            host.wait_for_function("document.getElementById('guide-modal').classList.contains('hidden')", timeout=4000)
            ok(True, '설명서 하단 [확인] 버튼 동작')

            # ---------- 실시간 상태 변경: 다른 게임으로 바꾸면 열린 설명서 하이라이트도 갱신 ----------
            host.click('[data-game="ox"]')
            wait_sel(host, '[data-action="ox:start"]')
            host.click('#guide-btn')
            wait_sel(host, '#guide-modal:not(.hidden)')
            host.evaluate("document.querySelector('[data-game=\"telepathy\"]').click()")
            host.wait_for_function("document.querySelector('#guide-list [data-guide=\"telepathy\"]') && document.querySelector('#guide-list [data-guide=\"telepathy\"]').classList.contains('current')", timeout=4000)
            ok(not host.evaluate("document.querySelector('#guide-list [data-guide=\"ox\"]').classList.contains('current')"),
               '설명서를 연 상태에서 게임이 바뀌면 하이라이트도 새 게임으로 실시간 이동')
            host.click('#guide-modal .modal-close [data-action="ui:close-modal"]')
            host.wait_for_function("document.getElementById('guide-modal').classList.contains('hidden')", timeout=4000)

            # ================= 모바일 390x844 =================
            mctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
            mhost = mctx.new_page()
            attach(mhost, 'mhost')
            create_room(mhost)
            wait_sel(mhost, '#guide-btn')
            mb = mhost.evaluate("""() => Array.from(document.querySelectorAll('#game-bar .game-btn[data-game]:not([data-game="lobby"]) .mode-badge')).map(e => e.textContent)""")
            ok(len(mb) == 20, '모바일: 게임 버튼 20종 배지 표시')
            mhost.click('#guide-btn')
            wait_sel(mhost, '#guide-modal:not(.hidden)')
            mhost.wait_for_function("document.querySelectorAll('#guide-list .guide-card').length === 20", timeout=4000)
            sizes = mhost.evaluate("""() => {
              const out = [];
              document.querySelectorAll('#guide-modal .guide-tab, #guide-modal .guide-run, #guide-modal .guide-foot .btn, #guide-modal .modal-close .btn').forEach(el => {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) out.push({ cls: el.className, h: Math.round(r.height) });
              });
              return out;
            }""")
            ok(len(sizes) > 0 and all(s['h'] >= 44 for s in sizes), f'모바일(390px): 필터 탭·빠른 실행·닫기 버튼 터치 영역 44px 이상 (최소 {min(s["h"] for s in sizes)}px, {len(sizes)}개)')
            overflow = mhost.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            ok(overflow <= 1, f'모바일(390px): 설명서 모달 열었을 때 가로 넘침 없음 (overflow {overflow}px)')
            mw = mhost.evaluate("() => { const r = document.querySelector('#guide-modal .guide-box').getBoundingClientRect(); return Math.round(r.width); }")
            ok(mw <= 390, f'모바일(390px): 설명서 모달 폭 {mw}px ≤ 390px')
            mhost.click('#guide-filters .guide-tab[data-payload*="team"]')
            mhost.wait_for_function("document.querySelectorAll('#guide-list .guide-card').length === 3", timeout=4000)
            ok(True, '모바일: 팀전 필터 → 3종')
            mhost.screenshot(path=SHOT_MOBILE)
            ok(os.path.exists(SHOT_MOBILE), f'모바일 설명서 모달 QA 스크린샷: {SHOT_MOBILE}')

            browser.close()

        ok(len(errors) == 0, f'JS 오류 0건 (pageerror/console.error {len(errors)}건)')
        print('\n==============================================================')
        print(f' ✅ 게임 설명서·개인전/팀전 구분 E2E 통과: {len(checks)}개 확인 · JS 오류 0건')
        print(f' 📸 진행자 화면 스크린샷: {SHOT_HOST}')
        print(f' 📸 설명서 모달 스크린샷: {SHOT_MODAL}')
        print('==============================================================')
    except Exception as e:
        print('\n❌ E2E 실패:', e)
        if errors:
            print('JS errors:', errors)
        sys.exit(1)
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except Exception:
            server.kill()


if __name__ == '__main__':
    main()
