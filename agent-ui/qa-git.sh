#!/usr/bin/env bash
# Tylko-do-odczytu opakowanie git dla agentów QA. Nie ma tu żadnej ścieżki zapisu do zdalnego repo:
# brak push/commit/merge/checkout/reset/rebase/tag/branch/config, a `fetch` aktualizuje wyłącznie lokalny cache w ~/qa/repos.
#
#   qa-git.sh prepare <repo> <TICKET[,TICKET2,...]> <WORK_DIR> [<commit> | <before>..<after>]   kroki 2-3 z CLAUDE.md (klon --no-checkout gdy brak, fetch, tryb, diff);
#                                                    <commit> = merge/commit zmiany, gdy nie nosi klucza ticketu (tryb static mimo zmiany)
#   qa-git.sh find <regex>                           w którym repo (cache ~/qa/repos) siedzi dany termin: treść kodu na bazie i komunikaty commitów
#   qa-git.sh refs <regex>                           every use of a term in ALL cached repos on the base branch, as repo:file:line:text (consumers, callers, producers; tests included)
#   qa-git.sh git [-C <dir>] <podkomenda> ...       przepuszcza WYŁĄCZNIE podkomendy odczytu
set -euo pipefail

# Repositories connected in the Sources tab are cloned by the app into QA_REPOS_DIR (DATA_DIR/repos).
QA_ROOT="${QA_REPOS_DIR:-$HOME/qa/repos}"
GIT_HOST="${QA_GIT_HOST:-git.example.internal}"
if [ -f "$HOME/.ssh/id_qa" ]; then export GIT_SSH_COMMAND="ssh -i $HOME/.ssh/id_qa -o BatchMode=yes"; fi
export GIT_TERMINAL_PROMPT=0

READ_ONLY=" fetch ls-remote diff log show show-ref cat-file for-each-ref ls-tree rev-parse rev-list merge-base grep blame "

die() { echo "qa-git: $*" >&2; exit 2; }

allowed_dir() {
  local d; d="$(cd "$1" 2>/dev/null && pwd)" || die "brak katalogu: $1"
  case "$d" in "$QA_ROOT"/*) ;; *) die "katalog poza dozwolonymi repozytoriami: $d" ;; esac
}

safe_git() {
  local dir=""
  if [ "${1:-}" = "-C" ]; then dir="$2"; shift 2; allowed_dir "$dir"; fi
  local sub="${1:-}"; [ -n "$sub" ] || die "brak podkomendy"; shift
  case "$READ_ONLY" in *" $sub "*) ;; *) die "podkomenda zabroniona (tylko odczyt): $sub" ;; esac
  # Git accepts any unambiguous abbreviation of a long option (--open= for --open-files-in-pager, --upl= for
  # --upload-pack) and bundled short options (-iOcmd), so a list of exact spellings is not enough.
  local -a DANGER=(output upload-pack receive-pack exec ext-diff textconv filters open-files-in-pager no-index config git-dir work-tree)
  local positional=0 after_dd=0 a name d
  for a in "$@"; do
    if [ "$after_dd" = 1 ] || [ "$a" = "-" ] || [ "${a#-}" = "$a" ]; then
      # fetch / ls-remote: the only remote is the clone's own origin; a URL or a path would read another folder or host.
      if [ "$after_dd" = 0 ] && { [ "$sub" = fetch ] || [ "$sub" = ls-remote ]; }; then
        positional=$((positional + 1))
        [ "$positional" -gt 1 ] || [ "$a" = origin ] || die "tylko zdalne origin: $a"
        case "$a" in *::*|*://*|/*|.*|*:/*) die "niedozwolony refspec: $a" ;; esac
      fi
      continue
    fi
    [ "$a" = "--" ] && { after_dd=1; continue; }
    if [ "${a#--}" != "$a" ]; then
      name="${a#--}"; name="${name%%=*}"; name="${name#no-}"
      [ "$name" = index ] && die "opcja zabroniona: $a"
      [ -n "$name" ] || continue
      for d in "${DANGER[@]}"; do
        case "$d" in "$name"*) die "opcja zabroniona: $a" ;; esac
      done
    else
      # Short options: -c (config), -O (grep: run a command), -u (ls-remote: upload-pack), also inside a bundle.
      case "$a" in -*[cOu]*) die "opcja zabroniona: $a" ;; esac
    fi
  done
  if [ -n "$dir" ]; then exec git -C "$dir" "$sub" "$@"; else exec git "$sub" "$@"; fi
}

group_for() {
  # Grupa (namespace) repozytoriów na hoście gita; bez QA_GIT_GROUP repo musi być podłączone w Sources.
  [ -n "${QA_GIT_GROUP:-}" ] || die "repo $1 nie jest podłączone w Sources, a QA_GIT_GROUP nie jest ustawione"
  echo "$QA_GIT_GROUP"
}

# The branches a change can be compared with, best guess first, as names under origin/: the one set in Sources (the app
# writes it into the copy), develop, main, master, then the default branch of the server.
# In the copy of a repository connected as a folder on this disk (lib/sources.js, copyFolder) origin/* are the folder's own
# branches and origin/on-server/* those it knows from its server: a main nobody pulled for weeks is not the newest one.
bases() { # <dir>
  local d="$1" own head b
  own=$(git -C "$d" config --get flawtrace.branch || true)
  head=$(git -C "$d" symbolic-ref --quiet --short refs/remotes/origin/HEAD || true)
  for b in ${own:+"$own" "on-server/$own"} develop main master on-server/develop on-server/main on-server/master on-server/HEAD "${head#origin/}"; do
    if [ -n "$b" ] && git -C "$d" show-ref --verify --quiet "refs/remotes/origin/$b"; then echo "$b"; fi
  done
}
base_of() { local b; b=$(bases "$1"); echo "${b%%$'\n'*}"; } # <dir>: the first of them, or nothing

is_in() { git -C "$1" merge-base --is-ancestor "$2" "$3" 2>/dev/null; } # <dir> <commit> <ref>
# <dir> <commit>: what a commit is compared with: its first parent, or an empty tree for the first commit of a repository.
before_of() { if git -C "$1" rev-parse --verify --quiet "$2^1" >/dev/null; then echo "$2^1"; else git -C "$1" hash-object -t tree /dev/null; fi; }

# Commits of a base whose message carries the key, newest first. PRJ-12 is not PRJ-1, and "Merge branch 'main' into
# feature/PRJ-1" brought other work into the branch, not the change of the ticket.
keyed() { # <dir> <base> <key regex> <--merges|--no-merges>
  git -C "$1" log "origin/$2" "$4" -i -E --grep="(^|[^A-Za-z0-9])($3)([^0-9]|$)" -n 12 --format='%H %s' \
    | awk -v key="(^|[^a-z0-9])($3)([^0-9]|$)" 'BEGIN { key = tolower(key) } { s = tolower(substr($0, length($1) + 2)); i = index(s, " into ")
        if (s ~ /^merge / && i && substr(s, i) ~ key && substr(s, 1, i) !~ key) next; print $1 }'
}

# The merge that brought a commit into a base: the oldest one whose first parent does not have the commit yet. Nothing for
# a commit made on the base itself: a squash, a fast-forward, a direct push.
merge_of() { # <dir> <commit> <base>
  local d="$1" k="$2" c="origin/$3" m i
  m=$(git -C "$d" rev-list --first-parent --topo-order "$k..$c" | grep -Fxf <(git -C "$d" rev-list --ancestry-path "$k..$c") | tail -n1 || true)
  if [ -z "$m" ] || is_in "$d" "$k" "$m^1"; then return 0; fi
  for i in $(git -C "$d" rev-list --merges --ancestry-path --topo-order --reverse "$k..$m" | sed -n 1,60p); do
    is_in "$d" "$k" "$i^1" || { echo "$i"; return 0; }
  done
  echo "$m"
}

# The whole change a commit on a base belongs to, as "<before> <after>": its merge, else the commits up to it that carry
# the key. Nothing when neither tells it.
change_with() { # <dir> <commit> <base> <key regex>
  local d="$1" k="$2" m first="" i
  m=$(merge_of "$d" "$k" "$3")
  if [ -n "$m" ]; then echo "$m^1 $m"; return 0; fi
  for i in $(git -C "$d" rev-list --first-parent --max-count=200 "$k"); do
    grep -qiE "(^|[^A-Za-z0-9])($4)([^0-9]|$)" <<< "$(git -C "$d" log -1 --format=%B "$i")" || break
    first="$i"
  done
  [ -z "$first" ] || echo "$(before_of "$d" "$first") $k"
}

# What a branch changed: "open|merged <base> <before> <after>". It is compared with the base it is closest to: a hotfix
# with main, not with develop. A branch that a base already contains often stays on the server and shows no difference
# with it: then the change is what its merge brought. "empty <base>": contained, and nothing tells what was its own.
branch_change() { # <dir> <branch> <key regex>
  local d="$1" b="$2" c n m best="" least=0 inside="" tip
  tip=$(git -C "$d" rev-parse "origin/$b^{commit}")
  for c in $(bases "$d"); do
    [ "$c" != "$b" ] && git -C "$d" merge-base "origin/$c" "$tip" >/dev/null || continue
    n=$(git -C "$d" rev-list --count "origin/$c..$tip")
    if [ "$n" = 0 ]; then
      m=$(change_with "$d" "$tip" "$c" "$3")
      if [ -n "$m" ]; then echo "merged $c $m"; return 0; fi
      inside="${inside:-$c}"
    elif [ -z "$best" ] || [ "$n" -lt "$least" ]; then best="$c"; least="$n"; fi
  done
  if [ -n "$inside" ]; then echo "empty $inside"
  elif [ -n "$best" ]; then echo "open $best $(git -C "$d" merge-base "origin/$best" "$tip") origin/$b"; fi
}

prepare() {
  local repo="$1" tickets="$2" work="$3" ref="${4:-}"
  # <commit> albo zakres <przed>..<po> (push: dokładnie wypchnięte commity, także kilka naraz).
  [ -z "$ref" ] || [[ "$ref" =~ ^[0-9a-f]{7,40}$ ]] || [[ "$ref" =~ ^[0-9a-f]{7,40}\.\.[0-9a-f]{7,40}$ ]] || die "niepoprawny commit: $ref"
  [[ "$repo" =~ ^[a-z0-9._-]+$ ]] || die "niepoprawna nazwa repo"
  # Jeden klucz albo lista po przecinku (np. ticket nadrzędny + podzadania Backend/Frontend):
  # merge i gałąź noszą zwykle klucz PODZADANIA, więc samo PRJ-101 nie znajdzie zmiany z PRJ-102.
  local -a keys; IFS=',' read -r -a keys <<< "$tickets"
  local k; for k in "${keys[@]}"; do [[ "$k" =~ ^[A-Z][A-Z0-9]*-[0-9]+$ ]] || die "niepoprawny klucz ticketu: $k"; done
  local ticket="${keys[0]}" keyre; keyre=$(IFS='|'; echo "${keys[*]}")
  mkdir -p "$work"
  local dir
  dir="$QA_ROOT/$repo"
  if [ ! -d "$dir/.git" ]; then
    [ -z "${QA_REPOS_DIR:-}" ] || die "repo $repo is not connected in Sources. Connected: $(ls "$QA_ROOT" 2>/dev/null | tr '\n' ' ')"
    mkdir -p "$QA_ROOT"
    git clone --no-checkout "git@$GIT_HOST:$(group_for "$repo")/$repo.git" "$dir" >&2
  fi
  # A private repository is fetched by the app, with its token, right before the run (sources.refreshRepos): here a
  # failed fetch only means the copy on disk is used.
  git -C "$dir" fetch origin --prune >&2 || echo "qa-git: could not fetch $repo here; using the copy the app updated before the run" >&2

  local base branch branches mode=static range="" kind="" c m after before="" note="" also=""
  base=$(base_of "$dir"); [ -n "$base" ] || die "repo $repo has no branch to read; set its branch in Sources"
  after="origin/$base"
  # The newest branch that carries the key, as written, else in any letter case.
  branches=$(git -C "$dir" for-each-ref --sort=-committerdate --format='%(refname)' refs/remotes/origin | sed 's|^refs/remotes/origin/||' | grep -vxE '(on-server/)?HEAD' || true)
  branches=$(grep -E "(^|[-_/])($keyre)([-_/]|$)" <<< "$branches" || grep -iE "(^|[-_/])($keyre)([-_/]|$)" <<< "$branches" || true)
  branch="${branches%%$'\n'*}"
  if [[ "$ref" == *..* ]]; then
    before="${ref%%..*}"; after="${ref##*..}"
    git -C "$dir" cat-file -e "$after^{commit}" 2>/dev/null || git -C "$dir" fetch origin "$after" >&2 || true
    git -C "$dir" cat-file -e "$after^{commit}" 2>/dev/null || die "nie ma commita $after w $repo"
    git -C "$dir" cat-file -e "$before^{commit}" 2>/dev/null || die "nie ma commita $before w $repo"
    mode=whitebox; range="$before $after"
  elif [ -n "$ref" ]; then
    # Zmiana wskazana wprost (merge albo commit bez klucza w nazwie, np. "Merge branch 'feature/lp_reject_cooldown'").
    git -C "$dir" cat-file -e "$ref^{commit}" 2>/dev/null || die "nie ma commita $ref w $repo"
    mode=whitebox; after="$ref"; before=$(before_of "$dir" "$ref"); range="$before $after"
  elif [ -n "$branch" ]; then
    read -r kind c before after <<< "$(branch_change "$dir" "$branch" "$keyre")"
    base="${c:-$base}"
    case "$kind" in
      open) mode=whitebox; range="origin/$base...origin/$branch" ;;
      merged) mode=whitebox; range="$before $after"; note="$branch is already merged into $base; RANGE is what that merge brought" ;;
      empty) after="origin/$base"; note="$branch shows no change of its own: $base has all of it. Nothing is committed on it yet, or it was merged without a merge commit; if the change exists, prepare it by its commit" ;;
      *) after="origin/$branch"; note="there is no other branch to compare $branch with; set the main branch of this repository in Sources" ;;
    esac
  else
    # No branch (deleted after the merge): the newest merge that carries the key, else the newest ordinary commit, with
    # everything that came in with it (squash, "Resolve PRJ-101 ...", or commits of a merge whose message has no key).
    for kind in --merges --no-merges; do
      for c in $(bases "$dir"); do
        m=$(keyed "$dir" "$c" "$keyre" "$kind"); m="${m%%$'\n'*}"; [ -n "$m" ] || continue
        base="$c"; mode=whitebox
        if [ "$kind" = --merges ]; then before="$m^1"; after="$m"; else read -r before after <<< "$(change_with "$dir" "$m" "$c" "$keyre")"; fi
        range="$before $after"; break 2
      done
    done
  fi
  # What else belongs to the ticket (a second pull request, a follow-up fix, another branch) is not in this diff: said, so
  # that a part of the change is not left out silently.
  if [ -z "$ref" ]; then
    short() { git -C "$dir" rev-parse --short "$1"; }
    patch() { git -C "$dir" diff "$1" "$2" | git patch-id --stable | cut -d' ' -f1; } # the same for a branch and its squash commit
    while IFS= read -r c; do
      [ -n "$c" ] && [ "${c#on-server/}" != "${branch#on-server/}" ] || continue
      local b="" a=""; read -r kind m b a <<< "$(branch_change "$dir" "$c" "$keyre")"
      [ -z "$a" ] || also="$also${also:+, }$c $(short "$b")..$(short "$a")"
    done <<< "$branches"
    local listed=0 own=""; [ -z "$range" ] || own=$(patch "$before" "$after")
    for m in $(keyed "$dir" "$base" "$keyre" --merges; keyed "$dir" "$base" "$keyre" --no-merges); do
      if [ -n "$range" ] && is_in "$dir" "$m" "$after" && ! is_in "$dir" "$m" "$before"; then continue; fi
      c=$(merge_of "$dir" "$m" "$base"); m="${c:-$m}"
      case "$also" in *"$(short "$m")"*) continue ;; esac
      [ -z "$own" ] || [ "$(patch "$(before_of "$dir" "$m")" "$m")" != "$own" ] || continue
      also="$also${also:+, }$(short "$m") $(git -C "$dir" log -1 --format=%s "$m" | cut -c1-60)"
      listed=$((listed + 1)); [ "$listed" -lt 5 ] || break
    done
  fi
  # Drugie repo w tym samym WORK_DIR (np. backend + frontend) dostaje własne katalogi, zamiast nadpisać kod-po pierwszego.
  local sfx="" owner="$work/.kod-po-repo"
  if [ -f "$owner" ] && [ "$(cat "$owner")" != "$repo" ]; then sfx="-$repo"; else echo "$repo" > "$owner"; fi
  echo "TICKETS=$tickets"; echo "REPO_DIR=$dir"; echo "BASE=$base"; echo "BRANCH=${branch:-}"; echo "MODE=$mode"; echo "RANGE=$range"
  [ -z "$note" ] || echo "NOTE=$note"
  [ -z "$also" ] || echo "ALSO=$also (of the same ticket, not in this diff: prepare each into a folder of its own, with its commit or range as the last argument)"
  if [ -n "$range" ]; then
    # shellcheck disable=SC2086
    git -C "$dir" diff $range > "$work/$ticket$sfx.diff"
    echo "DIFF=$work/$ticket$sfx.diff"
  fi

  # Migawki kodu jako zwykłe pliki — agenci czytają je Read/Grep/Glob, bez Bash.
  # Treść bajt w bajt jak w gicie, więc numery linii z Read są prawdziwymi numerami w pliku.
  snapshot() { # <ref> <katalog>
    rm -rf "$2"; mkdir -p "$2"
    git -C "$dir" -c core.autocrlf=false -c core.eol=lf archive --format=tar "$1" | tar -x -C "$2"
  }
  snapshot "$after" "$work/kod-po$sfx"
  echo "KOD_PO=$work/kod-po$sfx"
  if [ -n "$before" ]; then snapshot "$before" "$work/kod-przed$sfx"; echo "KOD_PRZED=$work/kod-przed$sfx"; fi

  if [ -n "$range" ]; then echo "--- stat"; git -C "$dir" diff --stat $range; fi
}

find_code() {
  local re="$1" d repo base hits n log
  [ -n "$re" ] || die "użycie: find <regex>"
  [ -d "$QA_ROOT" ] || die "brak cache repozytoriów: $QA_ROOT"
  echo "Szukam /$re/ (bez uwzględniania wielkości liter) w lokalnym cache repo, na gałęzi bazowej. Repo spoza cache nie są przeszukiwane."
  for d in "$QA_ROOT"/*/; do
    [ -d "$d/.git" ] || continue
    repo=$(basename "$d"); base=$(base_of "$d"); [ -n "$base" ] || continue
    hits=$(git -C "$d" grep -lIiE -e "$re" "origin/$base" 2>/dev/null | sed "s|^origin/$base:||" || true)
    log=$(git -C "$d" log "origin/$base" -i -E --grep="$re" -n3 --format='%h %s' 2>/dev/null || true)
    [ -n "$hits" ] || [ -n "$log" ] || continue
    n=$(printf '%s
' "$hits" | grep -c . || true)
    echo "== $repo ($n plików na origin/$base)"
    printf '%s
' "$hits" | grep -viE '(^|/)(test|integrationTest|spec)/|\.spec\.|Test\.kt$' | head -n 6 | sed 's/^/   /'
    if [ -n "$log" ]; then printf '%s
' "$log" | sed 's/^/   commit: /'; fi
  done
}

refs_code() {
  local re="$1" d repo base out n
  [ -n "$re" ] || die "użycie: refs <regex>"
  [ -d "$QA_ROOT" ] || die "brak cache repozytoriów: $QA_ROOT"
  echo "Użycia /$re/ (bez uwzględniania wielkości liter) na gałęzi bazowej każdego repo w cache; format repo:plik:linia:tekst. Gałąź bazowa nie zawiera jeszcze zmiany z ticketu."
  for d in "$QA_ROOT"/*/; do
    [ -d "$d/.git" ] || continue
    repo=$(basename "$d"); base=$(base_of "$d"); [ -n "$base" ] || continue
    out=$(git -C "$d" grep -nIiE -e "$re" "origin/$base" 2>/dev/null | sed "s|^origin/$base:||" | cut -c1-240 || true)
    [ -n "$out" ] || continue
    n=$(printf '%s
' "$out" | grep -c . || true)
    echo "== $repo ($n trafień)"
    printf '%s
' "$out" | head -n 80 | sed "s|^|$repo:|"
    [ "$n" -le 80 ] || echo "   ... jeszcze $((n - 80)) trafień: zawęź wyrażenie"
  done
}

case "${1:-}" in
  find) [ $# -eq 2 ] || die "użycie: find <regex>"; find_code "$2" ;;
  refs) [ $# -eq 2 ] || die "użycie: refs <regex>"; refs_code "$2" ;;
  prepare) { [ $# -eq 4 ] || [ $# -eq 5 ]; } || die "użycie: prepare <repo> <TICKET[,TICKET2]> <WORK_DIR> [<commit>]"; prepare "$2" "$3" "$4" "${5:-}" ;;
  git) shift; safe_git "$@" ;;
  *) die "użycie: prepare <repo> <TICKET> <WORK_DIR> | find <regex> | refs <regex> | git [-C dir] <podkomenda odczytu> ..." ;;
esac
