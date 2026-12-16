#!/bin/bash
# PreToolUse:Bash hook — block destructive git for ALL subagents.
# Main session (user via Claude) is unrestricted — they're the operator.
# Fail-safe on valid JSON object when subagent_type is missing/empty/"main" → allow.
# Fail-closed on malformed/non-object JSON, missing jq, or invalid tool_input → block (exit 2).

set -u

if ! command -v jq >/dev/null 2>&1; then
  printf '%s\n' "Blocked: jq is required by agent-bash-guard.sh (fail-closed)." >&2
  exit 2
fi

INPUT=$(cat)
if [[ -z "$INPUT" ]]; then
  printf '%s\n' "Blocked: Empty hook input JSON (fail-closed)." >&2
  exit 2
fi

VERDICT=$(jq -r -s '
  def basename:
    if contains("/") then (split("/") | last) else . end;

  def is_env_assign:
    test("^[A-Za-z_][A-Za-z0-9_]*=");

  def decode_ansi_c($chars; $start):
    ($chars | length) as $n
    | def hexval($c):
        if $c >= 48 and $c <= 57 then $c - 48
        elif $c >= 65 and $c <= 70 then $c - 55
        elif $c >= 97 and $c <= 102 then $c - 87
        else -1 end;
      def is_oct($c): $c >= 48 and $c <= 55;
      def parse_hex($i; $count; $acc):
        if $count == 0 then { ok: true, val: $acc, next: $i }
        elif $i >= $n then { ok: false, val: 0, next: $i }
        else
          hexval($chars[$i]) as $v
          | if $v < 0 then { ok: false, val: 0, next: $i }
            else parse_hex($i + 1; $count - 1; $acc * 16 + $v) end
        end;
      def parse_oct($i; $left; $acc):
        if $left == 0 or $i >= $n or (is_oct($chars[$i]) | not) then { val: ($acc % 256), next: $i }
        else parse_oct($i + 1; $left - 1; $acc * 8 + ($chars[$i] - 48))
        end;
      def step($i; $acc):
        if $i >= $n then { out: $acc, next: $i }
        elif $chars[$i] == 39 then { out: $acc, next: ($i + 1) }
        elif $chars[$i] == 92 and ($i + 1) < $n then
          $chars[$i + 1] as $e
          | if $e == 120 and ($i + 2) < $n and (hexval($chars[$i + 2]) >= 0) then
              if ($i + 3) < $n and (hexval($chars[$i + 3]) >= 0) then
                step($i + 4; $acc + [hexval($chars[$i + 2]) * 16 + hexval($chars[$i + 3])])
              else
                step($i + 3; $acc + [hexval($chars[$i + 2])])
              end
            elif $e == 117 then
              parse_hex($i + 2; 4; 0) as $h
              | if $h.ok and ($h.val < 55296 or $h.val > 57343) then step($h.next; $acc + [$h.val])
                else step($i + 2; $acc + [$e]) end
            elif $e == 85 then
              parse_hex($i + 2; 8; 0) as $h
              | if $h.ok and $h.val <= 1114111 and ($h.val < 55296 or $h.val > 57343) then step($h.next; $acc + [$h.val])
                else step($i + 2; $acc + [$e]) end
            elif is_oct($e) then
              parse_oct($i + 1; 3; 0) as $o
              | step($o.next; $acc + [$o.val])
            elif $e == 110 then step($i + 2; $acc + [10])
            elif $e == 116 then step($i + 2; $acc + [9])
            elif $e == 114 then step($i + 2; $acc + [13])
            elif $e == 97 then step($i + 2; $acc + [7])
            elif $e == 98 then step($i + 2; $acc + [8])
            elif $e == 101 or $e == 69 then step($i + 2; $acc + [27])
            elif $e == 102 then step($i + 2; $acc + [12])
            elif $e == 118 then step($i + 2; $acc + [11])
            else step($i + 2; $acc + [$e])
            end
        else step($i + 1; $acc + [$chars[$i]])
        end;
      step($start; []) | { text: (.out | implode), next: .next };

  # Extract $(...) starting at index after "$(".
  def extract_dollar_paren($chars; $start):
    ($chars | length) as $n
    | def step($i; $depth; $q; $acc):
        if $i >= $n then { text: ($acc | implode), next: $i }
        else
          $chars[$i] as $c
          | if $q == 1 then
              if $c == 39 then step($i + 1; $depth; 0; $acc + [$c])
              else step($i + 1; $depth; 1; $acc + [$c]) end
            elif $q == 2 then
              if $c == 92 and ($i + 1) < $n then step($i + 2; $depth; 2; $acc + [$c, $chars[$i + 1]])
              elif $c == 34 then step($i + 1; $depth; 0; $acc + [$c])
              else step($i + 1; $depth; 2; $acc + [$c]) end
            else
              if $c == 92 and ($i + 1) < $n then step($i + 2; $depth; 0; $acc + [$c, $chars[$i + 1]])
              elif $c == 39 then step($i + 1; $depth; 1; $acc + [$c])
              elif $c == 34 then step($i + 1; $depth; 2; $acc + [$c])
              elif $c == 40 then step($i + 1; $depth + 1; 0; $acc + [$c])
              elif $c == 41 then
                if $depth == 1 then { text: ($acc | implode), next: ($i + 1) }
                else step($i + 1; $depth - 1; 0; $acc + [$c]) end
              else step($i + 1; $depth; 0; $acc + [$c])
              end
            end
        end;
      step($start; 1; 0; []);

  # Extract `...` starting at index after "`".
  def extract_backtick($chars; $start):
    ($chars | length) as $n
    | def step($i; $acc):
        if $i >= $n then { text: ($acc | implode), next: $i }
        elif $chars[$i] == 92 and ($i + 1) < $n then
          if ($chars[$i + 1] == 96 or $chars[$i + 1] == 92 or $chars[$i + 1] == 36) then
            step($i + 2; $acc + [$chars[$i + 1]])
          else
            step($i + 2; $acc + [$chars[$i], $chars[$i + 1]])
          end
        elif $chars[$i] == 96 then { text: ($acc | implode), next: ($i + 1) }
        else step($i + 1; $acc + [$chars[$i]])
        end;
      step($start; []);

  # Shell-aware lexer: splits into simple commands while respecting quotes, escapes,
  # comments, compound operators, and extracting $() / backtick substitutions.
  def lex_shell:
    explode as $chars
    | ($chars | length) as $n
    | def flush_word:
        if .in_word then .cur += [(.word | implode)] | .word = [] | .in_word = false else . end;
      def flush_cmd:
        flush_word
        | if (.cur | length) > 0 then
            (if .pipe_next and (.cmds | length) > 0 then .pipes += [{ from: (.cmds | last), to: .cur }] else . end)
            | .cmds += [.cur] | .cur = [] | .pipe_next = false
          else . end;
      def loop:
        if .i >= $n then flush_cmd
        else
          $chars[.i] as $c
          | (if (.i + 1) < $n then $chars[.i + 1] else -1 end) as $nx
          | if .mode == "single" then
              if $c == 39 then (.mode = "normal" | .i += 1 | loop)
              else (.word += [$c] | .i += 1 | loop) end
            elif .mode == "double" then
              if $c == 34 then (.mode = "normal" | .i += 1 | loop)
              elif $c == 92 and $nx != -1 then
                if ($nx == 10) then (.i += 2 | loop)
                elif ($nx == 34 or $nx == 92 or $nx == 36 or $nx == 96) then (.word += [$nx] | .i += 2 | loop)
                else (.word += [$c, $nx] | .i += 2 | loop) end
              elif $c == 36 and $nx == 40 then
                extract_dollar_paren($chars; .i + 2) as $sub
                | (.subs += [$sub.text] | .i = $sub.next | loop)
              elif $c == 96 then
                extract_backtick($chars; .i + 1) as $sub
                | (.subs += [$sub.text] | .i = $sub.next | loop)
              else (.word += [$c] | .i += 1 | loop) end
            else
              # normal mode
              if ($c == 32 or $c == 9 or $c == 13) then (flush_word | .i += 1 | loop)
              elif $c == 10 or $c == 59 then (flush_cmd | .pipe_next = false | .i += 1 | loop)
              elif $c == 35 and (.in_word | not) then
                # comment until newline
                (until(.i >= $n or $chars[.i] == 10; .i += 1) | loop)
              elif ($c == 62 or $c == 60) and $nx == 38 then
                (.word += [$c, $nx] | .in_word = true | .i += 2 | loop)
              elif $c == 38 and $nx == 62 then
                (.word += [$c, $nx] | .in_word = true | .i += 2 | loop)
              elif $c == 38 then
                (flush_cmd | .pipe_next = false | .i += (if $nx == 38 then 2 else 1 end) | loop)
              elif $c == 124 then
                if $nx == 124 then (flush_cmd | .pipe_next = false | .i += 2 | loop)
                else (flush_cmd | .pipe_next = true | .i += (if $nx == 38 then 2 else 1 end) | loop) end
              elif $c == 40 or $c == 41 then
                (flush_cmd | .pipe_next = false | .i += 1 | loop)
              elif ($c == 123 or $c == 125) and (.in_word | not) and ($nx == -1 or $nx == 32 or $nx == 9 or $nx == 10 or $nx == 59) then
                (flush_cmd | .pipe_next = false | .i += 1 | loop)
              elif $c == 92 and $nx != -1 then
                if $nx == 10 then (.i += 2 | loop)
                else (.word += [$nx] | .in_word = true | .i += 2 | loop) end
              elif $c == 39 then (.mode = "single" | .in_word = true | .i += 1 | loop)
              elif $c == 34 then (.mode = "double" | .in_word = true | .i += 1 | loop)
              elif $c == 36 and $nx == 34 then (.mode = "double" | .in_word = true | .i += 2 | loop)
              elif $c == 36 and $nx == 39 then
                decode_ansi_c($chars; .i + 2) as $lit
                | (.word += ($lit.text | explode) | .in_word = true | .i = $lit.next | loop)
              elif $c == 36 and $nx == 40 then
                extract_dollar_paren($chars; .i + 2) as $sub
                | (.subs += [$sub.text] | .in_word = true | .i = $sub.next | loop)
              elif $c == 96 then
                extract_backtick($chars; .i + 1) as $sub
                | (.subs += [$sub.text] | .in_word = true | .i = $sub.next | loop)
              else (.word += [$c] | .in_word = true | .i += 1 | loop)
              end
            end
        end;
      { i: 0, mode: "normal", word: [], in_word: false, cur: [], cmds: [], subs: [], pipes: [], pipe_next: false } | loop;

  # Skip leading short/long options taking an optional argument list; returns sliced array.
  def skip_opts($value_opts; $stop_opts):
    def step($i):
      if $i >= length then []
      else
        .[$i] as $w
        | if $w == "--" then .[$i + 1:]
          elif ($stop_opts | index($w)) != null then null
          elif ($value_opts | index($w)) != null then step($i + 2)
          elif ($w | startswith("-")) and ($w | length) > 1 then step($i + 1)
          else .[$i:]
          end
      end;
    step(0);

  # Check a git argument vector (words after "git") for destructive subcommands.
  # Also returns any alias shell/git payloads in -c alias.*=... for inspection.
  def check_git_args:
    def scan_global($i; $aliases):
      if $i >= length then { sub: null, rest: [], aliases: $aliases }
      else
        .[$i] as $w
        | if ($w == "-C" or $w == "--git-dir" or $w == "--work-tree" or $w == "--namespace"
              or $w == "--super-prefix" or $w == "--config-env" or $w == "--exec-path" or $w == "--list-cmds") then
            scan_global($i + 2; $aliases)
          elif $w == "-c" then
            (if ($i + 1) < length then .[$i + 1] else "" end) as $kv
            | scan_global($i + 2; if ($kv | test("^alias\\.[^=]+="; "i")) then $aliases + [$kv | sub("^alias\\.[^=]+="; ""; "i")] else $aliases end)
          elif ($w | test("^--config-env=")) or ($w | startswith("-")) then
            scan_global($i + 1; if ($w | test("^-calias\\.[^=]+="; "i")) then $aliases + [$w | sub("^-calias\\.[^=]+="; ""; "i")] else $aliases end)
          else
            { sub: $w, rest: .[$i + 1:], aliases: $aliases }
          end
      end;
    scan_global(0; []) as $g
    | ($g.rest | (index("--") // length)) as $dd
    | ($g.rest[0:$dd]) as $opts
    | ($g.rest) as $all
    | (
        if $g.sub == "push" then "git push"
        elif $g.sub == "reset" and ($opts | any(. == "--hard" or . == "--merge")) then "git reset --hard/--merge"
        elif $g.sub == "clean" and ($opts | any(. == "--force" or test("^-[^-]*f"))) then "git clean -f/--force"
        elif $g.sub == "checkout" and (
          ($opts | any(. == "--force" or . == "-f" or test("^-[^-]*f")))
          or ($all | any(. == "." or . == "./" or . == ":/"))
        ) then "git checkout ./--force"
        elif $g.sub == "restore" and (
          ($all | any(. == "." or . == "./" or . == ":/"))
          and (
            (($opts | any(. == "--staged" or test("^-[^-]*S"))) | not)
            or ($opts | any(. == "--worktree" or test("^-[^-]*W")))
          )
        ) then "git restore ."
        elif $g.sub == "branch" and (
          ($opts | any(. == "-D" or test("^-[^-]*D")))
          or (
            ($opts | any(. == "--delete" or test("^-[^-]*d")))
            and ($opts | any(. == "--force" or test("^-[^-]*f")))
          )
        ) then "git branch -D/--delete --force"
        elif $g.sub == "stash" and (($g.rest | map(select(startswith("-") | not)) | .[0]) as $s | ($s == "drop" or $s == "clear")) then
          "git stash drop/clear"
        else null
        end
      ) as $direct
    | { reason: $direct, aliases: $g.aliases };

  # Extract shell -c script from a shell invocation word array (words after shell binary).
  def shell_c_script:
    def step($i):
      if $i >= length then null
      else
        .[$i] as $w
        | if $w == "--" then null
          elif $w == "-o" or $w == "+o" or $w == "-O" or $w == "+O" or $w == "--rcfile" or $w == "--init-file" then step($i + 2)
          elif ($w | test("^-[^-]*c")) then
            if ($i + 1) < length then .[$i + 1] else null end
          elif ($w | startswith("-")) or ($w | startswith("+")) then step($i + 1)
          else null
          end
      end;
    step(0);

  def shell_herestrings:
    def step($i; $acc):
      if $i >= length then $acc
      else
        .[$i] as $w
        | if $w == "<<<" then
            step($i + 2; if ($i + 1) < length then $acc + [.[$i + 1]] else $acc end)
          elif ($w | startswith("<<<")) then
            step($i + 1; $acc + [$w[3:]])
          else step($i + 1; $acc)
          end
      end;
    step(0; []);

  def is_shell_name:
    . == "sh" or . == "bash" or . == "zsh" or . == "dash" or . == "ksh" or . == "ash" or . == "mksh";

  def is_shell_keyword_prefix:
    . == "!" or . == "if" or . == "then" or . == "elif" or . == "else" or . == "do" or . == "while" or . == "until" or . == "coproc" or . == "{" or . == "}";

  def is_redir_op_only:
    test("^[0-9]*(?:>>|<<|<<<|<>|>&|<&|&>>|&>|>|<)$");

  def is_redir_with_target:
    test("^[0-9]*(?:>>|<<|<<<|<>|>&|<&|&>>|&>|>|<).+$");

  # Unwrap leading env assignments, keywords, redirections, and wrapper commands,
  # returning { gitArgs, nested, isShell }.
  def inspect_simple_cmd:
    def unwrap($words; $nested):
      if ($words | length) == 0 then { gitArgs: null, nested: $nested, isShell: false }
      elif ($words[0] | is_env_assign) or ($words[0] | is_shell_keyword_prefix) or ($words[0] | is_redir_with_target) then
        unwrap($words[1:]; $nested)
      elif ($words[0] | is_redir_op_only) then
        unwrap($words[2:]; $nested)
      else
        ($words[0] | basename) as $cmd
        | ($words[1:]) as $args
        | if $cmd == "git" or $cmd == "git.exe" then
            { gitArgs: $args, nested: $nested, isShell: false }
          elif $cmd == "command" then
            ($args | skip_opts([]; ["-v", "-V"])) as $rest
            | if $rest == null then { gitArgs: null, nested: $nested, isShell: false }
              else unwrap($rest; $nested) end
          elif $cmd == "builtin" then
            unwrap($args | skip_opts([]; []); $nested)
          elif $cmd == "exec" then
            unwrap($args | skip_opts(["-a"]; []); $nested)
          elif $cmd == "env" then
            # Handle env options including -S/-iS/-S<arg>/--split-string, -u/-C/-P, and VAR=VAL
            def env_step($i; $ns):
              if $i >= ($args | length) then { rest: [], ns: $ns }
              else
                $args[$i] as $a
                | if $a == "--" then { rest: $args[$i + 1:], ns: $ns }
                  elif $a == "-S" or $a == "--split-string" or ($a | test("^-[A-Za-z]*S$")) then
                    env_step($i + 2; if ($i + 1) < ($args | length) then $ns + [$args[$i + 1]] else $ns end)
                  elif ($a | startswith("--split-string=")) then
                    env_step($i + 1; $ns + [$a | sub("^--split-string="; "")])
                  elif ($a | test("^-[A-Za-z]*S.+$")) then
                    env_step($i + 1; $ns + [$a | sub("^-[A-Za-z]*S"; "")])
                  elif $a == "-u" or $a == "--unset" or $a == "-C" or $a == "--chdir" or $a == "-P" or ($a | test("^-[A-Za-z]*[uCP]$")) then
                    env_step($i + 2; $ns)
                  elif ($a | startswith("-")) or ($a | is_env_assign) then
                    env_step($i + 1; $ns)
                  else { rest: $args[$i:], ns: $ns }
                  end
              end;
            env_step(0; $nested) as $e
            | unwrap($e.rest; $e.ns)
          elif $cmd == "nohup" or $cmd == "time" then
            unwrap($args | skip_opts([]; []); $nested)
          elif $cmd == "nice" then
            unwrap($args | skip_opts(["-n"]; []); $nested)
          elif $cmd == "timeout" then
            ($args | skip_opts(["-k", "-s", "--kill-after", "--signal"]; [])) as $r
            | if ($r | length) > 1 then unwrap($r[1:]; $nested) else { gitArgs: null, nested: $nested, isShell: false } end
          elif $cmd == "sudo" or $cmd == "doas" then
            unwrap($args | skip_opts(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U"]; []); $nested)
          elif $cmd == "xargs" then
            unwrap($args | skip_opts(["-a", "-d", "-E", "-I", "-L", "-n", "-P", "-R", "-s"]; []); $nested)
          elif $cmd == "eval" then
            { gitArgs: null, nested: ($nested + [$args | join(" ")]), isShell: false }
          elif ($cmd | is_shell_name) then
            ($args | shell_c_script) as $script
            | ($args | shell_herestrings) as $hs
            | { gitArgs: null, nested: ($nested + (if $script != null then [$script] else [] end) + $hs), isShell: true }
          else
            { gitArgs: null, nested: $nested, isShell: false }
          end
      end;
    unwrap(.; []);

  def extract_pipe_shell_payloads($from):
    def strip_prefixes($w):
      if ($w | length) == 0 then []
      elif ($w[0] | is_env_assign) or ($w[0] | is_shell_keyword_prefix) or ($w[0] | is_redir_with_target) then strip_prefixes($w[1:])
      elif ($w[0] | is_redir_op_only) then strip_prefixes($w[2:])
      else $w end;
    strip_prefixes($from) as $w
    | if ($w | length) < 2 then []
      else
        ($w[0] | basename) as $cmd
        | ($w[1:]) as $args
        | if $cmd == "echo" then
            ($args | skip_opts([]; [])) as $a
            | if ($a | length) > 0 then [$a | join(" ")] else [] end
          elif $cmd == "printf" then
            ($args | skip_opts(["-v"]; [])) as $a
            | if ($a | length) == 1 then [$a[0] | gsub("\\\\n"; "\n") | gsub("\\\\t"; "\t")]
              elif ($a | length) > 1 then $a + [($a[1:] | join(" "))]
              else [] end
          else []
          end
      end;

  def check_command($cmd; $depth):
    if $depth > 8 then "nesting-limit"
    else
      ($cmd | lex_shell) as $lex
      | (
          [
            $lex.cmds[]
            | inspect_simple_cmd as $info
            | (
                if $info.gitArgs != null then
                  ($info.gitArgs | check_git_args) as $g
                  | if $g.reason != null then $g.reason
                    else
                      (
                        $g.aliases[]
                        | if startswith("!") then check_command(.[1:]; $depth + 1)
                          else check_command("git " + .; $depth + 1)
                          end
                      )
                    end
                else empty
                end
              ),
              (
                $info.nested[]
                | check_command(.; $depth + 1)
              )
          ] + [
            $lex.pipes[]
            | select((.to | inspect_simple_cmd).isShell == true)
            | extract_pipe_shell_payloads(.from)[]
            | check_command(.; $depth + 1)
          ] + [
            $lex.subs[]
            | check_command(.; $depth + 1)
          ]
        )
      | map(select(. != null))
      | .[0] // null
    end;

  if length != 1 or (.[0] | type) != "object" then
    "MALFORMED\tinvalid hook input JSON"
  else
    .[0] as $in
    | if ($in.subagent_type == null or $in.subagent_type == "" or $in.subagent_type == "main") then
        "ALLOW"
      elif ($in.tool_input != null and ($in.tool_input | type) != "object") then
        "MALFORMED\tinvalid tool_input"
      elif ($in.tool_input.command != null and ($in.tool_input.command | type) != "string") then
        "MALFORMED\tinvalid tool_input.command"
      else
        ($in.tool_input.command // "") as $cmd
        | if $cmd == "" then "ALLOW"
          else
            check_command($cmd; 0) as $reason
            | if $reason != null then
                "BLOCK\t" + ($in.subagent_type | tostring | gsub("[\t\r\n]"; " ")) + "\t" + $reason
              else
                "ALLOW"
              end
          end
      end
  end
' <<< "$INPUT" 2>/dev/null)
JQ_RC=$?

if [[ "$JQ_RC" -ne 0 || -z "$VERDICT" ]]; then
  printf '%s\n' "Blocked: Malformed hook input JSON (fail-closed)." >&2
  exit 2
fi

case "$VERDICT" in
  ALLOW)
    exit 0
    ;;
  MALFORMED$'\t'*)
    printf 'Blocked: %s (fail-closed).\n' "${VERDICT#MALFORMED$'\t'}" >&2
    exit 2
    ;;
  BLOCK$'\t'*)
    REST="${VERDICT#BLOCK$'\t'}"
    AGENT_TYPE="${REST%%$'\t'*}"
    REASON="${REST#*$'\t'}"
    CMD=$(jq -r '.tool_input.command // ""' <<< "$INPUT" 2>/dev/null || true)
    printf '%s\n' "Blocked: Subagents cannot run destructive git commands ($REASON)." >&2
    printf 'Agent: %s | Command: %s\n' "$AGENT_TYPE" "$CMD" >&2
    printf '%s\n' "Report DONE_WITH_CONCERNS in your status — your parent will route the request." >&2
    exit 2
    ;;
  *)
    printf '%s\n' "Blocked: Unexpected guard verdict (fail-closed)." >&2
    exit 2
    ;;
esac
