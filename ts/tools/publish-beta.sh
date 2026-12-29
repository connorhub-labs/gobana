#!/usr/bin/env bash
# Publish an Android app built by CI as a public beta: a GitHub PRE-release v<version>-beta.<n> of
# connorhub-labs/gobana with Gobana.apk, Gobana.apk.json and SHA256SUMS. The app's Beta channel offers it
# (core/src/appupdate.ts); Stable, the computers' updater and the README's releases/latest links ignore pre-releases.
#
#   ts/tools/publish-beta.sh <CI run id> <beta number> <notes file> [--publish]
#
# Run by a maintainer with gh signed in (gh auth status), from anywhere in a checkout (it needs node for
# ts/tools/apk-info.js). Without --publish it is a DRY RUN: every check is made and the gh release command is printed,
# not run. The run id is the number in the address of the "Installers (TypeScript)" run that built the APK
# (github.com/connorhub-labs/gobana/actions/runs/<id>). The notes file: start from docs/beta-release-notes.md.
#
# It checks that the run's "Android app" job succeeded; downloads its android-app artifact; checks that the APK's
# sha256 is the one in Gobana.apk.json, that it's signed with Gobana's release key and not a debug build; refuses
# when the tag or release exists or the versionCode isn't higher than every published release's; and targets the
# commit the APK was built from (for a pull request CI builds a merge commit: the branch's head commit is used when
# its files are the same, so the published source matches the APK; otherwise it stops).
# GOBANA_REPO overrides the repository and GOBANA_RELEASE_CERT the release certificate's SHA-256 (tests, with a stub gh:
# ts/packages/core/test/publish-beta.test.ts).
set -euo pipefail

REPO="${GOBANA_REPO:-connorhub-labs/gobana}"
JOB_NAME="Android app"
ARTIFACT="android-app"
# the release key's certificate, as CI checks it (.github/workflows/ts-installers.yml, job android)
RELEASE_CERT_PREFIX="${GOBANA_RELEASE_CERT:-9677056df7105305d5b82be85252}"     # (the override: tests' fake APKs)
HERE="$(cd "$(dirname "$0")" && pwd)"

die() { echo "publish-beta: $*" >&2; exit 1; }
say() { echo "• $*"; }
usage() { sed -n '2,/^set -euo/p' "$0" | sed -e '/^set -euo/d' -e 's/^# \{0,1\}//' >&2; exit 2; }

PUBLISH=no
ARGS=()
for a in "$@"; do
  case "$a" in
    --publish) PUBLISH=yes ;;
    --dry-run) PUBLISH=no ;;
    -h|--help) usage ;;
    --*) die "unknown option $a" ;;
    *) ARGS+=("$a") ;;
  esac
done
[ "${#ARGS[@]}" -eq 3 ] || usage
RUN="${ARGS[0]}"; BETA="${ARGS[1]}"; NOTES="${ARGS[2]}"
[[ "$RUN" =~ ^[0-9]+$ ]] || die "the run id is a number (from the run's address), not '$RUN'"
[[ "$BETA" =~ ^[1-9][0-9]{0,3}$ ]] || die "the beta number is a whole number from 1, not '$BETA'"
[ -s "$NOTES" ] || die "the notes file '$NOTES' is missing or empty (start from docs/beta-release-notes.md)"
command -v gh >/dev/null || die "gh (GitHub's command line tool) isn't installed"
command -v node >/dev/null || die "node isn't installed (it reads the JSON and the APK)"
gh auth status >/dev/null 2>&1 || die "gh isn't signed in: run gh auth login"

# a value from JSON on stdin: node -e with a JavaScript expression over the parsed value j
jget() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const v=('"$1"');process.stdout.write(v===undefined||v===null?"":typeof v==="object"?JSON.stringify(v):String(v))})'; }
sha_of() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/gobana-beta.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# 1. the run: its Android app job succeeded
say "CI run $RUN of $REPO"
RUNJSON="$(gh run view "$RUN" --repo "$REPO" --json databaseId,event,headBranch,headSha,workflowName,jobs)" || die "couldn't read run $RUN"
EVENT="$(echo "$RUNJSON" | jget 'j.event')"
HEAD_SHA="$(echo "$RUNJSON" | jget 'j.headSha')"
HEAD_BRANCH="$(echo "$RUNJSON" | jget 'j.headBranch')"
JOB="$(echo "$RUNJSON" | jget "(j.jobs||[]).filter(x=>x.name===\"$JOB_NAME\").map(x=>x.status+\"/\"+x.conclusion).join(\",\")")"
[ -n "$JOB" ] || die "run $RUN has no \"$JOB_NAME\" job (is it an Installers (TypeScript) run?)"
[ "$JOB" = "completed/success" ] || die "the \"$JOB_NAME\" job of run $RUN didn't succeed ($JOB)"
say "the $JOB_NAME job succeeded ($EVENT on $HEAD_BRANCH, head ${HEAD_SHA:0:12})"

# 2. its android-app artifact
gh run download "$RUN" --repo "$REPO" --name "$ARTIFACT" --dir "$WORK/dl" >/dev/null || die "couldn't download the $ARTIFACT artifact (artifacts expire after 90 days)"
APK="$(find "$WORK/dl" -name Gobana.apk -type f | head -1)"
INFO="$(find "$WORK/dl" -name Gobana.apk.json -type f | head -1)"
[ -n "$APK" ] && [ -n "$INFO" ] || die "the artifact has no Gobana.apk and Gobana.apk.json"
VERSION="$(jget 'j.version' < "$INFO")"
CODE="$(jget 'j.versionCode' < "$INFO")"
WANT_SHA="$(jget 'String(j.sha256||"").toLowerCase()' < "$INFO")"
COMMIT="$(jget 'j.commit' < "$INFO")"
[[ "$CODE" =~ ^[0-9]+$ ]] || die "Gobana.apk.json has no versionCode"
[[ "$WANT_SHA" =~ ^[0-9a-f]{64}$ ]] || die "Gobana.apk.json has no sha256"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "Gobana.apk.json has no commit"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || die "Gobana.apk.json has no version"
say "build $VERSION, versionCode $CODE, commit ${COMMIT:0:12}"

# 3. the APK: the one Gobana.apk.json describes, release-signed, not a debug build
GOT_SHA="$(sha_of "$APK")"
[ "$GOT_SHA" = "$WANT_SHA" ] || die "Gobana.apk's sha256 ($GOT_SHA) isn't the one in Gobana.apk.json ($WANT_SHA)"
APKINFO="$(node "$HERE/apk-info.js" "$APK")" || die "Gobana.apk isn't a signed APK"
[ "$(echo "$APKINFO" | jget 'j.debuggable')" = "false" ] || die "Gobana.apk is a debug build (its manifest is debuggable)"
[ "$(echo "$APKINFO" | jget 'j.debugCert')" = "false" ] || die "Gobana.apk is signed with Android's debug key (the run had no release key): it couldn't update anyone's install"
CERT="$(echo "$APKINFO" | jget 'j.cert')"
[[ "$CERT" == "$RELEASE_CERT_PREFIX"* ]] || die "Gobana.apk isn't signed with Gobana's release key (certificate SHA-256 $CERT)"
say "sha256 matches; signed with the release key; not a debug build"

# 4. the commit the APK was built from. A pull request's run builds GitHub's merge commit (refs/pull/N/merge), which
# no branch holds: use the branch's head commit, but only when its files are the very same
TARGET="$COMMIT"
if [ "$COMMIT" != "$HEAD_SHA" ]; then
  [ "$EVENT" = "pull_request" ] || die "Gobana.apk.json's commit ${COMMIT:0:12} isn't the run's head commit ${HEAD_SHA:0:12}"
  MERGE="$(gh api "repos/$REPO/git/commits/$COMMIT" 2>/dev/null)" || die "the pull request's merge commit ${COMMIT:0:12} can't be read any more: run CI again on the branch"
  HEADC="$(gh api "repos/$REPO/git/commits/$HEAD_SHA")" || die "can't read the branch's head commit ${HEAD_SHA:0:12}"
  echo "$MERGE" | jget "(j.parents||[]).some(p=>p.sha===\"$HEAD_SHA\")" | grep -qx true \
    || die "${COMMIT:0:12} isn't the merge commit of the run's head ${HEAD_SHA:0:12}"
  MTREE="$(echo "$MERGE" | jget 'j.tree&&j.tree.sha')"; HTREE="$(echo "$HEADC" | jget 'j.tree&&j.tree.sha')"
  [ -n "$MTREE" ] && [ "$MTREE" = "$HTREE" ] || die "the APK was built from a merge of $HEAD_BRANCH with main whose files differ from $HEAD_BRANCH's head: merge main into the branch (or rebase), let CI build it again, and publish that run"
  TARGET="$HEAD_SHA"
  say "built from the pull request's merge commit ${COMMIT:0:12}, whose files are $HEAD_BRANCH's head: targeting ${HEAD_SHA:0:12}"
fi
gh api "repos/$REPO/commits/$TARGET" >/dev/null 2>&1 || die "commit ${TARGET:0:12} isn't in $REPO (was the branch pushed?)"

# 5. the tag: new, and the versionCode higher than every published release's
BASE="${VERSION%%-*}"; BASE="${BASE%%+*}"
TAG="v$BASE-beta.$BETA"
if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then die "release $TAG already exists"; fi
if gh api "repos/$REPO/git/ref/tags/$TAG" >/dev/null 2>&1; then die "tag $TAG already exists"; fi
# published (not draft) releases and pre-releases with Gobana.apk, one "<tag> json|none" line each; their versionCode
# comes from Gobana.apk.json (else the old formula, 1.2.3 → 1002003)
WITH_APK="$(gh api "repos/$REPO/releases?per_page=100" --paginate --jq \
  '.[] | select(.draft | not) | select(any(.assets[]; .name == "Gobana.apk")) | "\(.tag_name) \(if any(.assets[]; .name == "Gobana.apk.json") then "json" else "none" end)"')" \
  || die "couldn't list the releases"
HIGHEST=0; HIGHEST_TAG="(none)"
while read -r rtag has; do
  [ -n "${rtag:-}" ] || continue
  if [ "$has" = "json" ]; then
    mkdir -p "$WORK/rel/$rtag"
    gh release download "$rtag" --repo "$REPO" --pattern Gobana.apk.json --dir "$WORK/rel/$rtag" >/dev/null || die "couldn't read $rtag's Gobana.apk.json"
    rcode="$(jget 'j.versionCode' < "$WORK/rel/$rtag/Gobana.apk.json")"
  else
    rcode="$(echo "\"$rtag\"" | jget '(p=>p[0]*1e6+p[1]*1e3+p[2])(j.replace(/^v/,"").split(/[.-]/).slice(0,3).map(x=>/^\d+$/.test(x)?+x:0).concat([0,0,0]))')"
  fi
  [[ "$rcode" =~ ^[0-9]+$ ]] || die "$rtag's Gobana.apk.json has no versionCode"
  if [ "$rcode" -gt "$HIGHEST" ]; then HIGHEST="$rcode"; HIGHEST_TAG="$rtag"; fi
done <<< "$WITH_APK"
[ "$CODE" -gt "$HIGHEST" ] || die "versionCode $CODE isn't higher than $HIGHEST_TAG's $HIGHEST: nobody would be offered it (build a newer one)"
say "tag $TAG is new; versionCode $CODE > $HIGHEST ($HIGHEST_TAG)"
case "$VERSION" in
  *-*) ;;
  *) echo "! $VERSION is a full release's name (built on main): a new install of it defaults to the Stable channel, so" \
          "testers who install it must choose Me → Updates → Channel → Beta themselves" >&2 ;;
esac

# 6. what's attached: the APK, its info, and their checksums
mkdir -p "$WORK/out"
cp "$APK" "$INFO" "$WORK/out/"
(cd "$WORK/out" && for f in Gobana.apk Gobana.apk.json; do echo "$(sha_of "$f")  $f"; done > SHA256SUMS)

CMD=(gh release create "$TAG" "$WORK/out/Gobana.apk" "$WORK/out/Gobana.apk.json" "$WORK/out/SHA256SUMS"
     --repo "$REPO" --target "$TARGET" --title "Gobana $BASE beta $BETA" --notes-file "$NOTES"
     --prerelease --latest=false)
if [ "$PUBLISH" != yes ]; then
  echo
  echo "Dry run: every check passed. To publish, run this again with --publish. It would run:"
  printf ' %q' "${CMD[@]}"; echo
  exit 0
fi
"${CMD[@]}"
# what GitHub now says: a pre-release, not the latest release
gh release view "$TAG" --repo "$REPO" --json tagName,isPrerelease,isDraft,url | jget '`${j.tagName}: ${j.isPrerelease?"pre-release":"NOT a pre-release!"}${j.isDraft?" (draft)":""} ${j.url}`'
