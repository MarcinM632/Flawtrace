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

  local base=develop
  git -C "$dir" show-ref --verify --quiet "refs/remotes/origin/$base" || base=main
  git -C "$dir" show-ref --verify --quiet "refs/remotes/origin/$base" || base=master

  local branch mode range="" m after before=""
  branch=$(git -C "$dir" for-each-ref --format='%(refname:short)' refs/remotes/origin \
    | sed 's|^origin/||' | grep -vxE 'HEAD' | grep -E "(^|[-_/])($keyre)([-_/]|$)" | head -n1 || true)
  if [[ "$ref" == *..* ]]; then
    before="${ref%%..*}"; after="${ref##*..}"
    git -C "$dir" cat-file -e "$after^{commit}" 2>/dev/null || git -C "$dir" fetch origin "$after" >&2 || true
    git -C "$dir" cat-file -e "$after^{commit}" 2>/dev/null || die "nie ma commita $after w $repo"
    git -C "$dir" cat-file -e "$before^{commit}" 2>/dev/null || die "nie ma commita $before w $repo"
    mode=whitebox; range="$before $after"
  elif [ -n "$ref" ]; then
    # Zmiana wskazana wprost (merge albo commit bez klucza w nazwie, np. "Merge branch 'feature/lp_reject_cooldown'").
    git -C "$dir" cat-file -e "$ref^{commit}" 2>/dev/null || die "nie ma commita $ref w $repo"
    mode=whitebox; range="$ref^1 $ref"; after="$ref"; before="$ref^1"
  elif [ -n "$branch" ]; then
    mode=whitebox; range="origin/$base...origin/$branch"
    after="origin/$branch"; before=$(git -C "$dir" merge-base "origin/$base" "origin/$branch")
  else
    local -a greps=(); for k in "${keys[@]}"; do greps+=(--grep="$k"); done
    m=$(git -C "$dir" log "origin/$base" --merges "${greps[@]}" -n1 --format=%H || true)
    # Squash albo zwykły commit z kluczem w komunikacie ("Resolve PRJ-101 ...") — bez merge commita.
    [ -n "$m" ] || m=$(git -C "$dir" log "origin/$base" --no-merges "${greps[@]}" -n1 --format=%H || true)
    if [ -n "$m" ]; then mode=whitebox; range="$m^1 $m"; after="$m"; before="$m^1"
    else mode=static; after="origin/$base"; fi
  fi
  # Drugie repo w tym samym WORK_DIR (np. backend + frontend) dostaje własne katalogi, zamiast nadpisać kod-po pierwszego.
  local sfx="" owner="$work/.kod-po-repo"
  if [ -f "$owner" ] && [ "$(cat "$owner")" != "$repo" ]; then sfx="-$repo"; else echo "$repo" > "$owner"; fi
  echo "TICKETS=$tickets"; echo "REPO_DIR=$dir"; echo "BASE=$base"; echo "BRANCH=${branch:-}"; echo "MODE=$mode"; echo "RANGE=$range"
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
    repo=$(basename "$d"); base=develop
    git -C "$d" show-ref --verify --quiet "refs/remotes/origin/$base" || base=main
    git -C "$d" show-ref --verify --quiet "refs/remotes/origin/$base" || base=master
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
    repo=$(basename "$d"); base=develop
    git -C "$d" show-ref --verify --quiet "refs/remotes/origin/$base" || base=main
    git -C "$d" show-ref --verify --quiet "refs/remotes/origin/$base" || base=master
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
