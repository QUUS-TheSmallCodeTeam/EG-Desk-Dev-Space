#!/usr/bin/env python3
"""화면 하나를 열어 마우스와 자판으로 써 보는 도구.

열기   egdesk-try-desk.py open <새 폴더의 절대 경로> <책상 번호 1~6> [가로 세로]
다음 날 egdesk-try-desk.py open <새 폴더의 절대 경로> <stop으로 닫은 책상의 폴더> [가로 세로]
동작   egdesk-try-desk.py act <폴더> "<동작>" --expect "누르기 전의 기대" [--candidate "누를 만한 것" ...] [--stuck "처음 온 사람이 막힐 만한 점"]
본 것  egdesk-try-desk.py saw <폴더> --actual "보인 결과" --match same|different|unknown [--missed] [--back]
다녀옴 egdesk-try-desk.py saw <폴더> --kept "그대로인 것" ... --lost "사라진 것" ... --return-steps 3 [--covered]
끝     egdesk-try-desk.py stop <폴더>

동작: click x y / double-click x y / drag x1 y1 x2 y2 / wheel x y 가로 세로 / key Escape / key Cmd+z / type "입력할 문장"
좌표는 방금 받은 그림의 픽셀 자리다. 명령마다 새 그림의 경로가 나온다.
"""
# 맡는 쪽, 과제, 지시문, 판정하는 법은 docs/design/EGDESK_FIRST_USE_TRYOUT.md에 있다.
# egdesk-blind-desk.mjs를 뒤에 띄워 두고 이름 있는 파이프로 한 줄씩 넘긴다. 화면의 요소 이름과 측정값은 써 보는 쪽에 보이지 않는다.
import argparse, fcntl, glob, json, os, subprocess, sys, time

APP = os.environ.get('EGDESK_TRY_APP') or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# TMPDIR은 대화마다 다를 수 있어, 한 번에 하나씩 여는 잠금은 이 컴퓨터에서 늘 같은 자리에 둔다.
LOCK = os.environ.get('EGDESK_TRY_LOCK') or '/tmp/egdesk-try-desk-%d.lock' % os.getuid()
# 책상 번호마다 무엇이 놓여 있는지는 docs/design/first-use-tryout/prepare.md에 있다.
DESKS = {'1': 'messy', '2': 'review', '3': 'boards', '4': 'laid', '5': 'yesterday', '6': 'interrupted'}


def node():
    """EGDESK_NODE, 이 작업 사본의 고정 Node, 본 저장소의 고정 Node 차례로 찾는다."""
    if os.environ.get('EGDESK_NODE'): return os.environ['EGDESK_NODE']
    common = subprocess.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], cwd=APP, capture_output=True, text=True).stdout.strip()
    with open(os.path.join(APP, '.node-version'), encoding='utf8') as pin: version = pin.read().strip()
    for app in [APP] + ([os.path.join(os.path.dirname(common), 'apps', 'firefox-ui-demo')] if common else []):
        found = glob.glob(os.path.join(glob.escape(app), '.tmp', 'node-runtime', 'node-v%s-*' % version, 'bin', 'node'))
        if found: return found[0]
    sys.exit('고정 Node를 찾지 못했습니다. scripts/install-egdesk-node.mjs로 받거나 EGDESK_NODE에 적어 주세요.')


def lines(d):
    return [open(os.path.join(d, n), encoding='utf8').read().splitlines() for n in ('out', 'err')]


def send(d, command, wait):
    before = [len(x) for x in lines(d)]
    fd = os.open(os.path.join(d, 'in'), os.O_WRONLY | os.O_NONBLOCK)
    os.write(fd, (command + '\n').encode()); os.close(fd)
    end = time.time() + wait
    while time.time() < end:
        out, err = lines(d)
        if len(out) > before[0]: return print(out[-1])
        if len(err) > before[1]: print(err[-1]); sys.exit(1)
        time.sleep(0.1)
    print('답이 오지 않았습니다.'); sys.exit(1)


def open_desk(d, command):
    os.makedirs(os.path.dirname(d), exist_ok=True); os.mkdir(d); os.mkfifo(os.path.join(d, 'in'))
    for n in ('out', 'err'): open(os.path.join(d, n), 'w').close()
    with open(LOCK, 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        # 바쁜 컴퓨터에서는 화면이 늦게 그려진다. 한가해지기를 기다리되, 끝내 바빠도 열고 부하는 observations/run.json에 남긴다.
        end = time.time() + float(os.environ.get('EGDESK_TRY_WAIT') or 420)
        while os.getloadavg()[0] >= os.cpu_count() and time.time() < end: time.sleep(max(0, min(3, end - time.time())))
        fd = os.open(os.path.join(d, 'in'), os.O_RDWR)
        desk = subprocess.Popen([node(), 'scripts/egdesk-blind-desk.mjs', '--artifacts', os.path.join(d, 'run')], cwd=APP, stdin=fd,
            stdout=open(os.path.join(d, 'out'), 'a'), stderr=open(os.path.join(d, 'err'), 'a'), start_new_session=True)
        with open(os.path.join(d, 'pid'), 'w') as f: f.write(str(desk.pid))
        time.sleep(0.5)
        send(d, command, 120)


def stop_desk(d):
    send(d, 'stop', 60)
    # 책상은 마지막 그림을 준 뒤에 자료를 남기고 꺼진다. 다 꺼진 뒤에 돌아와야 바로 다시 열 수 있다.
    with open(os.path.join(d, 'pid')) as f: pid = int(f.read())
    end = time.time() + 60
    while time.time() < end:
        try: os.kill(pid, 0)
        except ProcessLookupError: return
        time.sleep(0.1)


def main():
    p = argparse.ArgumentParser(usage=__doc__)
    p.add_argument('what', choices=['open', 'act', 'saw', 'stop']); p.add_argument('dir'); p.add_argument('rest', nargs='*')
    p.add_argument('--expect'); p.add_argument('--candidate', action='append'); p.add_argument('--stuck')
    p.add_argument('--actual'); p.add_argument('--match', choices=['same', 'different', 'unknown'])
    p.add_argument('--missed', action='store_true', default=None); p.add_argument('--back', action='store_true', default=None)
    p.add_argument('--kept', action='append'); p.add_argument('--lost', action='append')
    p.add_argument('--return-steps', type=int); p.add_argument('--covered', action='store_true', default=None)
    a = p.parse_args(); d = a.dir
    if a.what == 'open':
        if not os.path.isabs(d) or len(a.rest) not in (1, 3) or not (a.rest[0] in DESKS or os.path.isabs(a.rest[0])): p.error('새 폴더의 절대 경로와, 책상 번호(1~6)나 닫은 책상의 폴더를 적어 주세요.')
        which, *size = a.rest
        first = ['start', DESKS[which], *(size or ['1440', '900'])] if which in DESKS else ['again', json.dumps(os.path.join(which, 'run'), ensure_ascii=False), *size]
        return open_desk(d, ' '.join(first))
    if a.what == 'stop': return stop_desk(d)
    if a.what == 'act':
        if not a.expect: p.error('--expect에 누르기 전의 기대를 적어 주세요.')
        note = {'expect': a.expect, 'candidates': a.candidate, 'stuck': a.stuck}
        command = ' '.join(a.rest)
        text = command[5:].strip() if command.startswith('type ') else None
        if text and not text.startswith('"'): command = 'type ' + json.dumps(text, ensure_ascii=False)
    else:
        note = {'actual': a.actual, 'match': a.match, 'missed': a.missed, 'back': a.back,
            'kept': a.kept, 'lost': a.lost, 'returnSteps': a.return_steps, 'covered': a.covered}
        command = 'look'
    note = {k: v for k, v in note.items() if v is not None}
    send(d, command + (' | ' + json.dumps(note, ensure_ascii=False) if note else ''), 30)


main()
