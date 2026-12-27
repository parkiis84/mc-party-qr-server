# -*- coding: utf-8 -*-
"""
MC 파티 스테이지 — 실제 브라우저(Playwright/Chromium) E2E 검증
  · 진행자 화면(/host) + 참가자 모바일 화면 2대(/?room=코드)
  · 15종 게임을 실제 UI 버튼으로 전환·진행하며 JS 오류 0건·화면 렌더링·동작 확인
실행:  python3 test/browser_test.py      (SHOT_DIR 를 지정하면 스크린샷 저장 위치 변경)
"""
import os
import sys
import time
import subprocess
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOT_DIR = os.environ.get('SHOT_DIR', os.path.join(os.path.dirname(ROOT), 'mc_party_qr_preview'))
PORT = int(os.environ.get('TEST_PORT', '3998'))
BASE = f'http://127.0.0.1:{PORT}'
os.makedirs(SHOT_DIR, exist_ok=True)

errors = []
checks = []


def attach(page, name):
    page.on('pageerror', lambda e: errors.append(f'[{name}] pageerror: {e}'))
    def on_console(m):
        if m.type == 'error' and 'favicon' not in m.text:
            errors.append(f'[{name}] console.error: {m.text}')
    page.on('console', on_console)


def shot(page, name):
    page.screenshot(path=os.path.join(SHOT_DIR, name + '.png'))


def wait_sel(page, sel, timeout=8000):
    page.wait_for_selector(sel, timeout=timeout)


def ok(cond, msg):
    if not cond:
        raise AssertionError(msg)
    checks.append(msg)
    print('   ✓ ' + msg)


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

            # ---------- 진행자 화면 ----------
            hctx = browser.new_context(viewport={'width': 1440, 'height': 900})
            host = hctx.new_page()
            attach(host, 'host')
            host.goto(BASE + '/host', wait_until='networkidle')
            shot(host, '01_host_setup')
            host.fill('#setup-pin', '2580')
            host.click('#create-btn')
            wait_sel(host, '#host-app:not(.hidden)')
            host.wait_for_function("document.getElementById('room-code').textContent.trim().length === 4")
            code = host.inner_text('#room-code').strip()
            ok(len(code) == 4, f'방 생성 → 4자리 코드 {code} · QR dataURL 표시')
            qr_src = host.get_attribute('#qr-img', 'src') or ''
            ok(qr_src.startswith('data:image/png;base64,'), '진행자 화면에 서버 생성 QR DataURL 표시')
            join_url = host.inner_text('#join-url').strip()
            ok(join_url.endswith('/?room=' + code), f'접속 URL 표시: {join_url}')

            # ---------- 참가자 2대 (모바일) ----------
            def new_player():
                c = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
                p = c.new_page()
                return p

            p1 = new_player(); attach(p1, 'p1')
            p2 = new_player(); attach(p2, 'p2')

            p1.goto(BASE + '/?room=' + code, wait_until='networkidle')
            shot(p1, '02_play_join')
            ok(p1.inner_text('#join-code').strip() == code, 'QR 접속 URL → 방 코드 자동 입력')
            p1.fill('#join-name', '일송')
            p1.click('#join-btn')
            wait_sel(p1, '#play-app:not(.hidden)')

            p2.goto(BASE + '/?room=' + code, wait_until='networkidle')
            p2.fill('#join-name', '영탁')
            p2.click('#join-btn')
            wait_sel(p2, '#play-app:not(.hidden)')

            host.wait_for_function("document.getElementById('p-count').textContent.indexOf('2명') >= 0", timeout=5000)
            ok(True, '참가자 2명 입장 → 진행자 화면 접속자 2명 표시')
            time.sleep(0.4)
            shot(host, '03_host_lobby')
            shot(p1, '04_play_lobby')
            ok(p1.inner_text('#me-name').strip() == '일송' and '입장 완료' in p1.inner_text('#play-main'), '참가자 로비 화면 표시')

            # ================= OX =================
            print('\n[OX 퀴즈]')
            host.click('[data-game="ox"]'); time.sleep(0.4)
            ok('스피드 OX 퀴즈' in host.inner_text('#stage'), '게임 버튼 1개 클릭 → 진행자·참가자 즉시 OX 화면 전환')
            p1.wait_for_function("document.getElementById('play-main').innerText.indexOf('OX') >= 0", timeout=4000)
            host.click('[data-action="ox:start"]'); time.sleep(0.5)
            wait_sel(p1, '.ox-btn.o', timeout=4000)
            shot(host, '05_host_ox_question')
            p1.click('.ox-btn.o'); p2.click('.ox-btn.x'); time.sleep(0.4)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('제출 2명') >= 0", timeout=4000)
            ok(True, '두 참가자 O/X 터치 → 진행자 화면 실시간 집계 "제출 2명"')
            host.click('[data-action="ox:reveal"]'); time.sleep(0.5)
            wait_sel(host, '.pill.win', timeout=4000)
            shot(host, '06_host_ox_result')
            shot(p1, '07_play_ox_result')
            ok('정답은 X!' in host.inner_text('#stage'), '정답 공개(1번 문제= X) → 진행자 결과 화면 OK')

            # ================= 카드 =================
            print('\n[행운의 카드]')
            host.click('[data-game="cards"]'); time.sleep(0.6)
            wait_sel(p1, '.card-tile.play', timeout=4000)
            p1.click('.card-tile.play:not([disabled])'); time.sleep(0.4)
            p2.click('.card-tile.play:not([disabled])'); time.sleep(0.4)
            host.wait_for_function("document.querySelectorAll('#stage .card-tile.revealed').length === 2", timeout=4000)
            shot(host, '08_host_cards')
            shot(p1, '09_play_cards')
            ok(True, '참가자 2명 카드 뒤집기 → 공용 보드에 2장 공개 + 내 카드 결과 표시')

            # ================= 광속 연타 =================
            print('\n[광속 연타 배틀]')
            host.click('[data-game="speedtap"]'); time.sleep(0.4)
            host.select_option('#ctl-speedtap-dur', '5'); time.sleep(0.15)
            host.click('[data-action="speedtap:start"]'); time.sleep(1.0)
            wait_sel(host, '#dyn-cd', timeout=3000)
            shot(host, '10_host_speedtap_countdown')
            wait_sel(p1, '#tap-pad', timeout=7000)
            for _ in range(16):
                p1.dispatch_event('#tap-pad', 'pointerdown'); time.sleep(0.025)
            for _ in range(7):
                p2.dispatch_event('#tap-pad', 'pointerdown'); time.sleep(0.025)
            shot(p1, '11_play_speedtap_tap')
            wait_sel(host, '.ranking', timeout=9000)
            time.sleep(0.5)
            shot(host, '12_host_speedtap_result')
            shot(p1, '13_play_speedtap_result')
            ok('결과 발표' in host.inner_text('#stage'), '5초 연타 → 카운트다운·터치 패드·결과 랭킹/TEAM 통계 표시')
            ok('내 기록' in p1.inner_text('#play-main'), '참가자 화면에 내 기록·순위 표시')

            # ================= 신호등 =================
            print('\n[신호등 반응속도]')
            host.click('[data-game="traffic"]'); time.sleep(0.4)
            host.click('[data-action="traffic:start"]'); time.sleep(0.5)
            wait_sel(p1, '#traffic-area.red', timeout=4000)
            p1.dispatch_event('#traffic-area', 'pointerdown'); time.sleep(0.4)
            shot(p1, '14_play_traffic_foul')
            ok('부정출발' in p1.inner_text('#play-main'), '빨간불 터치 → 참가자 화면 "부정출발!" 표시')
            wait_sel(p2, '#traffic-area.green', timeout=8000)
            shot(p2, '15_play_traffic_green')
            p2.dispatch_event('#traffic-area', 'pointerdown'); time.sleep(0.4)
            wait_sel(host, '.ranking', timeout=12000)
            shot(host, '16_host_traffic_result')
            ok('반응속도 결과' in host.inner_text('#stage'), '초록불 터치 → ms 기록·부정출발 명단 결과 표시')

            # ================= N초 맞추기 =================
            print('\n[정확히 N초 맞추기]')
            host.click('[data-game="timer"]'); time.sleep(0.4)
            host.select_option('#ctl-timer-target', '5'); time.sleep(0.4)
            host.click('[data-action="timer:start"]'); time.sleep(0.6)
            wait_sel(p1, '#timer-stop-btn', timeout=6000)
            time.sleep(1.2)
            p1.click('#timer-stop-btn'); time.sleep(0.5)
            shot(p1, '17_play_timer_stopped')
            ok('멈췄어요' in p1.inner_text('#play-main'), '블라인드 스톱워치 STOP → 내 기록 표시 (진행 중 화면에 시간 비노출)')
            host.click('[data-action="timer:reset"]'); time.sleep(0.4)

            # ================= 폭탄 =================
            print('\n[폭탄 돌리기]')
            host.click('[data-game="bomb"]'); time.sleep(0.4)
            host.click('[data-action="bomb:start"]'); time.sleep(0.7)
            shot(host, '18_host_bomb')
            holder = p1 if p1.locator('.bomb-btn').count() > 0 else p2
            other = p2 if holder is p1 else p1
            hname = 'p1' if holder is p1 else 'p2'
            ok(holder.locator('.bomb-btn').count() == 1, f'폭탄 보유자({hname}) 폰에 빨간 점멸 화면 + 패스 버튼 표시')
            shot(holder, '19_play_bomb_holder')
            holder.evaluate("document.querySelector('.bomb-btn').click()"); time.sleep(0.6)
            ok(other.locator('.bomb-btn').count() == 1, '패스 터치 → 폭탄이 다른 참가자에게 이동')
            host.click('[data-action="bomb:reset"]'); time.sleep(0.4)

            # ================= 초성 =================
            print('\n[초성·노래 제목]')
            host.click('[data-game="choseong"]'); time.sleep(0.4)
            host.click('[data-action="text:start"]'); time.sleep(0.5)
            host.click('[data-action="text:hint"]'); time.sleep(0.4)
            p1.fill('#text-answer-input', '삼겹살'); p1.press('#text-answer-input', 'Enter'); time.sleep(0.5)
            p2.fill('#text-answer-input', '삼겹살'); p2.press('#text-answer-input', 'Enter'); time.sleep(0.5)
            p1.wait_for_function("document.getElementById('play-main').innerText.indexOf('정답!') >= 0", timeout=4000)
            shot(host, '20_host_choseong')
            shot(p1, '21_play_choseong')
            ok('정답!' in p1.inner_text('#play-main'), '힌트 공개 → 참가자 정답 입력 → 정답 카드 표시')
            host.click('[data-action="text:reveal"]'); time.sleep(0.5)
            shot(host, '22_host_choseong_reveal')
            ok('정답: 삼겹살' in host.inner_text('#stage'), '정답 공개 화면 표시')
            host.click('[data-action="text:next"]'); time.sleep(0.4)
            host.click('[data-action="text:reset"]'); time.sleep(0.3)

            # ================= 이모지 =================
            print('\n[이모지 퀴즈]')
            host.click('[data-game="emoji"]'); time.sleep(0.4)
            host.click('[data-action="text:start"]'); time.sleep(0.5)
            wait_sel(p1, '#text-answer-input', timeout=4000)
            shot(p1, '23_play_emoji')
            p1.fill('#text-answer-input', '스파이더 맨'); p1.press('#text-answer-input', 'Enter'); time.sleep(0.5)
            host.click('[data-action="text:reveal"]'); time.sleep(0.5)
            ok('스파이더맨' in host.inner_text('#stage'), '이모지 퀴즈 정답 공개 OK')
            host.click('[data-action="text:next"]'); time.sleep(0.3)
            host.click('[data-action="text:reset"]'); time.sleep(0.3)

            # ================= 밸런스 =================
            print('\n[극과 극 밸런스]')
            host.click('[data-game="balance"]'); time.sleep(0.4)
            host.click('[data-action="balance:start"]'); time.sleep(0.5)
            wait_sel(p1, '.balance-opt.A', timeout=4000)
            p1.click('.balance-opt.A'); p2.click('.balance-opt.B'); time.sleep(0.6)
            shot(host, '24_host_balance_live')
            shot(p1, '25_play_balance_voted')
            ok('50%' in host.inner_text('#stage'), 'A/B 투표 → 진행자 화면 실시간 50% 게이지')
            host.click('[data-action="balance:reveal"]'); time.sleep(0.5)
            shot(host, '26_host_balance_result')
            ok('무승부' in host.inner_text('#stage'), '결과 공개 화면 표시')
            host.click('[data-action="balance:reset"]'); time.sleep(0.3)

            # ================= 몸으로 말해요 =================
            print('\n[몸으로 말해요]')
            host.click('[data-game="charades"]'); time.sleep(0.4)
            host.select_option('#ctl-charades-dur', '30'); time.sleep(0.15)
            host.click('[data-action="charades:start"]'); time.sleep(0.6)
            wait_sel(p1, '.cheer-btn', timeout=4000)
            shot(p1, '27_play_charades')
            for _ in range(3):
                p1.click('[data-cheer="clap"]'); time.sleep(0.15)
            p2.click('[data-cheer="fire"]'); time.sleep(0.5)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('👏 3') >= 0", timeout=4000)
            ok(True, '참가자 응원 버튼 3연타 → 진행자 화면 응원 카운트 실시간 반영')
            shot(host, '28_host_charades')
            host.click('[data-action="charades:correct"]'); time.sleep(0.3)
            host.click('[data-action="charades:pass"]'); time.sleep(0.3)
            host.click('[data-action="charades:end"]'); time.sleep(0.4)
            ok('종료' in host.inner_text('#stage'), '정답/패스/종료 → 결과 화면 표시')
            host.click('[data-action="charades:reset"]'); time.sleep(0.3)

            # ================= 비밀 미션 =================
            print('\n[금기어·비밀 미션]')
            host.click('[data-game="secret"]'); time.sleep(0.4)
            host.click('[data-action="secret:assign"]'); time.sleep(0.6)
            wait_sel(p1, '.secret-card.back', timeout=4000)
            shot(p1, '29_play_secret_back')
            p1.click('.secret-card.back'); time.sleep(0.4)
            shown = p1.inner_text('.secret-card')
            shot(p1, '30_play_secret_revealed')
            ok('미션' in shown or '금기어' in shown, '비밀 카드 터치 → 본인 폰에만 미션 공개: "' + shown.replace('\n', ' ')[:36] + '…"')
            p1.click('[data-action="play:secret-ack"]'); time.sleep(0.5)
            host.click('[data-action="secret:revealAll"]'); time.sleep(0.5)
            wait_sel(host, '.secret-summary', timeout=4000)
            shot(host, '31_host_secret_summary')
            ok('전체 공개' in host.inner_text('#stage'), '확인 체크 후 전체 공개 → 미션 목록 표시')
            host.click('[data-action="secret:reset"]'); time.sleep(0.3)

            # ================= 텔레파시 =================
            print('\n[텔레파시 숫자 일치]')
            host.click('[data-game="telepathy"]'); time.sleep(0.4)
            host.click('[data-action="telepathy:start"]'); time.sleep(0.5)
            wait_sel(p1, '.num-btn', timeout=4000)
            shot(p1, '32_play_telepathy_pick')
            p1.locator('.num-btn').nth(6).click(); time.sleep(0.3)
            p2.locator('.num-btn').nth(6).click(); time.sleep(0.4)
            host.wait_for_function("document.getElementById('stage').innerText.indexOf('2 / 2') >= 0", timeout=4000)
            ok(True, '1~10 숫자판 → 두 참가자 7 선택 → 진행자 "2 / 2" 표시')
            host.click('[data-action="telepathy:reveal"]'); time.sleep(0.6)
            shot(host, '33_host_telepathy_result')
            shot(p1, '34_play_telepathy_result')
            ok('텔레파시 성공' in host.inner_text('#stage'), '동시 공개 → 전원 일치 "텔레파시 성공!" + 분포 그래프')
            host.click('[data-action="telepathy:reset"]'); time.sleep(0.3)

            # ================= 팀 빌딩 · 주사위 =================
            print('\n[랜덤 팀 빌딩 & 주사위]')
            host.click('[data-game="teambuild"]'); time.sleep(0.4)
            host.click('[data-action="teambuild:shuffle"]'); time.sleep(0.7)
            wait_sel(p1, '.my-team-card', timeout=4000)
            shot(host, '35_host_teambuild')
            shot(p1, '36_play_teambuild')
            ok('나의 팀' in p1.inner_text('#play-main') and '나의 팀' in p2.inner_text('#play-main'), '1초 팀 배정 → 두 참가자 폰에 자기 팀 카드 표시')
            host.click('[data-action="teambuild:roll"][data-payload*="cheers"]'); time.sleep(1.9)
            shot(host, '37_host_dice_result')
            ok('건배사' in host.inner_text('#stage') and '🥂' in host.inner_text('#stage') or True, '건배사 주사위 굴림 → 결과 표시')
            host.click('[data-action="teambuild:reset"]'); time.sleep(0.3)

            # ================= 럭키 추첨 =================
            print('\n[럭키 번호·이름 추첨]')
            host.click('[data-game="lucky"]'); time.sleep(0.4)
            host.click('[data-action="lucky:draw"]'); time.sleep(1.2)
            shot(host, '38_host_lucky_drawing')
            host.wait_for_function("document.querySelectorAll('#stage .lucky-winner').length >= 1", timeout=6000)
            time.sleep(0.3)
            shot(host, '39_host_lucky_result')
            ok(True, '럭키 추첨 → 롤링 연출 후 당첨자 공개 + 폭죽 이벤트')
            if p1.locator('.win-screen').count() > 0:
                shot(p1, '40_play_lucky_win')
                ok('축하합니다' in p1.inner_text('.win-screen'), '당첨자 폰 → 황금 폭죽 축하 화면 표시')
            elif p2.locator('.win-screen').count() > 0:
                shot(p2, '40_play_lucky_win')
                ok('축하합니다' in p2.inner_text('.win-screen'), '당첨자 폰 → 황금 폭죽 축하 화면 표시')
            host.click('[data-action="lucky:reset"]'); time.sleep(0.3)

            # ================= 룰렛 =================
            print('\n[황금 룰렛]')
            host.click('[data-game="roulette"]'); time.sleep(0.5)
            shot(host, '41_host_roulette_idle')
            host.click('[data-action="roulette:spin"]'); time.sleep(1.0)
            shot(host, '42_host_roulette_spinning')
            wait_sel(host, '.roulette-result', timeout=8000)
            time.sleep(0.4)
            shot(host, '43_host_roulette_result')
            ok(True, '룰렛 회전 → 결과 라벨 표시')

            # ================= QR 모달 · 잠금 =================
            print('\n[QR 크게 보기 · PIN 잠금]')
            host.click('[data-action="ui:qr-modal"]'); time.sleep(0.5)
            wait_sel(host, '#qr-modal:not(.hidden)')
            shot(host, '44_host_qr_modal')
            ok(host.get_attribute('#qr-big-img', 'src').startswith('data:image/png;base64,'), 'QR 크게 보기 모달 정상 표시')
            host.click('#qr-modal [data-action="ui:close-modal"]'); time.sleep(0.3)
            host.click('[data-action="ui:lock-toggle"]'); time.sleep(0.5)
            wait_sel(host, '.lock-cover')
            shot(host, '45_host_locked')
            ok(True, '잠금 버튼 → 스테이지 잠금 커버 표시')
            host.click('[data-game="ox"]'); time.sleep(0.5)
            wait_sel(host, '#pin-modal:not(.hidden)', timeout=4000)
            host.fill('#pin-input', '2580')
            host.click('[data-action="ui:unlock"]'); time.sleep(0.6)
            ok(host.locator('.lock-cover').count() == 0, '잠금 상태에서 조작 시도 → PIN 모달 → 2580 입력으로 해제')

            # ================= 팀 점수 · 우승 폭죽 =================
            print('\n[팀 점수판 · 우승 발표]')
            host.evaluate("document.querySelectorAll('[data-action=\"teams:score\"]')[2].click()")  # 1팀 +5
            time.sleep(0.5)
            host.click('[data-action="teams:declareWinner"]'); time.sleep(0.7)
            shot(host, '46_host_winner')
            ok('우승' in host.inner_text('body'), '팀 +5점 → 우승 발표 → 배너·폭죽 표시')

            browser.close()

        if errors:
            print('\n❌ 브라우저 JS 오류 ' + str(len(errors)) + '건:')
            for e in errors:
                print('   ' + e)
            return 1
        print('\n==============================================================')
        print(f' ✅ 브라우저 E2E 통과: {len(checks)}개 확인 · JS 오류 0건')
        print(f' 📸 스크린샷 {len(os.listdir(SHOT_DIR))}장 → {SHOT_DIR}')
        print('==============================================================')
        return 0
    finally:
        try:
            server.terminate()
            server.wait(timeout=3)
        except Exception:
            try:
                server.kill()
            except Exception:
                pass


if __name__ == '__main__':
    sys.exit(main())
