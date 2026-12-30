#!/usr/bin/env bash
# Publish a beta of Gobana for every platform from CI builds: a normal GitHub release v<version>-beta.<n> of
# connorhub-labs/gobana, marked Latest, so every https://github.com/connorhub-labs/gobana/releases/latest/download/<file>
# link (README, get-gobana.sh) gives it. Once a full release is out (1.0.0; the old 0.9.9 doesn't count), a beta is a pre-release:
# Latest, and Stable, stay with the full release. It carries:
#   android   Gobana.apk, Gobana.apk.json                                   (CI job "Android app")
#   windows   Gobana-Setup.exe, katago-<v>-windows-x64.tar.gz               ("Windows installer", "KataGo windows-x64")
#   mac       Gobana.pkg, katago-<v>-macos-universal.tar.gz                 ("Mac installer", "KataGo macos-universal")
#   linux     gobana-linux-x64.tar.gz, gobana-linux-arm64.tar.gz, get-gobana.sh,
#             katago-<v>-linux-x64.tar.gz, katago-<v>-linux-arm64.tar.gz     ("Linux x64", "Linux arm64", "KataGo linux-…")
#   with any computer: gobana-app.tar.gz + gobana-app.json (what installed computers update from; "App bundle"),
#             katago-SHA256SUMS
#   always    SHA256SUMS (every file's checksum)
# The phone's Beta channel (Stable too until the first full release) and the computers' Beta channel offer it
# (core/src/appupdate.ts, update.ts).
#
#   ts/tools/publish-beta.sh <run id>[,<run id>] <beta number> <notes file> [--without <platform>[,…]] [--publish]
#   ts/tools/publish-beta.sh <run id>[,<run id>] --add-to <tag> [<notes file>] [--without <platform>[,…]] [--publish]
#
# Run by a maintainer with gh signed in (gh auth status) and node, from anywhere in a checkout. Without --publish it
# is a DRY RUN: every check is made and the gh command is printed, not run. A run id is the number in the address of
# an "Installers (TypeScript)" run (github.com/connorhub-labs/gobana/actions/runs/<id>): one run that built
# everything (a pull request labelled "installers", main, or started by hand), or two (e.g. the Android app from one,
# the computers from another) built from the same commit. All the computers' files come from one run, since each
# installer carries that run's app files. The notes file: start from docs/beta-release-notes.md.
#
# Every platform is included. --without mac (or windows, linux, android; comma-separated) leaves one out, and the
# output says so loudly; nothing is ever left out silently.
#
# --add-to <tag>: add the platforms a published beta doesn't have yet (e.g. the computers to v1.0.0-beta.1). Only
# files built from exactly the commit the tag points to; files already in the release are kept as they are (a
# platform that's already there is skipped), SHA256SUMS and katago-SHA256SUMS are extended. With a notes file the
# release's notes are replaced by it (say how to install the new platforms).
#
# The checks, cheapest first: the arguments and tools; each run's jobs for the included platforms succeeded; the runs
# are of the same commit; the tag (new, or for --add-to the release's commit); the builds are newer than every
# published release's; then the downloads: every file there, sizes and file types sane, Gobana.apk.json and
# gobana-app.json match their files' sha256, their build numbers are their run's (100000000 + run number), the app
# archive carries the same build, the APK is signed with Gobana's release key and isn't a debug build, the commit the
# files were built from (a pull request's run builds a merge commit: the branch's head is used when its files are
# the very same), and the checksum files are checked again against the files.
# GOBANA_REPO overrides the repository, GOBANA_RELEASE_CERT the release certificate's SHA-256 and
# GOBANA_MIN_SIZE_DIVISOR the minimum sizes (tests, with a stub gh: ts/packages/core/test/publish-beta.test.ts).
set -euo pipefail

REPO="${GOBANA_REPO:-connorhub-labs/gobana}"
WORKFLOW="Installers (TypeScript)"
# the release key's certificate, as CI checks it (.github/workflows/ts-installers.yml, job android)
RELEASE_CERT_PREFIX="${GOBANA_RELEASE_CERT:-9677056df7105305d5b82be85252}"     # (the override: tests' fake APKs)
DIVISOR="${GOBANA_MIN_SIZE_DIVISOR:-1}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ALL_PLATFORMS="android windows mac linux"

die() { echo "publish-beta: $*" >&2; exit 1; }
say() { echo "• $*"; }
usage() { sed -n '2,/^set -euo/p' "$0" | sed -e '/^set -euo/d' -e 's/^# \{0,1\}//' >&2; exit 2; }
loud() {
  { echo; echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
    for l in "$@"; do echo "!!! $l"; done
    echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"; echo; } >&2
}

# ---------- 1. arguments and tools ----------
PUBLISH=no; ADD_TO=""; WITHOUT=""; ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --publish) PUBLISH=yes ;;
    --dry-run) PUBLISH=no ;;
    --add-to) [ $# -ge 2 ] || die "--add-to needs a tag"; ADD_TO="$2"; shift ;;
    --add-to=*) ADD_TO="${1#*=}" ;;
    --without) [ $# -ge 2 ] || die "--without needs a platform"; WITHOUT="$WITHOUT,$2"; shift ;;
    --without=*) WITHOUT="$WITHOUT,${1#*=}" ;;
    -h|--help) usage ;;
    --*) die "unknown option $1" ;;
    *) ARGS+=("$1") ;;
  esac
  shift
done
if [ -n "$ADD_TO" ]; then
  [ "${#ARGS[@]}" -ge 1 ] && [ "${#ARGS[@]}" -le 2 ] || usage
  RUNS="${ARGS[0]}"; BETA=""; NOTES="${ARGS[1]:-}"
  [[ "$ADD_TO" =~ ^v[0-9]+\.[0-9]+\.[0-9]+-beta\.[1-9][0-9]{0,3}$ ]] || die "--add-to takes a beta's tag, like v1.0.0-beta.1, not '$ADD_TO'"
  [ -z "$NOTES" ] || [ -s "$NOTES" ] || die "the notes file '$NOTES' is missing or empty"
else
  [ "${#ARGS[@]}" -eq 3 ] || usage
  RUNS="${ARGS[0]}"; BETA="${ARGS[1]}"; NOTES="${ARGS[2]}"
  [[ "$BETA" =~ ^[1-9][0-9]{0,3}$ ]] || die "the beta number is a whole number from 1, not '$BETA'"
  [ -s "$NOTES" ] || die "the notes file '$NOTES' is missing or empty (start from docs/beta-release-notes.md)"
fi
IFS=',' read -r -a RUN_IDS <<< "$RUNS"
[ "${#RUN_IDS[@]}" -ge 1 ] || usage
for r in "${RUN_IDS[@]}"; do [[ "$r" =~ ^[0-9]+$ ]] || die "a run id is a number (from the run's address), not '$r'"; done
LEFT_OUT=""
for p in ${WITHOUT//,/ }; do
  case " $ALL_PLATFORMS " in *" $p "*) ;; *) die "--without takes android, windows, mac or linux, not '$p'" ;; esac
  case " $LEFT_OUT " in *" $p "*) ;; *) LEFT_OUT="${LEFT_OUT:+$LEFT_OUT }$p" ;; esac
done
INCLUDED=""
for p in $ALL_PLATFORMS; do case " $LEFT_OUT " in *" $p "*) ;; *) INCLUDED="${INCLUDED:+$INCLUDED }$p" ;; esac; done
[ -n "$INCLUDED" ] || die "every platform is left out: nothing to publish"
command -v gh >/dev/null || die "gh (GitHub's command line tool) isn't installed"
command -v node >/dev/null || die "node isn't installed (it reads the JSON and the APK)"
command -v tar >/dev/null || die "tar isn't installed"
gh auth status >/dev/null 2>&1 || die "gh isn't signed in: run gh auth login"
if [ -n "$LEFT_OUT" ]; then
  loud "LEFT OUT ON PURPOSE (--without): $LEFT_OUT" \
       "$( [ -n "$ADD_TO" ] && echo "After this addition $ADD_TO" || echo "This beta" ) will have NO download for: $LEFT_OUT" \
       "Say so in the release notes, or publish them later with --add-to."
fi

# a value from JSON on stdin: node -e with a JavaScript expression over the parsed value j
jget() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const v=('"$1"');process.stdout.write(v===undefined||v===null?"":typeof v==="object"?JSON.stringify(v):String(v))})'; }
# shell assignments (for eval) from JSON on stdin: the expression gives an object of names and values
jvars() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const o=('"$1"');for(const [k,v] of Object.entries(o)){const t=v===undefined||v===null?"":typeof v==="object"?JSON.stringify(v):String(v);process.stdout.write(k+"=\x27"+t.replace(/\x27/g,"\x27\\\x27\x27")+"\x27\n")}})'; }
sha_of() { if command -v sha256sum >/dev/null; then sha256sum < "$1" | cut -d' ' -f1; else shasum -a 256 < "$1" | cut -d' ' -f1; fi; }
size_of() { wc -c < "$1" | tr -d ' '; }
magic_of() { head -c "$2" "$1" | od -An -tx1 | tr -d ' \n'; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/gobana-beta.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# what each platform needs: CI jobs, artifacts, files (KV: KataGo's version, known once the artifacts are in)
jobs_of() {
  case "$1" in
    android) echo "Android app" ;;
    windows) printf '%s\n' "Windows installer" "KataGo windows-x64" ;;
    mac)     printf '%s\n' "Mac installer" "KataGo macos-universal" ;;
    linux)   printf '%s\n' "Linux x64" "Linux arm64" "KataGo linux-x64" "KataGo linux-arm64" ;;
    app)     echo "App bundle" ;;
  esac
}
artifacts_of() {
  case "$1" in
    android) echo "android-app" ;;
    windows) echo "ts-windows-installer katago-windows-x64" ;;
    mac)     echo "ts-mac-installer katago-macos-universal" ;;
    linux)   echo "ts-linux-x64 ts-linux-arm64 katago-linux-x64 katago-linux-arm64" ;;
    app)     echo "ts-app" ;;
  esac
}
targets_of() { case "$1" in windows) echo "windows-x64" ;; mac) echo "macos-universal" ;; linux) echo "linux-x64 linux-arm64" ;; esac; }
files_of() {
  local t out=""
  case "$1" in
    android) out="Gobana.apk Gobana.apk.json" ;;
    windows) out="Gobana-Setup.exe" ;;
    mac)     out="Gobana.pkg" ;;
    linux)   out="gobana-linux-x64.tar.gz gobana-linux-arm64.tar.gz get-gobana.sh" ;;
    app)     out="gobana-app.tar.gz gobana-app.json" ;;
  esac
  for t in $(targets_of "$1"); do out="$out katago-$KV-$t.tar.gz"; done
  echo "$out"
}
# sane sizes (bytes): what a real build weighs at the least; GitHub takes up to 2 GiB a file
min_size() {
  local m
  case "$1" in
    Gobana.apk) m=5000000 ;; Gobana-Setup.exe) m=15000000 ;; Gobana.pkg) m=20000000 ;;
    gobana-linux-*.tar.gz) m=15000000 ;; gobana-app.tar.gz) m=200000 ;; katago-*.tar.gz) m=1000000 ;;
    get-gobana.sh) m=200 ;; *.json) m=40 ;; *) m=1 ;;
  esac
  echo $(( m / DIVISOR > 0 ? m / DIVISOR : 1 ))
}
MAX_SIZE=1900000000

COMPUTERS=""
for p in windows mac linux; do case " $INCLUDED " in *" $p "*) COMPUTERS="${COMPUTERS:+$COMPUTERS }$p" ;; esac; done

# ---------- 2. the runs: each included platform's jobs succeeded ----------
for r in "${RUN_IDS[@]}"; do
  gh run view "$r" --repo "$REPO" --json databaseId,number,event,headBranch,headSha,name,jobs > "$WORK/run-$r.json" \
    || die "couldn't read run $r"
  eval "$(jvars '({W: j.name, N: j.number, E: j.event, S: j.headSha, B: j.headBranch})' < "$WORK/run-$r.json")"
  [ "$W" = "$WORKFLOW" ] || die "run $r is a \"$W\" run, not \"$WORKFLOW\""
  [[ "$N" =~ ^[0-9]+$ ]] && [[ "$S" =~ ^[0-9a-f]{40}$ ]] && [[ "$E" =~ ^[a-z_]+$ ]] || die "run $r has no run number, event or head commit"
  jget '(j.jobs||[]).map(x=>x.name+"\t"+x.status+"/"+(x.conclusion||"")).join("\n")' < "$WORK/run-$r.json" > "$WORK/jobs-$r.txt"
  eval "RUN_NUMBER_$r='$N'; RUN_EVENT_$r='$E'; RUN_SHA_$r='$S'"
  printf '%s\n' "$B" > "$WORK/branch-$r.txt"
done
job_state() { awk -F'\t' -v n="$2" '$1==n {print $2; f=1} END {if (!f) print "missing"}' "$WORK/jobs-$1.txt" | head -1; }
# the first run in which every job of a group succeeded; else stop, showing the first run's states
pick_run() {
  local group="$1" r j ok bad=""
  for r in "${RUN_IDS[@]}"; do
    ok=yes
    while IFS= read -r j; do [ -n "$j" ] || continue; [ "$(job_state "$r" "$j")" = "completed/success" ] || ok=no; done < "$WORK/need-$group.txt"
    if [ "$ok" = yes ]; then echo "$r"; return 0; fi
  done
  r="${RUN_IDS[0]}"
  while IFS= read -r j; do
    [ -n "$j" ] || continue
    s="$(job_state "$r" "$j")"; [ "$s" = "completed/success" ] || bad="$bad, \"$j\" $s"
  done < "$WORK/need-$group.txt"
  return 1
}
ANDROID_RUN=""; COMPUTER_RUN=""
explain_fail() {   # $1 group, $2 what --without would leave out
  local r="${RUN_IDS[0]}" j s list=""
  while IFS= read -r j; do
    [ -n "$j" ] || continue
    s="$(job_state "$r" "$j")"; [ "$s" = "completed/success" ] || list="$list; \"$j\": $s"
  done < "$WORK/need-$1.txt"
  die "no run given has every job for $2 succeeded (run $r${list}). Use a run where they passed, or leave it out with --without"
}
case " $INCLUDED " in *" android "*)
  jobs_of android > "$WORK/need-android.txt"
  ANDROID_RUN="$(pick_run android)" || explain_fail android android
  say "android: the \"Android app\" job of run $ANDROID_RUN succeeded" ;;
esac
if [ -n "$COMPUTERS" ]; then
  { jobs_of app; for p in $COMPUTERS; do jobs_of "$p"; done; } > "$WORK/need-computers.txt"
  COMPUTER_RUN="$(pick_run computers)" || explain_fail computers "the computers ($COMPUTERS)"
  say "computers ($COMPUTERS): App bundle, installer and KataGo jobs of run $COMPUTER_RUN succeeded"
fi
USED_RUNS=""; for r in $ANDROID_RUN $COMPUTER_RUN; do case " $USED_RUNS " in *" $r "*) ;; *) USED_RUNS="${USED_RUNS:+$USED_RUNS }$r" ;; esac; done
run_var() { eval "echo \"\${$1_$2}\""; }

# ---------- 3. one commit ----------
HEAD_SHA=""; HEAD_BRANCH=""
for r in $USED_RUNS; do
  s="$(run_var RUN_SHA "$r")"
  if [ -z "$HEAD_SHA" ]; then HEAD_SHA="$s"; HEAD_BRANCH="$(cat "$WORK/branch-$r.txt")"
  elif [ "$s" != "$HEAD_SHA" ]; then die "the runs are of different commits (run $r: ${s:0:12}, not ${HEAD_SHA:0:12}): every file must come from the same commit"; fi
done
say "every file is built from $HEAD_BRANCH at ${HEAD_SHA:0:12}"
gh api "repos/$REPO/commits/$HEAD_SHA" >/dev/null 2>&1 || die "commit ${HEAD_SHA:0:12} isn't in $REPO (was the branch pushed?)"

# ---------- 4. the tag ----------
PYPROJECT="$(gh api "repos/$REPO/contents/pyproject.toml?ref=$HEAD_SHA" -H "Accept: application/vnd.github.raw" 2>/dev/null)" \
  || die "couldn't read pyproject.toml at ${HEAD_SHA:0:12}"
BASE="$(printf '%s\n' "$PYPROJECT" | sed -nE 's/^version *= *"([^"]+)".*/\1/p' | head -1)"
BASE="${BASE%%-*}"; BASE="${BASE%%+*}"
[[ "$BASE" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "no version in pyproject.toml at ${HEAD_SHA:0:12}"
tag_commit() {   # the commit a tag points to (an annotated tag is followed to its commit)
  local ref type sha
  ref="$(gh api "repos/$REPO/git/ref/tags/$1" 2>/dev/null)" || return 1
  eval "$(echo "$ref" | jvars '({type: j.object&&j.object.type, sha: j.object&&j.object.sha})')"
  while [ "$type" = "tag" ]; do
    eval "$(gh api "repos/$REPO/git/tags/$sha" | jvars '({type: j.object&&j.object.type, sha: j.object&&j.object.sha})')"
  done
  [ "$type" = "commit" ] && echo "$sha"
}
draft_left() { die "a draft of $TAG is there that was never published (an earlier try was cut off): delete it with 'gh release delete $TAG --repo $REPO', then publish the beta again"; }
EXISTING=""
if [ -n "$ADD_TO" ]; then
  TAG="$ADD_TO"
  [ "${TAG#v}" != "$TAG" ] && [ "${TAG#v$BASE-beta.}" != "$TAG" ] || die "$TAG isn't a beta of $BASE (pyproject.toml at ${HEAD_SHA:0:12} says $BASE)"
  RELJSON="$(gh release view "$TAG" --repo "$REPO" --json tagName,isDraft,isPrerelease,assets 2>/dev/null)" || die "release $TAG doesn't exist"
  [ "$(echo "$RELJSON" | jget 'j.isDraft===true')" != true ] || draft_left
  # (an upload that broke off can leave a file GitHub calls "starter", with nothing in it: that one isn't there yet)
  EXISTING="$(echo "$RELJSON" | jget '(j.assets||[]).filter(a=>!a.state||a.state==="uploaded").map(a=>a.name).join(" ")')"
  HALF="$(echo "$RELJSON" | jget '(j.assets||[]).filter(a=>a.state&&a.state!=="uploaded").map(a=>a.name).join(" ")')"
  TAG_SHA="$(tag_commit "$TAG")" || die "can't read the commit tag $TAG points to"
  [ "$TAG_SHA" = "$HEAD_SHA" ] || die "$TAG points to ${TAG_SHA:0:12}, but these files were built from ${HEAD_SHA:0:12}: only files built from exactly the release's commit can be added"
  say "release $TAG exists, at ${TAG_SHA:0:12}: the commit these files were built from"
  say "it has: ${EXISTING:-(nothing)}"
  [ -z "$HALF" ] || say "not whole, from an upload that broke off (sent again with their platform): $HALF"
else
  TAG="v$BASE-beta.$BETA"
  if RELJSON="$(gh release view "$TAG" --repo "$REPO" --json isDraft 2>/dev/null)"; then
    [ "$(echo "$RELJSON" | jget 'j.isDraft===true')" != true ] || draft_left
    die "release $TAG already exists (to add platforms to it, use --add-to $TAG)"
  fi
  if gh api "repos/$REPO/git/ref/tags/$TAG" >/dev/null 2>&1; then die "tag $TAG already exists"; fi
  say "tag $TAG is new"
fi
in_release() { case " $EXISTING " in *" $1 "*) return 0 ;; esac; return 1; }

# ---------- 5. the builds are newer than every published release's ----------
ANDROID_CODE=""; APP_BUILD=""
[ -z "$ANDROID_RUN" ] || ANDROID_CODE=$((100000000 + $(run_var RUN_NUMBER "$ANDROID_RUN")))
[ -z "$COMPUTER_RUN" ] || APP_BUILD=$((100000000 + $(run_var RUN_NUMBER "$COMPUTER_RUN")))
# published (not draft) releases, one "<tag> <apk> <app>" line each: json (has the info file), none (the file without
# it: the old 1.2.3 → 1002003 formula), - (no such file); then "pre" for a pre-release
gh api "repos/$REPO/releases?per_page=100" --paginate --jq \
  '.[] | select(.draft | not) | "\(.tag_name) \(if any(.assets[]; .name == "Gobana.apk") then (if any(.assets[]; .name == "Gobana.apk.json") then "json" else "none" end) else "-" end) \(if any(.assets[]; .name == "gobana-app.tar.gz") then (if any(.assets[]; .name == "gobana-app.json") then "json" else "none" end) else "-" end) \(if .prerelease then "pre" else "" end)"' \
  > "$WORK/releases.txt" || die "couldn't list the releases"
formula() { echo "\"$1\"" | jget '(p=>p[0]*1e6+p[1]*1e3+p[2])(j.replace(/^v/,"").split(/[.-]/).slice(0,3).map(x=>/^\d+$/.test(x)?+x:0).concat([0,0,0]))'; }
# does the full release $1 end the betas of $BASE being normal releases? From 1.0.0 on every one does, before that one not
# older than the beta (the old v0.9.9 doesn't). The app's rule too: endsBetas in packages/core/src/releases.ts
ends_betas() {
  [[ "$1" =~ ^v?[0-9]+(\.[0-9]+)+$ ]] || return 1
  local a b c x y z; IFS=. read -r a b c _ <<< "${1#v}"; IFS=. read -r x y z _ <<< "$BASE"
  [ "$((10#$a))" -ge 1 ] || [ "$((10#$a * 1000000 + 10#${b:-0} * 1000 + 10#${c:-0}))" -ge "$((10#$x * 1000000 + 10#${y:-0} * 1000 + 10#${z:-0}))" ]
}
HI_APK=0; HI_APK_TAG="(none)"; HI_APP=0; HI_APP_TAG="(none)"; FULL=""
while read -r rtag apk app pre; do
  [ -n "${rtag:-}" ] || continue
  if [ "${pre:-}" != pre ] && ends_betas "$rtag"; then FULL="${FULL:-$rtag}"; fi
  [ "$rtag" != "$ADD_TO" ] || continue
  mkdir -p "$WORK/rel/$rtag"
  if [ -n "$ANDROID_CODE" ] && [ "$apk" != "-" ]; then
    if [ "$apk" = json ]; then
      gh release download "$rtag" --repo "$REPO" --pattern Gobana.apk.json --dir "$WORK/rel/$rtag" >/dev/null || die "couldn't read $rtag's Gobana.apk.json"
      c="$(jget 'j.versionCode' < "$WORK/rel/$rtag/Gobana.apk.json")"
    else c="$(formula "$rtag")"; fi
    [[ "$c" =~ ^[0-9]+$ ]] || die "$rtag's Gobana.apk.json has no versionCode"
    if [ "$c" -gt "$HI_APK" ]; then HI_APK="$c"; HI_APK_TAG="$rtag"; fi
  fi
  if [ -n "$APP_BUILD" ] && [ "$app" != "-" ]; then
    if [ "$app" = json ]; then
      gh release download "$rtag" --repo "$REPO" --pattern gobana-app.json --dir "$WORK/rel/$rtag" >/dev/null || die "couldn't read $rtag's gobana-app.json"
      c="$(jget 'j.build' < "$WORK/rel/$rtag/gobana-app.json")"
    else c="$(formula "$rtag")"; fi
    [[ "$c" =~ ^[0-9]+$ ]] || die "$rtag's gobana-app.json has no build"
    if [ "$c" -gt "$HI_APP" ]; then HI_APP="$c"; HI_APP_TAG="$rtag"; fi
  fi
done < "$WORK/releases.txt"
NEWER_NOTE=""
if [ -n "$ANDROID_CODE" ] && ! in_release Gobana.apk; then
  if [ "$ANDROID_CODE" -le "$HI_APK" ]; then
    [ -n "$ADD_TO" ] || die "the Android build $ANDROID_CODE isn't higher than $HI_APK_TAG's $HI_APK: nobody would be offered it (build a newer one)"
    NEWER_NOTE="$NEWER_NOTE android"
  fi
  say "android build $ANDROID_CODE > $HI_APK ($HI_APK_TAG)"
fi
if [ -n "$APP_BUILD" ] && ! in_release gobana-app.tar.gz; then
  if [ "$APP_BUILD" -le "$HI_APP" ]; then
    [ -n "$ADD_TO" ] || die "the computers' build $APP_BUILD isn't higher than $HI_APP_TAG's $HI_APP: no installed computer would be offered it (build a newer one)"
    NEWER_NOTE="$NEWER_NOTE computers"
  fi
  say "computers' build $APP_BUILD > $HI_APP ($HI_APP_TAG)"
fi
[ -z "$NEWER_NOTE" ] || echo "! a newer release already has a higher build for:$NEWER_NOTE; adding them to $TAG offers them to nobody who has that one" >&2

# ---------- 6. the downloads ----------
fetch() {   # run artifact
  mkdir -p "$WORK/dl/$2"
  gh run download "$1" --repo "$REPO" --name "$2" --dir "$WORK/dl/$2" >/dev/null || die "couldn't download the $2 artifact of run $1 (artifacts expire after 90 days)"
}
find1() { find "$WORK/dl/$1" -name "$2" -type f ! -path "*/next/*" ! -path "*/beta-next/*" | head -1; }
# does the release have every file of a platform? (An addition that was cut off left only some: the others are added now. Any
# KataGo version: which one it is isn't known yet)
has_all() {
  local f t e there
  for f in $(KV=- files_of "$1"); do case "$f" in katago-*) ;; *) in_release "$f" || return 1 ;; esac; done
  for t in $(targets_of "$1"); do
    there=no; for e in $EXISTING; do case "$e" in katago-*-"$t".tar.gz) there=yes ;; esac; done
    [ "$there" = yes ] || return 1
  done
}
SKIP=""          # platforms --add-to finds already in the release
GROUPS_IN=""; NEED_APP=no
for p in $INCLUDED; do
  if [ -n "$ADD_TO" ] && has_all "$p"; then SKIP="${SKIP:+$SKIP }$p"; say "$p: already in $TAG, kept as it is"; continue; fi
  GROUPS_IN="${GROUPS_IN:+$GROUPS_IN }$p"
  [ "$p" = android ] || NEED_APP=yes
done
NO_SUM=""; NO_KSUM=""       # files of the release that its checksum files don't list, or not as they are
if [ -n "$ADD_TO" ]; then
  [ -z "$COMPUTERS" ] || { in_release gobana-app.tar.gz && in_release gobana-app.json; } || NEED_APP=yes
  mkdir -p "$WORK/old" "$WORK/kept" "$WORK/there"
  for f in SHA256SUMS katago-SHA256SUMS; do
    if in_release "$f"; then gh release download "$TAG" --repo "$REPO" --pattern "$f" --dir "$WORK/old" >/dev/null || die "couldn't read $TAG's $f"
    else : > "$WORK/old/$f"; fi
  done
fi
old_sum() { awk -v n="$2" '{ f=$2; sub(/^\*/, "", f); if (f==n) { print $1; exit } }' "$WORK/old/$1"; }    # checksum file, name
for f in $EXISTING; do
  case "$f" in
    SHA256SUMS) ;;
    katago-SHA256SUMS) [ "$(old_sum SHA256SUMS "$f")" = "$(sha_of "$WORK/old/$f")" ] || NO_SUM="$NO_SUM $f" ;;
    *) [ -n "$(old_sum SHA256SUMS "$f")" ] || NO_SUM="$NO_SUM $f" ;;
  esac
  case "$f" in katago-*.tar.gz) [ -n "$(old_sum katago-SHA256SUMS "$f")" ] || NO_KSUM="$NO_KSUM $f" ;; esac
done
[ -n "$GROUPS_IN$NO_SUM$NO_KSUM" ] || [ "$NEED_APP" = yes ] || die "$TAG already has every platform asked for: nothing to add"
[ -z "$NO_SUM$NO_KSUM" ] || say "$TAG's checksum files don't list:$(printf '%s\n' $NO_SUM $NO_KSUM | sort -u | sed 's/^/ /' | tr -d '\n'); they're renewed"
for p in $GROUPS_IN; do
  case "$p" in android) r="$ANDROID_RUN" ;; *) r="$COMPUTER_RUN" ;; esac
  for a in $(artifacts_of "$p"); do fetch "$r" "$a"; done
done
[ "$NEED_APP" = no ] || fetch "$COMPUTER_RUN" ts-app
say "downloaded the artifacts"

# KataGo's version, from the engine archives' names (one version for every target)
KV=""
for p in $GROUPS_IN; do
  for t in $(targets_of "$p"); do
    k="$(find "$WORK/dl/katago-$t" -name "katago-*-$t.tar.gz" -type f | head -1)"
    [ -n "$k" ] || die "the katago-$t artifact has no katago-<version>-$t.tar.gz"
    v="$(basename "$k")"; v="${v#katago-}"; v="${v%-$t.tar.gz}"
    [ -z "$KV" ] || [ "$KV" = "$v" ] || die "the engine archives have different KataGo versions ($KV, $v)"
    KV="$v"
  done
done

# ---------- 7. every file there, sizes and types sane ----------
mkdir -p "$WORK/out"
place() {   # name, source → out/, with its size and type checked
  local n="$1" src="$2" sz min want got
  [ -n "$src" ] && [ -f "$src" ] || die "$n is missing from its CI artifact"
  sz="$(size_of "$src")"; min="$(min_size "$n")"
  [ "$sz" -ge "$min" ] || die "$n is only $sz bytes (a real one is at least $min): a broken build?"
  [ "$sz" -le "$MAX_SIZE" ] || die "$n is $sz bytes: too big for a GitHub release"
  case "$n" in
    *.tar.gz) want=1f8b; got="$(magic_of "$src" 2)" ;;
    *.exe) want=4d5a; got="$(magic_of "$src" 2)" ;;
    *.pkg) want=78617221; got="$(magic_of "$src" 4)" ;;                  # xar!
    *.apk) want=504b0304; got="$(magic_of "$src" 4)" ;;                  # PK..
    *.sh) want=2321; got="$(magic_of "$src" 2)" ;;                       # #!
    *.json) want=7b; got="$(magic_of "$src" 1)" ;;                       # {
    *) want=""; got="" ;;
  esac
  [ "$got" = "$want" ] || die "$n isn't what its name says (it starts with bytes $got)"
  cp "$src" "$WORK/out/$n"
}
for p in $GROUPS_IN; do
  case "$p" in
    android) place Gobana.apk "$(find1 android-app Gobana.apk)"; place Gobana.apk.json "$(find1 android-app Gobana.apk.json)" ;;
    windows) place Gobana-Setup.exe "$(find1 ts-windows-installer Gobana-Setup.exe)" ;;
    mac)     place Gobana.pkg "$(find1 ts-mac-installer Gobana.pkg)" ;;
    linux)   place gobana-linux-x64.tar.gz "$(find1 ts-linux-x64 gobana-linux-x64.tar.gz)"
             place gobana-linux-arm64.tar.gz "$(find1 ts-linux-arm64 gobana-linux-arm64.tar.gz)" ;;
  esac
  for t in $(targets_of "$p"); do place "katago-$KV-$t.tar.gz" "$(find1 "katago-$t" "katago-$KV-$t.tar.gz")"; done
done
if [ "$NEED_APP" = yes ]; then
  place gobana-app.tar.gz "$(find1 ts-app gobana-app.tar.gz)"
  place gobana-app.json "$(find1 ts-app gobana-app.json)"
fi
# files the release has already (an addition that was cut off, or one computer more) stay as they are, if they're this very
# build's: its info file says so, or else the files themselves
there() { [ -f "$WORK/there/$1" ] || gh release download "$TAG" --repo "$REPO" --pattern "$1" --dir "$WORK/there" >/dev/null || die "couldn't read $TAG's $1"; }
if [ -n "$ADD_TO" ]; then
  for f in $(ls "$WORK/out"); do
    in_release "$f" || continue
    was="$(old_sum SHA256SUMS "$f")"
    case "$f" in Gobana.apk) info=Gobana.apk.json ;; *) info=gobana-app.json ;; esac
    if [ -z "$was" ] && { [ "$f" = "$info" ] || ! in_release "$info"; }; then there "$f"; was="$(sha_of "$WORK/there/$f")"; fi
    [ -z "$was" ] || [ "$was" = "$(sha_of "$WORK/out/$f")" ] || die "$TAG already has $f from another build: adding files from this run would mix two builds"
  done
fi
say "every file is there, with a sane size and type"

# ---------- 8. the info files: builds, checksums, commits ----------
COMMITS=""
if [ -f "$WORK/out/Gobana.apk.json" ]; then
  eval "$(jvars '({AV: j.version, AC: j.versionCode, AS: String(j.sha256||"").toLowerCase(), ACM: j.commit})' < "$WORK/out/Gobana.apk.json")"
  [[ "$AC" =~ ^[0-9]+$ ]] || die "Gobana.apk.json has no versionCode"
  [[ "$AS" =~ ^[0-9a-f]{64}$ ]] || die "Gobana.apk.json has no sha256"
  [[ "$ACM" =~ ^[0-9a-f]{40}$ ]] || die "Gobana.apk.json has no commit"
  [[ "$AV" == "$BASE" || "$AV" == "$BASE"-* ]] || die "Gobana.apk.json's version $AV isn't $BASE's"
  [ "$AC" = "$ANDROID_CODE" ] || die "Gobana.apk.json's versionCode $AC isn't run $ANDROID_RUN's ($ANDROID_CODE): an artifact from another run?"
  [ "$(sha_of "$WORK/out/Gobana.apk")" = "$AS" ] || die "Gobana.apk's sha256 ($(sha_of "$WORK/out/Gobana.apk")) isn't the one in Gobana.apk.json ($AS)"
  say "android: $AV, versionCode $AC; the APK's sha256 matches Gobana.apk.json"
  COMMITS="$COMMITS $ACM"
fi
if [ "$NEED_APP" = yes ]; then
  eval "$(jvars '({PV: j.version, PB: j.build, PS: String(j.sha256||"").toLowerCase(), PCM: j.commit})' < "$WORK/out/gobana-app.json")"
  [[ "$PB" =~ ^[0-9]+$ ]] || die "gobana-app.json has no build"
  [[ "$PS" =~ ^[0-9a-f]{64}$ ]] || die "gobana-app.json has no sha256"
  [[ "$PCM" =~ ^[0-9a-f]{40}$ ]] || die "gobana-app.json has no commit"
  [[ "$PV" == "$BASE" || "$PV" == "$BASE"-* ]] || die "gobana-app.json's version $PV isn't $BASE's"
  [ "$PB" = "$APP_BUILD" ] || die "gobana-app.json's build $PB isn't run $COMPUTER_RUN's ($APP_BUILD): an artifact from another run?"
  [ "$(sha_of "$WORK/out/gobana-app.tar.gz")" = "$PS" ] || die "gobana-app.tar.gz's sha256 isn't the one in gobana-app.json"
  SUMS_APP="$(find1 ts-app SHA256SUMS)"
  [ -z "$SUMS_APP" ] || grep -q "^$PS  *\*\{0,1\}gobana-app.tar.gz" "$SUMS_APP" || die "gobana-app.tar.gz's sha256 isn't the one in the App bundle's SHA256SUMS"
  INNER="$(tar -xzOf "$WORK/out/gobana-app.tar.gz" ./BUILD.json 2>/dev/null || tar -xzOf "$WORK/out/gobana-app.tar.gz" BUILD.json 2>/dev/null)" \
    || die "gobana-app.tar.gz has no BUILD.json: not an app archive with a build number"
  [ "$(echo "$INNER" | jget 'j.build+" "+j.name')" = "$PB $PV" ] || die "the app archive's BUILD.json ($(echo "$INNER" | jget 'j.build+" "+j.name')) isn't gobana-app.json's ($PB $PV)"
  say "computers: $PV, build $PB; the archive, gobana-app.json, SHA256SUMS and the BUILD.json inside agree"
  COMMITS="$COMMITS $PCM"
  case "$PV" in *-*) ;; *) echo "! $PV is a full release's name (built on main): computers that install it default to the Stable channel" >&2 ;; esac
fi

# ---------- 9. the APK: release-signed, not a debug build ----------
if [ -f "$WORK/out/Gobana.apk" ]; then
  APKINFO="$(node "$HERE/apk-info.js" "$WORK/out/Gobana.apk")" || die "Gobana.apk isn't a signed APK"
  eval "$(echo "$APKINFO" | jvars '({DBG: j.debuggable, DCERT: j.debugCert, CERT: j.cert})')"
  [ "$DBG" = "false" ] || die "Gobana.apk is a debug build (its manifest is debuggable)"
  [ "$DCERT" = "false" ] || die "Gobana.apk is signed with Android's debug key (the run had no release key): it couldn't update anyone's install"
  [[ "$CERT" == "$RELEASE_CERT_PREFIX"* ]] || die "Gobana.apk isn't signed with Gobana's release key (certificate SHA-256 $CERT)"
  say "the APK is signed with the release key and isn't a debug build"
  case "$AV" in *-*) ;; *) echo "! $AV is a full release's name (built on main): a new install of it defaults to the Stable channel" >&2 ;; esac
fi

# ---------- 10. the commit the files were built from ----------
# A pull request's run builds GitHub's merge commit (refs/pull/N/merge), which no branch holds: use the branch's head
# commit, but only when its files are the very same
for c in $COMMITS; do
  [ "$c" != "$HEAD_SHA" ] || continue
  for r in $USED_RUNS; do [ "$(run_var RUN_EVENT "$r")" = pull_request ] || die "a file's commit ${c:0:12} isn't the run's head commit ${HEAD_SHA:0:12}"; done
  MERGE="$(gh api "repos/$REPO/git/commits/$c" 2>/dev/null)" || die "the pull request's merge commit ${c:0:12} can't be read any more: run CI again on the branch"
  HEADC="$(gh api "repos/$REPO/git/commits/$HEAD_SHA")" || die "can't read the branch's head commit ${HEAD_SHA:0:12}"
  echo "$MERGE" | jget "(j.parents||[]).some(p=>p.sha===\"$HEAD_SHA\")" | grep -qx true \
    || die "${c:0:12} isn't the merge commit of the run's head ${HEAD_SHA:0:12}"
  MTREE="$(echo "$MERGE" | jget 'j.tree&&j.tree.sha')"; HTREE="$(echo "$HEADC" | jget 'j.tree&&j.tree.sha')"
  [ -n "$MTREE" ] && [ "$MTREE" = "$HTREE" ] || die "the files were built from a merge of $HEAD_BRANCH with main whose files differ from $HEAD_BRANCH's head: merge main into the branch (or rebase), let CI build it again, and publish that run"
  say "built from the pull request's merge commit ${c:0:12}, whose files are $HEAD_BRANCH's head ${HEAD_SHA:0:12}"
done
TARGET="$HEAD_SHA"
# get-gobana.sh from the same commit
case " $GROUPS_IN " in *" linux "*)
  gh api "repos/$REPO/contents/ts/installer/linux/get-gobana.sh?ref=$TARGET" -H "Accept: application/vnd.github.raw" > "$WORK/get-gobana.sh" 2>/dev/null \
    || die "couldn't read ts/installer/linux/get-gobana.sh at ${TARGET:0:12}"
  place get-gobana.sh "$WORK/get-gobana.sh" ;;
esac

# what the release has already isn't sent again
if [ -n "$ADD_TO" ]; then
  for f in $(ls "$WORK/out"); do if in_release "$f"; then mv "$WORK/out/$f" "$WORK/kept/$f"; say "$f: already in $TAG, from this build"; fi; done
fi

# ---------- 11. the checksum files, checked again against the files ----------
sum_there() { if [ -f "$WORK/kept/$1" ]; then sha_of "$WORK/kept/$1"; else there "$1"; sha_of "$WORK/there/$1"; fi; }    # of a file in the release
cd "$WORK/out"
if ls katago-*.tar.gz >/dev/null 2>&1 || [ -n "$NO_KSUM" ]; then
  : > katago-SHA256SUMS.new
  [ -z "$ADD_TO" ] || cat "$WORK/old/katago-SHA256SUMS" >> katago-SHA256SUMS.new
  for f in $NO_KSUM; do s="$(sum_there "$f")" || exit 1; echo "$s  $f" >> katago-SHA256SUMS.new; done
  for f in $(ls | grep '^katago-.*\.tar\.gz$'); do echo "$(sha_of "$f")  $f" >> katago-SHA256SUMS.new; done
  sort -k2 -u katago-SHA256SUMS.new > katago-SHA256SUMS; rm katago-SHA256SUMS.new
fi
: > SHA256SUMS.new
if [ -n "$ADD_TO" ]; then
  grep -v '  \*\{0,1\}katago-SHA256SUMS$' "$WORK/old/SHA256SUMS" >> SHA256SUMS.new || true
  if [ ! -f katago-SHA256SUMS ] && in_release katago-SHA256SUMS; then echo "$(sha_of "$WORK/old/katago-SHA256SUMS")  katago-SHA256SUMS" >> SHA256SUMS.new; fi
  for f in $NO_SUM; do [ "$f" != katago-SHA256SUMS ] || continue; s="$(sum_there "$f")" || exit 1; echo "$s  $f" >> SHA256SUMS.new; done
fi
for f in $(ls | grep -v '^SHA256SUMS'); do echo "$(sha_of "$f")  $f" >> SHA256SUMS.new; done
sort -k2 -u SHA256SUMS.new > SHA256SUMS; rm SHA256SUMS.new
# every line again, for the files this run attaches (the others are already in the release)
while read -r sum name; do
  name="${name#\*}"
  [ -f "$name" ] || { in_release "$name" && continue; die "SHA256SUMS lists $name, which isn't attached"; }
  [ "$(sha_of "$name")" = "$sum" ] || die "SHA256SUMS: $name doesn't match"
done < SHA256SUMS
[ ! -f katago-SHA256SUMS ] || while read -r sum name; do
  [ -f "$name" ] || { in_release "$name" && continue; die "katago-SHA256SUMS lists $name, which isn't attached"; }
  [ "$(sha_of "$name")" = "$sum" ] || die "katago-SHA256SUMS: $name doesn't match"
done < katago-SHA256SUMS
cd - >/dev/null
say "SHA256SUMS$( [ -f "$WORK/out/katago-SHA256SUMS" ] && echo " and katago-SHA256SUMS") checked against the files"

# ---------- 12. publish ----------
FILES=()
for f in $(ls "$WORK/out" | sort); do FILES+=("$WORK/out/$f"); done
echo
echo "$TAG: $(ls "$WORK/out" | sort | tr '\n' ' ')"
for p in $INCLUDED; do
  case " $SKIP " in *" $p "*) echo "  $p: already in the release" ;; *) echo "  $p: included" ;; esac
done
for p in $LEFT_OUT; do echo "  $p: LEFT OUT (--without $p)"; done
if [ -n "$ADD_TO" ]; then
  CMD=(gh release upload "$TAG" "${FILES[@]}" --repo "$REPO" --clobber)
  EDIT=(); [ -z "$NOTES" ] || EDIT=(gh release edit "$TAG" --repo "$REPO" --notes-file "$NOTES")
else
  KIND=--latest; [ -z "$FULL" ] || { KIND=--prerelease; say "there is a full release ($FULL): this beta is a pre-release, not Latest"; }
  CMD=(gh release create "$TAG" "${FILES[@]}" --repo "$REPO" --target "$TARGET" --title "Gobana $BASE beta $BETA" --notes-file "$NOTES" "$KIND")
  EDIT=()
fi
if [ -n "$LEFT_OUT" ]; then
  loud "LEFT OUT ON PURPOSE (--without): $LEFT_OUT" "$TAG has NO download for: $LEFT_OUT"
fi
if [ "$PUBLISH" != yes ]; then
  echo
  echo "Dry run: every check passed. To publish, run this again with --publish. It would run:"
  printf ' %q' "${CMD[@]}"; echo
  [ "${#EDIT[@]}" -eq 0 ] || { printf ' %q' "${EDIT[@]}"; echo; }
  exit 0
fi
"${CMD[@]}"
[ "${#EDIT[@]}" -eq 0 ] || "${EDIT[@]}"
# what GitHub now says: a normal release (not a pre-release or draft), and for a new beta the latest one; with a full
# release out, a pre-release, and the latest is still another one
WANT_PRE=false; [ -z "$FULL" ] || WANT_PRE=true
gh release view "$TAG" --repo "$REPO" --json tagName,isPrerelease,isDraft,url \
  | jget '`${j.tagName}: ${j.isPrerelease?"a pre-release":"a normal release"}${j.isPrerelease!=='"$WANT_PRE"'?" (it should be the other kind!)":""}${j.isDraft?" (DRAFT!)":""} ${j.url}`'
LATEST="$(gh api "repos/$REPO/releases/latest" --jq .tag_name 2>/dev/null || true)"
if [ -z "$ADD_TO" ] && [ -n "$FULL" ]; then
  [ "$LATEST" != "$TAG" ] && echo "GitHub's latest release is still ${LATEST:-unknown}" \
    || echo "! $TAG is GitHub's latest release: mark $FULL Latest on its page" >&2
elif [ -z "$ADD_TO" ]; then
  [ "$LATEST" = "$TAG" ] && echo "$TAG is the latest release: releases/latest/download/<file> gives it" \
    || echo "! GitHub's latest release is ${LATEST:-unknown}, not $TAG: mark it Latest on its page" >&2
fi
