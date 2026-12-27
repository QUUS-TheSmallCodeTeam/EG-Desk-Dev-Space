import test from 'node:test'
import assert from 'node:assert/strict'
import { chatError, ERROR_KINDS, publicError, publicErrorKind, publicText } from './codex-chat-values.mjs'

test('everyday commands are read whole: a -p or -u that can be no password masks nothing', () => {
  for (const command of ['mkdir -p 견적', 'mkdir -p 견적/2026 지난\\ 자료', 'mkdir -pv "견적 자료"', '/bin/mkdir -p a', 'cd 자료 && mkdir -p 견적 && ls', 'cp -p a.csv b.csv', 'cp -pR 원본 사본',
    'install -p a b', 'tar -pxf a.tar', 'touch -p a', 'find . -path "./견적/*"', "find '견적 자료' -name '*.csv' -perm 644 -print", 'find . -path ./node_modules -prune -o -print0 | xargs -0 ls',
    'git push -u origin main', 'git -C "견적 자료" push -u origin 견적/2026', 'sudo -u root ls', 'sudo -n -u deploy mkdir -p /srv/견적', 'for f in a b; do mkdir -p "$f"; done', 'LANG=C mkdir -p a',
    'sort -u 이름.txt', 'cat a.txt | sort -u > b.txt', 'sort -ut, -k2 a.csv', 'uniq -u a.txt', 'date -u +%Y-%m-%d', 'diff -u 옛날.txt 지금.txt', 'diff -urN a b', 'python3 -u ./정리.py --out 결과.csv', 'python -B -u 정리.py', 'node -p "1+1"', 'pip install -U openpyxl', 'python3 -m pip install -U openpyxl',
    'git log -p -3', 'git -C 자료 diff -U5 a.txt', 'git status -uno', 'git add -u 견적', 'git stash push -u 견적',
    'ssh -p 22 bada.example', 'ssh -p 2222 kim\x40bada.example ls -la', 'ssh -p2222 -N bada.example', 'ssh -i ~/.ssh/key -o BatchMode=yes -L 80:a:80 -p 22 bada.example', 'ssh bada.example -p 22 ls', 'ssh "$HOST" -p 22', 'docker run -p 3000:80 nginx', 'docker run -d --rm --name web -e A=b --network=bada -v "$PWD":/app -p 127.0.0.1:8080:80/tcp -p 443:443 nginx',
    'docker run -it -p8080:80 node:22 node a.js', 'sudo docker run -p "8000-8010:8000-8010" nginx', 'npx -p typescript tsc -v', 'npx -y -p @angular/cli@17.1 -p "rxjs" ng version', 'grep -u 합계 a.txt', 'cat a.txt | grep -uin 합계', 'rg -uu 합계 견적', 'curl --cookie cookies.txt https://x.test', 'curl -s --cookie "~/내 자료/cookies.txt" -o a.html x', 'curl --cookie ./a.txt --cookie-jar ./a.txt x', 'curl --cookie "$JAR" x',
    "/bin/zsh -lc 'ssh -p 22 bada.example ls && docker run -p 3000:80 nginx'", '`ssh -p 22 bada.example`로 들어갑니다', '`curl --cookie cookies.txt`를 실행합니다', "/bin/zsh -lc 'sort -u 이름.txt && python3 -u 정리.py'",
    "/bin/zsh -lc 'mkdir -p 견적 && git push -u origin main'", 'bash -lc "find . -path ./견적 -print"', '먼저 폴더를 만듭니다: `mkdir -p 견적` 다음에 옮깁니다', '```bash\nmkdir -p 견적\nsudo -u root ls\n```']) {
    assert.equal(publicText(command), command, command)
  }
})

test('what an everyday command shows leaves every password masked', () => {
  const shown = (command, secret = '비밀번호9') => { const text = publicText(command); assert.ok(!text.includes(secret), `${command} -> ${text}`); assert.ok(text.includes('[REDACTED]'), command); return text }
  for (const before of ['', 'mkdir -p a && ', 'mkdir -p a; ', 'mkdir -p a\n', 'mkdir -p a | ', 'cp -p a b & ', 'sudo -u root ', 'git push -u origin main && ', 'find . -path a -prune; ', 'echo mkdir; ', 'echo "mkdir -p"; ', '(mkdir -p a) && ']) {
    for (const command of ['mysql -p비밀번호9 -e x', 'mysql -p 비밀번호9', 'curl -u kim:비밀번호9 https://x.test', 'curl -ukim:비밀번호9 https://x.test', 'tool --password 비밀번호9', 'somethingelse -p 비밀번호9', 'mkdirs -p 비밀번호9']) {
      shown(before + command); shown(`/bin/zsh -lc '${before}${command}'`)
    }
  }
  // The command a flag belongs to decides, not a word that stands near it.
  for (const command of ['mysql mkdir -pqwerty x', 'mysql -h host -D mkdir -pqwerty', 'mysql "a; mkdir x" -pqwerty', "mysql 'a\nmkdir x' -pqwerty", 'mysql a\\; mkdir -pqwerty', 'mysql $(cat a; mkdir b) -pqwerty', 'mysql $(cat a) mkdir -pqwerty',
    'mysql `cat a; mkdir b` -pqwerty', 'mkdir `mysql -pqwerty`', 'mkdir -p "$(mysql -pqwerty -e x)"', 'mkdir $(mysql -pqwerty)', 'mysql 2>&1 mkdir -pqwerty', 'mysql >& mkdir -pqwerty', 'mysql >| mkdir -pqwerty',
    'npm install -p qwerty', 'find . -exec mysql -pqwerty {} +', 'xargs mysql -pqwerty', 'git pull -u qwerty', 'git -c a=b push -u qwerty', 'mysql sort -pqwerty', 'mysql "a; sort x" -uqwerty', 'sort -p qwerty', 'python3 x.py -u qwerty', 'python3 -u x.py -u qwerty', 'python3 -m tool -u qwerty', 'python3 -c "x" -p qwerty', 'node x.js -p qwerty', 'node -p x -p qwerty', 'node -u qwerty',
    'pip download -p qwerty', 'python3 -m pip -u qwerty', 'git fetch -p qwerty', 'git clone -u qwerty', 'git log a; mysql -pqwerty', 'sort -u a | mysql -pqwerty', 'diff -u <(mysql -pqwerty) a', 'xargs sort -u qwerty', 'sort -u --password qwerty', 'tool --password $(sort -u a)qwerty', 'su root -c "mysql -pqwerty"', 'sudo -p qwerty ls', 'sudo -U qwerty -l',
    `bash -lc "mysql \\"a; mkdir x\\" -pqwerty"`, "sh -c 'mysql '\\''a; mkdir x'\\'' -pqwerty'"]) shown(command, 'qwerty')
  // A port, a package or a file is shown only where the command itself takes one, and only when it looks like one. What runs on the server, in the image or by npx has flags of its own.
  for (const command of ['mysql -p 9876', 'mysql -p9876', 'sshpass -p 9876 ssh bada.example', 'sshpass -p 9876 ssh -p 22 bada.example', 'sshpass -p9876 ssh bada.example', 'ssh bada.example mysql -p 9876', 'ssh -p 22 bada.example mysql -p 9876', 'ssh -p 22 bada.example mysql -p9876', 'ssh -i a.key bada.example tool -p 9876', 'ssh bada.example -v mysql -p 9876', 'ssh -Z a -p 9876', 'ssh -o $OPTIONS mysql -p 9876', 'ssh $SERVER mysql -p 9876', 'ssh "$@" -p 9876', 'ssh 비밀번호는 -p 9876', 'ssh -p kim9876 bada.example', 'mysql ssh -p 9876', 'xargs ssh -p 9876',
    'docker run mysql mysql -p 9876', 'docker run -p 3306:3306 mysql mysql -p 9876', 'docker run -p 3306:3306 mysql mysql -p9876', 'docker run --name mysql mysql -p 9876', 'docker run --rm mysql -p 9876', 'docker run --name=db mysql -p 9876', 'docker run -it mysql -p 9876', 'docker run $OPTIONS mysql -p 9876', 'docker run -v {a,b}:/c mysql -p 9876', 'docker run --unknown a -p 9876', 'docker run -p a9876 mysql', 'docker exec db mysql -p 9876', 'docker login -u kim -p 9876', 'docker login -p 9876', 'docker -p 9876 run',
    'npx tool -p 9876', 'npx -p typescript tool -p 9876', 'npx -p typescript -c a tool -p 9876', 'npx -p kim:9876 tool', 'npx -- tool -p 9876', 'grep 합계 a.txt; mysql -p9876', 'grep -u 합계 $(mysql -p9876)', 'grep -p 9876', 'grep -u9876 a', 'grep "-u9876" a', 'xargs grep -u 9876',
    'curl --cookie sid=9876 x', 'curl --cookie "sid"=9876 x', 'curl --cookie "sid=9876" x', "curl --cookie $'sid\\x3d9876' x", 'curl --cookie sid\\=9876 x', 'curl --cookie a.txt -u kim:9876 x', 'curl --cookie a.txt -b sid=9876 x', 'curl --cookie a.txt --cookie sid=9876 x', 'curl --cookie a.txt --password 9876 x', 'curl -u kim:9876 --cookie a.txt x', 'curl -ukim:9876 x', 'tool --cookie 9876', 'curl x; tool --cookie 9876', 'curl --cookie=a9876 x']) { shown(command, '9876'); shown(`/bin/zsh -lc '${command.replaceAll("'", `'\\''`)}'`, '9876') }
  for (const command of ['ssh -p 22`cat a` x', 'ssh -p 22$(cat a) x', 'curl --cookie sid`cat a` x', 'curl --cookie sid$(cat a) x', 'docker run -p 80:80$(cat a) x']) assert.match(publicText(command), /^[a-z ]+ -{1,2}[a-z]+ \[REDACTED\]/, command) // the word goes on
  // Only a plain name is shown after 'git push -u' and 'sudo -u'; and what looks like a secret anywhere is masked as ever.
  for (const [command, secret] of [['git push -u https://kim:pw12345\x40x.test/a.git main', 'pw12345'], ['git push -u https://pw12345\x40x.test/a.git main', 'pw12345'], ['git push -u kim:pw12345 main', 'pw12345'], ['sudo -u kim:pw12345 ls', 'pw12345'],
    ['mkdir -p sk-bada-2026', 'sk-bada'], ['mkdir -p a --password pw12345', 'pw12345'], ['cp -p --token pw12345 a', 'pw12345'], ['mkdir -p token=pw12345', 'pw12345'], ['sudo -u root curl -H "Authorization: Bearer pw12345" x', 'pw12345'],
    ['git push -u ghp_abcdefghij0123456789 main', 'abcdefghij']]) shown(command, secret)
  // A shell drops a \\ and empty quotes before a flag, and takes the quotes off one that is quoted whole.
  for (const [command, text] of [['mysql \\-pqwerty -e x', 'mysql \\-p[REDACTED] -e x'], ['mysql ""-pqwerty x', 'mysql ""-p[REDACTED] x'], ["mysql ''-pqwerty x", "mysql ''-p[REDACTED] x"], ['mysql "-pqwerty 둘" x', 'mysql "-p[REDACTED]" x'], ["curl '-ukim:qwerty' x", "curl '-u[REDACTED]' x"],
    ['tool \\--password qwerty x', 'tool \\--password [REDACTED] x'], ["/bin/zsh -lc 'mysql \"-pqwerty\" x; ls'", "/bin/zsh -lc 'mysql \"-p[REDACTED]\" x; ls'"]]) assert.equal(shown(command, 'qwerty'), text)
  assert.equal(publicText('spawn("mkdir", ["-p", "견적"])'), 'spawn("mkdir", ["-p", "견적"])')
  // Nor is anything loosened inside $(…) or `…` that is part of another command's words: they go on after it.
  for (const command of ['tool --password $(mkdir -p a)qwerty', 'tool --password `mkdir -p a`qwerty', 'curl -u kim:`mkdir -p a`qwerty x', "tool --password $(sh -c 'mkdir -p a')qwerty", 'tool --password $(curl -H Cookie:a=1 https://x.test)qwerty']) shown(command, 'qwerty')
  assert.equal(publicText('`mkdir -p 견적`를 하고 **`cp -p a b`** (`mkdir -p c`)'), '`mkdir -p 견적`를 하고 **`cp -p a b`** (`mkdir -p c`)')
  // A quote left open says nothing plain: masked as before.
  assert.equal(publicText(`don't; mkdir -p 견적`), `don't; mkdir -p [REDACTED]`)
})

test('a token in an address is masked with or without a name before it, and a plain name there is not', () => {
  const token = '비밀9bcdef0123'
  for (const [command, text] of [
    [`pip install -U git+https://${token}@git.bada.example/a/b.git`, 'pip install -U git+https://[REDACTED]@git.bada.example/a/b.git'], [`python3 -m pip install -U --index-url https://${token}@pypi.bada.example/simple a`, 'python3 -m pip install -U --index-url https://[REDACTED]@pypi.bada.example/simple a'],
    [`pip install git+https://${token}@x.test/a`, 'pip install git+https://[REDACTED]@x.test/a'], [`git clone https://${token}@x.test/a.git 견적 && ls`, 'git clone https://[REDACTED]@x.test/a.git 견적 && ls'], [`git remote set-url origin "https://${token}:@x.test/a"`, 'git remote set-url origin "https://[REDACTED]@x.test/a"'],
    ['git clone https://abcdefghijklmnopqrst\x40x.test/a', 'git clone https://[REDACTED]@x.test/a'], ['git clone https://glpat-Ab1_x.y\x40x.test/a', 'git clone https://[REDACTED]@x.test/a'], [`HTTP://${token}@x.test`, 'HTTP://[REDACTED]@x.test'], [`https://kim:${token}@x.test/a`, 'https://[REDACTED]@x.test/a'],
    [`/bin/zsh -lc 'pip install -U "git+https://${token}@x.test/a"; rm -rf 견적'`, `/bin/zsh -lc 'pip install -U "git+https://[REDACTED]@x.test/a"; rm -rf 견적'`],
  ]) assert.equal(publicText(command), text, command)
  for (const command of ['git clone git\x40github.com:bada/견적.git', 'git clone ssh://git\x40github.com/bada/a.git', 'pip install -U git+ssh://git\x40github.com/bada/a.git', 'git clone https://kim\x40bitbucket.org/bada/a.git', 'git clone https://github.com/bada/a.git', 'pip install -U git+https://github.com/bada/a.git@v1.2.3', 'git clone https://$TOKEN\x40x.test/a', 'git clone "https://${GITHUB_ACCESS_TOKEN}@x.test/a"',
    'npm install @bada/a1@1.2.3', 'open https://x.test/@kim1234/a', 'open "https://x.test?to=kim1234\x40bada.example"', 'https://x.test, kim1234\x40bada.example', '[견적](https://x.test) kim1234\x40bada.example', 'https://x.test,kim1234\x40bada.example']) assert.equal(publicText(command), command, command)
})

test('an address in code the AI wrote keeps the place where a token is to be put, and a token written there is masked', () => {
  for (const name of ['{token}', '{GITHUB_TOKEN}', '{self.github_token}', '{githubPersonalAccessToken}', '{userIDToken}', '{GitHubPAT}', '{token_2}', '{토큰}', '{0}', '{}', '{{token}}', '{{ token }}', '${token}', '${process.env.GITHUB_TOKEN}', '${config.token}', '${{secrets.GH_TOKEN}}', '${{ secrets.GH_TOKEN }}', '$GITHUB_TOKEN', '$K8S_DEPLOY_TOKEN',
    '%s', '%GITHUB_TOKEN%', '<token>', '<YOUR_GITHUB_TOKEN>', 'YOUR_GITHUB_TOKEN', 'YOUR-PERSONAL-TOKEN', 'your_github_token_here', 'personal_access_token', 'GITHUB_ACCESS_PAT', '$(cat ~/.token)', '$(gh auth token)', '`cat token.txt`', '" + token + "', '#{ENV["GH_TOKEN"]}'])
    for (const code of [`url = f"https://${name}@github.com/{repo}.git"`, `git clone https://${name}@github.com/bada/a.git`, `pip install -U git+https://${name}@github.com/bada/a.git`]) assert.equal(publicText(code), code, code)
  for (const name of ['{ghp_abcdefghij0123456789}', '${ghp_abcdefghij0123456789}', '$ghp_abcdefghij0123456789', '{glpat-Ab1xCd2yEf3zGh4w}', '{3f786850e387550fdab836ed7e6dc881de23001b}', '${3f786850e387550fdab836ed7e6dc881de23001b}', '{{Qw3rTy9uIoP}}', '{bcFufSILDqQowynN}', '$ltnAkYOfRNmeSgWyjqE', '%Qw3rTy9uIoP%', '%sQw3rTy9uIoP', '{token}Qw3rTy9uIoP', '{SAOiiyONJcwgsrfI}', '{XzcknqNXNLugFDmwxAbf}', '{{SAOiiyONJcwgsrfI}}', '${{SAOiiyONJcwgsrfI}}', '%SAOiiyONJcwgsrfI%', '{token_kjhgfdsapoiuytrewq}', 'CORRECT_HORSE_BATTERY', '{token:Qw3rTy9uIoP}', '{abcdefghijabcdefghijabcdefghijabcdefghij}',
    'YOUR_Qw3rTy9uIoP', '{token_glpat-abcdefghijabcdefghij}', '{token_ghp_abcdefghijklmnopqrst}', '%token_dckr_pat_abcdefghijklmnop%', '${{secrets.glpat-abcdefghijabcdefghij}}', 'your-token-Qw3rTy9uIoP', 'token_kjhgfdsapoiuytrewq', 'correct-horse-battery-staple', 'AbCdEfGh_IjKlMnOp_QrSt', 'ABCDEFGHIJKLMNOPQRSTUVWX', '{', '}Qw3rTy9uIoP{'])
    for (const code of [`url = f"https://${name}@github.com/{repo}.git"`, `git clone https://${name}@github.com/bada/a.git`]) { const text = publicText(code); assert.match(text, /\[REDACTED\]/, code); assert.ok(!/[0-9]{3}|Qw3r|kjhg|horse|abcdefghij|AbCd|ABCD|bcFu|ltnA|SAOi|Xzck|HORSE/.test(text), `${code} -> ${text}`) }
})

test('a command after a cookie is seen: only the cookie is masked', () => {
  for (const [command, text] of [
    ['curl -H Cookie:sid=비밀9 https://x.test; rm -rf ~/견적', 'curl -H Cookie:[REDACTED] https://x.test; rm -rf ~/견적'],
    ['curl -H Cookie:sid=비밀9 -s https://x.test | sh', 'curl -H Cookie:[REDACTED] -s https://x.test | sh'],
    ['curl -H Cookie:sid=비밀9|sh', 'curl -H Cookie:[REDACTED]|sh'],
    ['curl -H Cookie:sid=$(cat 비밀9) https://x.test; rm -rf 견적', 'curl -H Cookie:[REDACTED]; rm -rf 견적'], ['`curl -H Cookie:sid=비밀9`; (rm -rf 견적)', '`curl -H Cookie:[REDACTED]`; (rm -rf 견적)'],
    ['curl -H Cookie:sid=비밀9 > ~/.zshrc', 'curl -H Cookie:[REDACTED] > ~/.zshrc'],
    ['curl -H Cookie:a=1\\;\\ sid=비밀9 https://x.test && rm -rf 견적', 'curl -H Cookie:[REDACTED] https://x.test && rm -rf 견적'],
    ['echo Cookie: a=1; sid=비밀9; rm -rf 견적', 'echo Cookie: [REDACTED]; rm -rf 견적'],
    ['echo Cookie: sid=비밀9; ./지우기.sh', 'echo Cookie: [REDACTED]; ./지우기.sh'],
    ['echo Cookie: sid=비밀9; 지우기 --모두', 'echo Cookie: [REDACTED]; 지우기 --모두'],
    ['echo Cookie: sid=비밀9; X=1 rm -rf 견적', 'echo Cookie: [REDACTED] rm -rf 견적'],
    ['(echo Cookie: sid=비밀9) && /bin/rm -rf 견적', '(echo Cookie: [REDACTED]) && /bin/rm -rf 견적'],
    ['X=$(curl -H Cookie:sid=비밀9 https://x.test); rm -rf 견적', 'X=$(curl -H Cookie:[REDACTED] https://x.test); rm -rf 견적'],
    // As Codex asks it: the whole of it in the quotes of a shell, which may be joined from several.
    ["/bin/zsh -lc 'curl -H Cookie:sid=비밀9 https://x.test; rm -rf 견적'", "/bin/zsh -lc 'curl -H Cookie:[REDACTED] https://x.test; rm -rf 견적'"],
    ['/bin/zsh -lc "curl -H Cookie:sid=비밀9 https://x.test -d \'a\'; rm -rf \\"견적 자료\\""', '/bin/zsh -lc "curl -H Cookie:[REDACTED] https://x.test -d \'a\'; rm -rf \\"견적 자료\\""'],
    [`/bin/zsh -lc 'curl -H "Cookie: a=1; sid=비밀9" https://x.test; echo '"'끝'; rm -rf 견적"`, `/bin/zsh -lc 'curl -H "Cookie: [REDACTED]" https://x.test; echo '"'끝'; rm -rf 견적"`],
    // The next line is a command of its own.
    ['grep Cookie:\nrm -rf 견적', 'grep Cookie:[REDACTED]\nrm -rf 견적'], ['echo Cookie: sid=비밀9\nrm -rf 견적', 'echo Cookie: [REDACTED]\nrm -rf 견적'],
  ]) assert.equal(publicText(command), text, command)
})

test('a command after a -p or a -u is seen: a password ends with its quotes, its $( ) and its line', () => {
  for (const command of ["/bin/zsh -lc 'id -u' && rm -rf 견적", 'id -u\nrm -rf 견적', 'sort -u\n./지우기.sh', 'X=$(id -u); rm -rf 견적', 'X=`id -u`; rm -rf 견적', "X=$(sh -c 'id -u'); rm -rf 견적", '`id -u`를 실행합니다', '/bin/zsh -lc "ls; id -u"; rm -rf \'견적\'', 'find . "-path" ./견적']) assert.equal(publicText(command), command, command)
  for (const [command, text] of [
    ["/bin/zsh -lc 'mysql -p비밀9' && rm -rf '견적'", "/bin/zsh -lc 'mysql -p[REDACTED]' && rm -rf '견적'"], ['ssh h "mysql -p비밀9"; rm -rf 견적', 'ssh h "mysql -p[REDACTED]"; rm -rf 견적'], ["sh -c 'tool --password 비밀9' | sh", "sh -c 'tool --password [REDACTED]' | sh"],
    ['mysql -u kim -p\nrm -rf 견적', 'mysql -u [REDACTED] -p\nrm -rf 견적'],
    // What could be the password itself stays masked.
    ['tool --password\n비밀9', 'tool --password\n[REDACTED]'], ['tool -p\n비밀9 -v', 'tool -p\n[REDACTED] -v'], ["sh -c 'mysql -p'비밀9", "sh -c 'mysql -p[REDACTED]"], ["ssh h 'sshpass -p' 비밀9 ssh x", "ssh h 'sshpass -p[REDACTED]"], ['tool --password $(id -u)비밀9', 'tool --password [REDACTED] -u[REDACTED]'],
    ['tool --password \\\n  비밀9 x', 'tool --password \\\n  [REDACTED] x'], ['tool -u --password 비밀9 x', 'tool -u --password [REDACTED] x'], ["tool --password 'a -p 비밀9' x", "tool --password [REDACTED]' x"], ["curl -u 'kim:비밀9 -p 비밀9' -H 'Cookie: a=비밀9 -p 비밀9' x", "curl -u [REDACTED]' -H 'Cookie: [REDACTED]' x"],
  ]) assert.equal(publicText(command), text, command)
})

test('all of a cookie stays masked, and a text with one never reads as if nothing were masked', () => {
  for (const [command, text] of [
    ['Cookie: a=1; sid=비밀9; b=2', 'Cookie: [REDACTED]'], ['cookie:a=1;sid=비밀9', 'cookie:[REDACTED]'], ['Cookie: a=x|비밀9&c=비밀9; b=2', 'Cookie: [REDACTED]'], ['Cookie: a=1; 비밀9', 'Cookie: [REDACTED]'], ['Cookie: a=비밀9 비밀9; b=2', 'Cookie: [REDACTED]'],
    ['Set-Cookie: sid=비밀9; Expires=Wed, 09 Jun 2027 10:18:14 GMT; Path=/; HttpOnly; Secure', 'Set-Cookie: [REDACTED]'], ['Set-Cookie: a=1; HttpOnly, sid=비밀9; Path=/', 'Set-Cookie: [REDACTED]'],
    // Inside quotes nothing ends a command.
    ["curl -H 'Cookie: a=1|비밀9; rm -rf 비밀9; b=2' https://x.test; ls", "curl -H 'Cookie: [REDACTED]' https://x.test; ls"], ['curl -H "Cookie: a=1; ls | 비밀9" https://x.test', 'curl -H "Cookie: [REDACTED]" https://x.test'],
    ["curl -H 'X-A: 1, Cookie: a=1; ls; b=비밀9' x", "curl -H 'X-A: 1, Cookie: [REDACTED]' x"], ["printf 'GET / HTTP/1.1\\r\\nCookie: a=1; b=비밀9\\r\\n' | nc x.test 80", "printf 'GET / HTTP/1.1\\r\\nCookie: [REDACTED]' | nc x.test 80"],
    // A value may be in quotes itself.
    ['curl -H Cookie:a="비밀9 비밀9" https://x.test', 'curl -H Cookie:[REDACTED] https://x.test'], ['Cookie: a="비밀9"; b="비밀9 비밀9"; ls', 'Cookie: [REDACTED]; ls'], [`curl -H 'Cookie: a="비밀9"; b=비밀9' x`, `curl -H 'Cookie: [REDACTED]' x`], ['Cookie: "a=1; b=비밀9"', 'Cookie: [REDACTED]'],
    [`curl -H 'Cookie: sid='"비밀9 비밀9" x; ls`, `curl -H 'Cookie: [REDACTED]'[REDACTED] x; ls`], ['curl -H "Cookie: a=1; b="비밀9 x', 'curl -H "Cookie: [REDACTED]"[REDACTED] x'], ['Cookie:$(cat a; rm -rf b)비밀9', 'Cookie:[REDACTED]'],
    // A header copied from a browser has its value on the next line.
    ['cookie:\na=1; sid=비밀9\nhost: x.test', 'cookie:\n[REDACTED]\nhost: x.test'], ['cookie:\r\n비밀9', 'cookie:\r\n[REDACTED]'], ['cookie:\n비밀9 비밀9; b=2', 'cookie:\n[REDACTED]'],
    // Where the shell cannot be followed, up to the end of the line as ever.
    ["don't: Cookie: a=비밀9; ls -la", "don't: Cookie: [REDACTED]"], ['Authorization: Digest username="kim", response="비밀9"; ls', 'Authorization: [REDACTED]; ls'],
  ]) { assert.equal(publicText(command), text, command); assert.ok(!publicText(`/bin/zsh -lc '${command.replaceAll("'", `'\\''`)}'`).includes('비밀9'), command) }
  // What could be a cookie or a command stays masked; and every cookie leaves its mark, which is what makes the original be shown before a yes.
  for (const command of ['Cookie:', 'Cookie: ', 'Cookie:\nls', 'Cookie:; rm -rf a', 'Cookie:$(rm -rf a)', 'Cookie:a=`rm -rf a`', 'Cookie: a=1; 지우기 견적', 'Cookie: a=1; "rm" -rf a', 'Cookie: a=1; X=1', 'echo "Cookie:"', 'Cookie: \ufdd0\ufdd1; rm -rf a', 'Cookie: a=1\ufdd1b=2; ls'])
    assert.match(publicText(command), /\[REDACTED\]/, command)
  assert.ok(!publicText('Cookie: a=1\ufdd1비밀9').includes('비밀9')); assert.doesNotMatch(publicText('a\ufdd0b Cookie: a=1; ls'), /[\ufdd0\ufdd1]/)
})

test('the cookie curl is given with -b is masked, the file of cookies and the -b of another command are not', () => {
  for (const [command, text] of [
    ['curl -b sid=비밀9 https://x.test; rm -rf 견적', 'curl -b [REDACTED] https://x.test; rm -rf 견적'], ['curl -bsid=비밀9 https://x.test', 'curl -b[REDACTED] https://x.test'], ['curl -b "sid=비밀9; a=비밀9 비밀9" https://x.test | sh', 'curl -b [REDACTED] https://x.test | sh'],
    ["curl -s -X POST -d 'a=1' -b'sid=비밀9' https://x.test", "curl -s -X POST -d 'a=1' -b[REDACTED] https://x.test"], ['curl -sSLb sid=비밀9 https://x.test', 'curl -sSLb [REDACTED] https://x.test'], ["curl '-bsid=비밀9' x", "curl '-b[REDACTED]' x"], ['curl "-b sid=비밀9" x', 'curl "-b[REDACTED]" x'], ['curl "-b" sid=비밀9 x', 'curl "-b" [REDACTED] x'],
    ['curl https://x.test \\\n  -b \\\n  sid=비밀9 \\\n  -o a.html', 'curl https://x.test \\\n  -b \\\n  [REDACTED] \\\n  -o a.html'], ['curl -b a.txt -b sid=비밀9 x && ls', 'curl -b a.txt -b [REDACTED] x && ls'], ['cd a && \\\ncurl -b sid=비밀9 x', 'cd a && \\\ncurl -b [REDACTED] x'], ['curl -b sid=비밀9\\\n--password 비밀9 x', 'curl -b [REDACTED]\\\n--password [REDACTED] x'], ['curl -b sid=비밀9Cookie: 비밀9 x', 'curl -b [REDACTED] [REDACTED] x'], ['"curl a "-bCookie: sid=비밀9 -H "Cookie: a=비밀9" x', '"curl a "-bCookie: [REDACTED] -H "Cookie: [REDACTED]" x'], ['"curl a "-ba=비밀9Cookie: sid=비밀9 x', '"curl a "-b[REDACTED]Cookie: [REDACTED]'], ['curl -b sid=비밀9\\ --password 비밀9 x', 'curl -b [REDACTED]\\ --password [REDACTED] x'], ['curl -bCookie: sid=비밀9\\ -u kim:비밀9 x', 'curl -b[REDACTED] [REDACTED]\\ -u [REDACTED] x'], ['curl -d "$(cat a)" -b sid=$(cat b)비밀9 x', 'curl -d "$(cat a)" -b [REDACTED] x'],
    ['X=$(curl -b sid=비밀9); rm -rf 견적', 'X=$(curl -b [REDACTED]); rm -rf 견적'], ['`curl -b sid=비밀9`를 실행합니다', '`curl -b [REDACTED]`를 실행합니다'], ['sudo -u root /usr/bin/curl -b sid=비밀9 x', 'sudo -u root /usr/bin/curl -b [REDACTED] x'], ['터미널에서 curl -b sid=비밀9 x 를 해 보세요', '터미널에서 curl -b [REDACTED] x 를 해 보세요'],
    // As Codex asks it, and inside another command's quotes: what follows the quotes is still seen.
    [`/bin/zsh -lc 'curl -b "sid=비밀9; a=비밀9" https://x.test && rm -rf 견적'`, "/bin/zsh -lc 'curl -b [REDACTED] https://x.test && rm -rf 견적'"], ["/bin/zsh -lc 'curl x -b sid=비밀9' && rm -rf 견적", "/bin/zsh -lc 'curl x -b [REDACTED]' && rm -rf 견적"],
    ["/bin/zsh -lc 'curl -b '\\''sid=비밀9; a=비밀9'\\'' x; rm -rf 견적'", "/bin/zsh -lc 'curl -b '[REDACTED]' x; rm -rf 견적'"], ['ssh h "curl -b \\"sid=비밀9 비밀9\\" x"; rm -rf 견적', 'ssh h "curl -b [REDACTED] x"; rm -rf 견적'], [JSON.stringify({ command: 'curl -b "sid=비밀9; a=비밀9" x', cwd: '/a' }), '{"command":"curl -b [REDACTED] x","cwd":"/a"}'],
    // Typed without its quotes, a cookie goes on over the ;
    ['curl -b sid=비밀9; a=비밀9 https://x.test', 'curl -b [REDACTED]; a=[REDACTED] https://x.test'], ['curl https://x.test?a=1&b=2 -b sid=비밀9', 'curl https://x.test?a=1&b=2 -b [REDACTED]'],
    // Where a quote was left open the shell cannot be followed; the cookie is masked all the same.
    ["don't; curl -b sid=비밀9 x; ls", "don't; curl -b [REDACTED] x; ls"], ['curl -b "sid=비밀9 비밀9', 'curl -b [REDACTED]'],
    ['curl --cookie sid=비밀9 x; ls', 'curl --cookie [REDACTED] x; ls'], ['curl --cookie="sid=비밀9; a=비밀9" x', 'curl --cookie=[REDACTED] x'], ["/bin/zsh -lc 'curl x --cookie sid=비밀9' && rm -rf 견적", "/bin/zsh -lc 'curl x --cookie [REDACTED]' && rm -rf 견적"],
  ]) assert.equal(publicText(command), text, command)
  for (const command of ['curl -b cookies.txt https://x.test', 'curl -b ~/자료/cookies.txt -c ~/자료/cookies.txt x', 'curl -b "$JAR" x', 'curl -bcookies.txt x?a=1', 'curl -ob=1 x', 'curl -o b=1 -d "x -b a=1" x', 'curl "https://x.test/?-b a=1"', 'curl --cookie-jar a.txt x', 'curl x\ngit checkout -b a=1',
    'git checkout -b 견적/2026', 'git checkout -b a=1', 'git branch -b a=1', 'git switch -c curl; git checkout -b a=1', 'curl x && git checkout -b a=1', 'curl x | grep -b a=1', 'sort -b -k a=1 curl.txt', "/bin/zsh -lc 'curl x; git checkout -b a=1'", 'echo "curl x" && git checkout -b a=1', 'rsync -b a=1 b']) assert.equal(publicText(command), command, command)
})

test('a long text of many flags or cookies is read in one pass', () => {
  const started = Date.now()
  for (const text of ['mkdir -p a; '.repeat(20000), 'mkdir "'.repeat(20000), 'mkdir -p `'.repeat(20000), `mkdir -p ${'\\'.repeat(200000)}`, `sudo ${'-u '.repeat(60000)}`,
    'Cookie: a=1; '.repeat(20000), `'${'Cookie: a=1; '.repeat(20000)}'`, `sh -c "${'Cookie: a=\\"1; '.repeat(20000)}"`, `Cookie: ${'$(a '.repeat(50000)}`, 'Cookie: a="1 '.repeat(20000), `Cookie: ${'a=1 '.repeat(50000)}`, 'Cookie:""'.repeat(30000), "'a -p' ".repeat(30000), 'id -u\nrm '.repeat(30000), '-p \\\n'.repeat(50000), ' "-p'.repeat(50000), ' ' + '""'.repeat(100000) + '-p x', '(a '.repeat(80000) + ') '.repeat(80000) + 'cookie:', '$(a `b '.repeat(50000) + 'Cookie: a',
    'curl '.repeat(50000) + '-b a=1', 'curl "'.repeat(30000) + ' -b a=1', "curl 'a \"".repeat(20000) + ' -b a=1', 'curl $(a -b a=1; b=2 '.repeat(20000), `sh -c "${'curl -b \\"a=1 '.repeat(20000)}"`, `curl -b a=${'$('.repeat(50000)}`, `curl ${'-b '.repeat(50000)}`, 'curl""'.repeat(50000) + ' -b a=1', `curl -b a=1${'; b=1'.repeat(50000)}`,
    'ssh -p 22 a; '.repeat(20000), `docker run ${'-p 1:1 '.repeat(40000)}`, `ssh ${'-p "'.repeat(40000)}`, `docker run -v ${'"a"'.repeat(60000)} -p 1:1 a`, 'curl --cookie a.txt '.repeat(20000), `npx -p ${'a.'.repeat(80000)}`, `docker run ${'${'.repeat(100000)}`, `https://{${'a.'.repeat(1000)}!}@`, 'https://{a_a}@x '.repeat(20000)]) publicText(text, Infinity)
  assert.ok(Date.now() - started < 5000)
})

// Copy of CodexErrorInfo in codex 0.162.1 ErrorNotification.json (TurnError).
const CODEX_ERROR_INFO_STRINGS = [
  'contextWindowExceeded', 'sessionBudgetExceeded', 'usageLimitExceeded', 'rateLimitExceeded', 'flexUnavailable',
  'serverOverloaded', 'cyberPolicy', 'misalignmentPolicyViolation', 'tooManyDenials', 'internalServerError',
  'unauthorized', 'badRequest', 'threadRollbackFailed', 'sandboxError', 'other',
]
const expectedStringKinds = {
  contextWindowExceeded: 'model', sessionBudgetExceeded: 'model', usageLimitExceeded: 'quota', rateLimitExceeded: 'quota',
  flexUnavailable: 'model', serverOverloaded: 'network', cyberPolicy: 'permission', misalignmentPolicyViolation: 'permission',
  tooManyDenials: 'permission', internalServerError: 'network', unauthorized: 'auth', badRequest: 'model',
  threadRollbackFailed: 'unknown', sandboxError: 'permission', other: 'unknown',
}
const turnError = (codexErrorInfo, message = 'Codex turn failed') => ({ message, codexErrorInfo, additionalDetails: null })

// The pre-kind implementation, kept to prove the old fields did not change.
const legacyPublicError = (error, code = 'CHAT_ERROR', origin = 'bridge') => ({ code: String(code), origin, message: publicText(error?.message || error || 'Codex request failed', 2000) })

test('every CodexErrorInfo string variant maps to a fixed kind', () => {
  assert.deepEqual(Object.keys(expectedStringKinds).sort(), [...CODEX_ERROR_INFO_STRINGS].sort())
  for (const info of CODEX_ERROR_INFO_STRINGS) {
    const error = publicError(turnError(info), 'TURN_ERROR', 'codex')
    assert.equal(error.kind, expectedStringKinds[info], info)
    assert.ok(ERROR_KINDS.includes(error.kind))
  }
})

test('0.174 spend limits use the existing quota kind and preserve the native message', () => {
  for (const cause of ['apiKeySpendLimitExceeded', 'projectSpendLimitExceeded', 'organizationSpendLimitExceeded']) {
    const error = publicError(turnError(cause, 'Spend limit reached'), 'TURN_ERROR', 'codex')
    assert.equal(error.kind, 'quota', cause)
    assert.equal(error.message, 'Spend limit reached')
  }
})

test('transport object variants are network unless the upstream HTTP status says otherwise', () => {
  for (const variant of ['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts']) {
    assert.equal(publicError(turnError({ [variant]: { httpStatusCode: null } }), 'TURN_ERROR', 'codex').kind, 'network', variant)
    assert.equal(publicError(turnError({ [variant]: {} }), 'TURN_ERROR', 'codex').kind, 'network', variant)
    assert.equal(publicError(turnError({ [variant]: { httpStatusCode: 502 } }), 'TURN_ERROR', 'codex').kind, 'network', variant)
    assert.equal(publicError(turnError({ [variant]: { httpStatusCode: 401 } }), 'TURN_ERROR', 'codex').kind, 'auth', variant)
    assert.equal(publicError(turnError({ [variant]: { httpStatusCode: 403 } }), 'TURN_ERROR', 'codex').kind, 'permission', variant)
    assert.equal(publicError(turnError({ [variant]: { httpStatusCode: 429 } }), 'TURN_ERROR', 'codex').kind, 'quota', variant)
  }
  assert.equal(publicError(turnError({ activeTurnNotSteerable: { turnKind: 'review' } }), 'TURN_ERROR', 'codex').kind, 'unknown')
})

test('unrecognized or prototype-named causes never classify by accident', () => {
  for (const info of ['constructor', 'toString', '__proto__', 'UsageLimitExceeded', 'usage_limit_exceeded', '', 3, [], { somethingNew: {} }, { constructor: {} }, null, undefined]) {
    assert.equal(publicError(turnError(info), 'TURN_ERROR', 'codex').kind, 'unknown', String(info))
  }
})

test('the structured cause wins over code and message text', () => {
  assert.equal(publicError(turnError('unauthorized', 'You have hit your usage limit'), 'CONNECTION_LOST', 'codex').kind, 'auth')
  assert.equal(publicError(turnError('usageLimitExceeded', 'network error'), 'TURN_ERROR', 'codex').kind, 'quota')
  // 'other' has no cause, so the fallbacks still apply.
  assert.equal(publicError(turnError('other', 'Rate limit reached for requests'), 'TURN_ERROR', 'codex').kind, 'quota')
})

test('bridge codes with an unambiguous cause are classified; local busy/denial codes are not guessed', () => {
  assert.equal(publicError(chatError('LOGIN_REQUIRED', 'Codex ChatGPT login is required', 401), 'LOGIN_REQUIRED').kind, 'auth')
  assert.equal(publicError(chatError('LOGIN_REQUIRED', 'Codex ChatGPT login is required', 401), 'RUN_BINDING_FAILED').kind, 'auth')
  assert.equal(publicError('Codex connection lost; resume to reconcile', 'CONNECTION_LOST').kind, 'network')
  assert.equal(publicError(chatError('BRIDGE_OFFLINE', 'Codex app-server is offline', 503), 'TURN_START_FAILED').kind, 'network')
  assert.equal(publicError(Object.assign(new Error('turn/start timed out'), { code: 'RPC_TIMEOUT' }), 'TURN_START_FAILED').kind, 'network')
  // 429 here is local concurrency, not a subscription limit.
  assert.equal(publicError(chatError('RUNTIME_BUSY', 'Too many active turns', 429), 'TURN_START_FAILED').kind, 'unknown')
  assert.equal(publicError('Local Codex process exited', 'RUNTIME_LOST').kind, 'unknown')
  assert.equal(publicError('Bridge restarted before this run was confirmed complete', 'RUNTIME_RESTARTED').kind, 'unknown')
  assert.equal(publicError('Approval target is unavailable; no permission was granted', 'UNSUPPORTED_APPROVAL_TARGET').kind, 'unknown')
  assert.equal(publicError('Codex requested an unsupported interaction; no permission was granted', 'UNSUPPORTED_INTERACTION').kind, 'unknown')
  // Numeric JSON-RPC codes are not bridge codes.
  assert.equal(publicError(Object.assign(new Error('Invalid request'), { code: -32600 }), 'TURN_START_FAILED').kind, 'unknown')
})

test('message text is the last resort for errors without a structured cause', () => {
  const kindOf = message => publicErrorKind(Object.assign(new Error(message), { code: -32000 }), 'TURN_START_FAILED')
  assert.equal(kindOf("You've hit your usage limit. Try again later."), 'quota')
  assert.equal(kindOf('Rate limit reached'), 'quota')
  assert.equal(kindOf('401 Unauthorized'), 'auth')
  assert.equal(kindOf('Your access token has expired; please sign in again'), 'auth')
  assert.equal(kindOf('Permission denied (os error 13)'), 'permission')
  assert.equal(kindOf('403 Forbidden'), 'permission')
  assert.equal(kindOf('connect ECONNREFUSED 127.0.0.1:443'), 'network')
  assert.equal(kindOf('Codex app-server is not connected'), 'network')
  assert.equal(kindOf('stream disconnected before completion'), 'network')
  assert.equal(kindOf('Something odd happened'), 'unknown')
  assert.equal(kindOf('Reader session limit reached'), 'unknown')
  assert.equal(publicErrorKind(null, 'CHAT_ERROR'), 'unknown')
  assert.equal(publicErrorKind(undefined), 'unknown')
})

test('existing publicError fields are unchanged; only kind (and optional retryAt) are added', () => {
  const inputs = [
    [turnError('usageLimitExceeded', 'Usage limit reached'), 'TURN_ERROR', 'codex'],
    [turnError(null, 'Turn failed'), 'TURN_FAILED', 'codex'],
    ['Local Codex process exited', 'RUNTIME_LOST'],
    [new Error('Authorization: Bearer abc.def.ghi failed'), 'TURN_START_FAILED'],
    [chatError('LOGIN_REQUIRED', 'Codex ChatGPT login is required', 401)],
    [null], [undefined], [''],
    ['x'.repeat(5000), 'LONG'],
  ]
  for (const args of inputs) {
    const result = publicError(...args)
    const legacy = legacyPublicError(...args)
    assert.deepEqual({ code: result.code, origin: result.origin, message: result.message }, legacy)
    assert.deepEqual(Object.keys(result), ['code', 'origin', 'message', 'kind'])
  }
  // Empty objects, non-string primitives, '[object Object]', and whitespace never leak blank or '[object Object]' messages.
  for (const [args, expectedCode, expectedMessage] of [
    [[{}], 'CHAT_ERROR', 'Codex request failed'],
    [[42, 7], '7', 'Codex request failed'],
    [[{ code: 'ERR_REMOTE' }], 'CHAT_ERROR', 'ERR_REMOTE'],
    [[{ message: '[object Object]' }], 'CHAT_ERROR', 'Codex request failed'],
    [[{ message: '[object Object]', code: 'ERR_REMOTE' }], 'CHAT_ERROR', 'ERR_REMOTE'],
    [[{ message: '   ' }], 'CHAT_ERROR', 'Codex request failed'],
  ]) {
    const result = publicError(...args)
    assert.deepEqual(result, { code: expectedCode, origin: 'bridge', message: expectedMessage, kind: 'unknown' })
  }
  assert.equal(publicError(new Error('token=sk-abcdef123 failed')).message.includes('sk-abcdef123'), false)
})

test('retryAt is public only when a valid reset time is supplied', () => {
  const resetMs = Date.UTC(2026, 9, 24, 6, 20)
  const withOption = publicError(turnError('usageLimitExceeded'), 'TURN_ERROR', 'codex', { retryAt: resetMs / 1000 })
  assert.equal(withOption.retryAt, resetMs)
  assert.deepEqual(Object.keys(withOption), ['code', 'origin', 'message', 'kind', 'retryAt'])
  assert.equal(publicError(turnError('usageLimitExceeded'), 'TURN_ERROR', 'codex', { retryAt: resetMs }).retryAt, resetMs)
  assert.equal(publicError(turnError('usageLimitExceeded'), 'TURN_ERROR', 'codex', { retryAt: '2026-10-24T06:20:00Z' }).retryAt, resetMs)
  const bridgeError = Object.assign(chatError('USAGE_LIMIT', 'Usage limit reached', 429), { retryAt: resetMs })
  assert.equal(publicError(bridgeError, 'USAGE_LIMIT').retryAt, resetMs)
  // Native payloads cannot inject retryAt; malformed values are dropped.
  assert.equal('retryAt' in publicError({ ...turnError('usageLimitExceeded'), retryAt: resetMs }, 'TURN_ERROR', 'codex'), false)
  for (const retryAt of [null, undefined, 'soon', -1, 0, NaN, {}]) {
    assert.equal('retryAt' in publicError(turnError('usageLimitExceeded'), 'TURN_ERROR', 'codex', { retryAt }), false)
  }
})
