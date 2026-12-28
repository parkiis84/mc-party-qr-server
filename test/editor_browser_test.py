# -*- coding: utf-8 -*-
"""
MC 파티 스테이지 — 문항 편집 · 수량 설정 Playwright(Chromium) E2E 검증
  · 진행자 편집 모달 열기 → 수량 3문제 · 문제 수정 · 추가 · 삭제
  · localStorage 자동 저장 · 게임 시작 시 참가자 화면에 수정된 문제 표시
  · 페이지 새로고침(host:resume) 후 편집 내용 유지 · 새 방 생성 시 저장된 편집 반영
  · 모바일 폭(390px)에서 모달 표시 · 터치 영역 44px 이상 · 가로 넘침 없음
실행:  python3 test/editor_browser_test.py
스크린샷: downloads/qr_game_editor_host.png
"""
import os
import sys
import time
import json
import subprocess
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOT_PATH = os.environ.get(
    'EDITOR_SHOT',
    os.path.abspath(os.path.join(ROOT, '..', '..', 'downloads', 'qr_game_editor_host.png'))
)
PORT = int(os.environ.get('TEST_PORT', '3997'))
BASE = f'http://127.0.0.1:{PORT}'
os.makedirs(os.path.dirname(SHOT_PATH), exist_ok=True)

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
            hctx = browser.new_context(viewport={'width': 1440, 'height': 900})
            host = hctx.new_page()
            attach(host, 'host')
            host.goto(BASE + '/host', wait_until='networkidle')
            host.fill('#setup-pin', '2580')
            host.click('#create-btn')
            wait_sel(host, '#host-app:not(.hidden)')
            host.wait_for_function("document.getElementById('room-code').textContent.trim().length === 4")
            code = host.inner_text('#room-code').strip()
            ok(len(code) == 4, f'방 생성 → 코드 {code}')

            # ---------- 참가자 1명 (모바일) ----------
            pctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
            p1 = pctx.new_page()
            attach(p1, 'p1')
            p1.goto(BASE + '/?room=' + code, wait_until='networkidle')
            p1.fill('#join-name', '일송')
            p1.click('#join-btn')
            wait_sel(p1, '#play-app:not(.hidden)')
            host.wait_for_function("document.getElementById('p-count').textContent.indexOf('1명') >= 0", timeout=5000)
            ok(True, '참가자 1명 입장')

            # ---------- OX 게임 선택 → 편집 모달 열기 ----------
            host.click('[data-game="ox"]')
            wait_sel(host, '[data-action="ox:start"]')
            host.click('#content-btn')
            wait_sel(host, '#content-modal:not(.hidden)')
            ok('문항 편집' in host.inner_text('#content-modal'), '헤더 [📝 문항 편집] → 편집 모달 열림')
            ok(host.locator('#ce-tabs .ce-tab').count() == 9, '편집 탭 9종(OX·초성·이모지·밸런스·몸으로·비밀미션·룰렛·주사위·카드)')
            qty0 = host.input_value('#ce-qty-input')
            ok(qty0 == '51', f'OX 기본 수량 표시 = 전체 {qty0}문제')
            ok('전체 51문제' in host.inner_text('#ce-qty'), '기본값(전체 51문제) 안내 문구 표시')

            # ---------- 수량 3문제로 조절 ----------
            host.click('.ce-qty-chips .ce-chip:has-text("3문제")')
            host.wait_for_function("document.getElementById('ce-qty-input') && document.getElementById('ce-qty-input').value === '3'", timeout=5000)
            ok('3문제' in host.inner_text('.ce-qty-hint'), '수량 칩 [3문제] → 51문제 중 3문제만 진행')
            # + / − 스텝 버튼 확인 (3 → 4 → 3)
            host.click('.ce-qty-row .ce-step >> nth=1')
            host.wait_for_function("document.getElementById('ce-qty-input').value === '4'", timeout=5000)
            host.click('.ce-qty-row .ce-step >> nth=0')
            host.wait_for_function("document.getElementById('ce-qty-input').value === '3'", timeout=5000)
            ok(True, '− / ＋ 스텝 버튼으로 수량 조절 (3→4→3)')
            saved = host.evaluate("JSON.parse(localStorage.getItem('mcparty_content_v1') || 'null')")
            ok(saved and saved['ox']['quantity'] == 3, 'localStorage 자동 저장: ox.quantity = 3')

            # ---------- 1번 문제 수정 ----------
            host.click('.ce-list .ce-item >> nth=0 >> [data-action="ui:content-edit-item"]')
            wait_sel(host, '#ce-f-q')
            ok('1번 항목 수정' in host.inner_text('#ce-editor'), '1번 문제 [✏️ 수정] → 편집 폼 열림(기존 값 채워짐)')
            ok(host.input_value('#ce-f-q') == '펭귄은 날 수 있는 새이다.', '편집 폼에 기존 문제 문구 로드')
            host.fill('#ce-f-q', '에디터 테스트: OX 퀴즈 문제를 직접 고쳤다.')
            host.select_option('#ce-f-a', 'X')
            host.fill('#ce-f-note', '에디터에서 고친 해설')
            host.fill('#ce-f-timeSec', '12')
            host.click('[data-action="ui:content-save"]')
            host.wait_for_function("document.getElementById('ce-editor') && document.getElementById('ce-editor').innerHTML === ''", timeout=5000)
            first_title = host.inner_text('.ce-item >> nth=0')
            ok('에디터 테스트: OX 퀴즈 문제를 직접 고쳤다.' in first_title, '문제 문구·정답·해설·제한시간 수정 저장')
            ok('정답 ❌ X' in first_title and '에디터에서 고친 해설' in first_title and '12초' in first_title, '수정 결과 목록 카드에 정답 X·해설·12초 표시')

            # ---------- 새 문제 추가 ----------
            host.click('[data-action="ui:content-add"]')
            wait_sel(host, '#ce-f-q')
            ok('새 항목 추가' in host.inner_text('#ce-editor'), '[＋ 새 항목 추가] → 입력 폼 열림')
            host.fill('#ce-f-q', '새로 추가한 문제: 2+2는 4다.')
            host.select_option('#ce-f-a', 'O')
            host.fill('#ce-f-note', '덧셈 기초')
            host.click('[data-action="ui:content-save"]')
            host.wait_for_function("document.getElementById('ce-editor').innerHTML === ''", timeout=5000)
            host.wait_for_function("document.querySelectorAll('#ce-list .ce-item').length === 52", timeout=5000)
            ok(host.locator('#ce-list .ce-item').count() == 52, '새 문제 추가 → 전체 52문제')
            ok('전체 52문제 중 앞에서부터 3문제' in host.inner_text('.ce-qty-hint'), '문제를 추가해도 진행 수량 3문제 유지')

            # ---------- 2번 문제 삭제 ----------
            before_second = host.inner_text('.ce-item >> nth=1')
            host.click('.ce-list .ce-item >> nth=1 >> [data-action="ui:content-delete-item"]')
            host.wait_for_function("document.querySelectorAll('#ce-list .ce-item').length === 51", timeout=5000)
            ok(host.locator('#ce-list .ce-item').count() == 51, '2번 문제 [🗑️ 삭제] → 전체 51문제')
            after_second = host.inner_text('.ce-item >> nth=1')
            ok(after_second != before_second, '삭제 후 다음 문제가 2번 자리로 이동')
            saved = host.evaluate("JSON.parse(localStorage.getItem('mcparty_content_v1') || 'null')")
            ok(saved and len(saved['ox']['items']) == 51 and saved['ox']['items'][0]['a'] == 'X'
               and saved['ox']['items'][0].get('timeSec') == 12 and saved['ox']['quantity'] == 3,
               'localStorage 자동 저장: 수정·추가·삭제·수량 모두 반영')

            # ---------- 스크린샷 (편집 모달) ----------
            host.evaluate("document.getElementById('content-modal').querySelector('.modal-box').scrollTop = 0")
            time.sleep(3.0)  # 토스트 사라진 뒤 깔끔한 화면 캡처
            host.screenshot(path=SHOT_PATH)
            ok(os.path.exists(SHOT_PATH) and os.path.getsize(SHOT_PATH) > 20000, f'스크린샷 저장: {SHOT_PATH}')

            # ---------- 완료 → 게임 시작 → 참가자 화면에 수정된 문제 표시 ----------
            host.click('#ce-foot [data-action="ui:content-close"]')
            host.wait_for_selector('#content-modal', state='hidden', timeout=3000)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('총 3문제') >= 0", timeout=5000)
            ok('총 3문제' in host.inner_text('#stage'), '무대 화면에 총 3문제 반영')
            host.click('[data-action="ox:start"]')
            wait_sel(p1, '.ox-btn.o', timeout=5000)
            p1.wait_for_function("document.getElementById('play-main').innerText.indexOf('에디터 테스트') >= 0", timeout=5000)
            ok('에디터 테스트: OX 퀴즈 문제를 직접 고쳤다.' in p1.inner_text('#play-main'), '게임 시작 → 참가자 폰에 수정한 문제 표시')
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('에디터 테스트') >= 0", timeout=5000)
            ok('문제 1 / 3' in host.inner_text('#stage'), '진행자 무대에도 수정한 문제 + "문제 1 / 3" 표시')
            # 진행 중 편집 잠금 확인
            host.click('#content-btn')
            wait_sel(host, '#content-modal:not(.hidden)')
            ok('진행 중' in host.inner_text('#ce-lockmsg') or '진행 중' in host.inner_text('#ce-lockmsg') or host.locator('.ce-lock').count() == 1, '문제 진행 중에는 편집 잠금 안내 표시')
            ok(host.is_disabled('#ce-foot [data-action="ui:content-add"]'), '진행 중에는 [＋ 새 항목 추가] 버튼 비활성')
            host.click('#ce-foot [data-action="ui:content-close"]')
            # 참가자 정답 제출(X) → 공개 → 해설
            p1.click('.ox-btn.x')
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('제출 1명') >= 0", timeout=5000)
            host.click('[data-action="ox:reveal"]')
            p1.wait_for_function("document.getElementById('play-main').innerText.indexOf('정답') >= 0", timeout=5000)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('정답은 X!') >= 0", timeout=5000)
            ok('정답은 X!' in host.inner_text('#stage') and '에디터에서 고친 해설' in host.inner_text('#stage'), '수정한 정답(X)·해설로 채점·공개')
            host.click('[data-action="ox:next"]')
            p1.wait_for_function("document.getElementById('play-main').innerText.indexOf('대한민국의 수도는 서울이다.') >= 0", timeout=5000)
            ok(True, '다음 문제 ▶ → 삭제 후 이어진 2번 문제가 참가자 폰에 표시')
            host.click('[data-action="ox:reset"]')
            time.sleep(0.3)

            # ---------- 새로고침(host:resume) 후 편집 내용 유지 ----------
            host.reload(wait_until='networkidle')
            wait_sel(host, '#host-app:not(.hidden)')
            host.wait_for_function("document.getElementById('room-code').textContent.trim().length === 4", timeout=5000)
            host.click('[data-game="ox"]')
            host.click('#content-btn')
            wait_sel(host, '#content-modal:not(.hidden)')
            host.wait_for_function("document.getElementById('ce-qty-input') && document.getElementById('ce-qty-input').value === '3'", timeout=5000)
            ok('에디터 테스트: OX 퀴즈 문제를 직접 고쳤다.' in host.inner_text('#ce-list .ce-item >> nth=0'), '새로고침 후 방 재접속(host:resume) → 편집 내용·수량 유지')
            host.click('#ce-foot [data-action="ui:content-close"]')

            # ---------- 기본 문제로 초기화 (룰렛 항목 예시 + 전체 초기화는 ox) ----------
            host.click('#content-btn')
            wait_sel(host, '#content-modal:not(.hidden)')
            host.click('#ce-tabs .ce-tab:has-text("밸런스")')
            wait_sel(host, '.ce-item')
            host.click('.ce-list .ce-item >> nth=0 >> [data-action="ui:content-edit-item"]')
            wait_sel(host, '#ce-f-a')
            host.fill('#ce-f-a', '커스텀 A')
            host.fill('#ce-f-b', '커스텀 B')
            host.click('[data-action="ui:content-save"]')
            host.wait_for_function("document.getElementById('ce-editor').innerHTML === ''", timeout=5000)
            ok('커스텀 A' in host.inner_text('#ce-list'), '밸런스 탭 → A/B 선택지 수정')
            host.click('[data-action="ui:content-reset"]')
            host.wait_for_function("document.getElementById('ce-list').innerText.indexOf('커스텀 A') < 0", timeout=5000)
            ok('민트초코' in host.inner_text('#ce-list'), '[↺ 기본 문제로 초기화] → 밸런스 기본 문제 복원')
            saved = host.evaluate("JSON.parse(localStorage.getItem('mcparty_content_v1') || 'null')")
            ok(saved and saved['balance']['items'][0]['a'] == '민트초코', '초기화 결과도 localStorage에 반영')
            host.click('#ce-foot [data-action="ui:content-close"]')
            host.wait_for_selector('#content-modal', state='hidden', timeout=3000)

            # ---------- 새 방 만들기: 저장된 편집(localStorage)이 새 방에 자동 반영 ----------
            host.click('#new-room-btn')
            wait_sel(host, '#setup-screen:not(.hidden)')
            host.fill('#setup-pin', '2580')
            host.click('#create-btn')
            wait_sel(host, '#host-app:not(.hidden)')
            host.wait_for_function("document.getElementById('room-code').textContent.trim().length === 4")
            time.sleep(0.5)
            host.click('#content-btn')
            wait_sel(host, '#content-modal:not(.hidden)')
            host.wait_for_function("document.getElementById('ce-qty-input') && document.getElementById('ce-qty-input').value === '3'", timeout=5000)
            ok('에디터 테스트: OX 퀴즈 문제를 직접 고쳤다.' in host.inner_text('#ce-list .ce-item >> nth=0'), '새 방 생성 시 localStorage에 저장된 편집·수량이 새 방에 자동 반영')

            # ---------- 모바일 폭(390px) 호스트 화면에서도 편집 가능 · 터치 44px+ ----------
            mctx = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True,
                                       storage_state=hctx.storage_state())
            mhost = mctx.new_page()
            attach(mhost, 'mhost')
            mhost.goto(BASE + '/host', wait_until='networkidle')
            wait_sel(mhost, '#host-app:not(.hidden)')
            time.sleep(0.4)
            mhost.click('#content-btn')
            wait_sel(mhost, '#content-modal:not(.hidden)')
            sizes = mhost.evaluate("""() => {
              const sels = ['.ce-tab', '.ce-step', '.ce-chip', '.ce-mini', '.ce-foot-btn'];
              const out = [];
              document.querySelectorAll('#content-modal ' + sels.join(', #content-modal ')).forEach(el => {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) out.push({ cls: el.className, h: Math.round(r.height), w: Math.round(r.width) });
              });
              return out;
            }""")
            ok(len(sizes) > 0 and all(s['h'] >= 44 for s in sizes),
               f'모바일(390px): 모달 버튼·탭·칩 터치 영역 모두 44px 이상 (최소 {min(s["h"] for s in sizes)}px)')
            overflow = mhost.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            ok(overflow <= 1, f'모바일(390px): 모달 열었을 때 가로 넘침 없음 (overflow {overflow}px)')
            mshot = os.path.join(os.path.dirname(SHOT_PATH), 'qr_game_editor_host_mobile.png')
            mhost.screenshot(path=mshot)
            ok(os.path.exists(mshot), f'모바일 편집 모달 스크린샷: {mshot}')

            browser.close()

        ok(len(errors) == 0, f'JS 오류 0건 (pageerror/console.error {len(errors)}건)')
        print('\n==============================================================')
        print(f' ✅ 문항 편집 E2E 통과: {len(checks)}개 확인 · JS 오류 0건')
        print(f' 📸 진행자 편집 모달 스크린샷: {SHOT_PATH}')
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
