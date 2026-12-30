#!/usr/bin/env bash
set -euo pipefail

dir="$(cd "$(dirname "$0")/.." && pwd)"
repo_root="$(cd "$dir/../../.." && pwd)"
helper="$dir/reviewer-checkout.sh"
sandbox=$(mktemp -d /tmp/chorus-review-test.XXXXXXXX)
owned=""
cleanup() {
  if [ -n "$owned" ]; then (cd "$sandbox/repo" && "$helper" cleanup "$owned") || true; fi
  rm -r "$sandbox"
}
trap cleanup EXIT

# Both distributions enforce the same directory and lockfile checks.
cmp "$helper" "$repo_root/packages/chorus-hermes/chorus/chorus_hermes/reviewer-checkout.sh"
git init -q "$sandbox/repo"
mkdir "$sandbox/bin"
cat > "$sandbox/bin/npm" <<'NPM'
#!/usr/bin/env bash
set -euo pipefail
[ "$*" = 'ci --ignore-scripts' ]
printf '%s\n' "$PWD" > npm-install-fixture
NPM
chmod +x "$sandbox/bin/npm"
export PATH="$sandbox/bin:$PATH"

cd "$sandbox/repo"
printf '{}\n' > package.json
printf '{}\n' > package-lock.json
git add .
git -c user.email=fixture@example.test -c user.name=fixture commit -qm locked
git clone -q --bare . "$sandbox/origin"
git remote add origin "$sandbox/origin"
"$helper" fetch
sha=$(git rev-parse HEAD)
if "$helper" checkout HEAD; then exit 1; fi
owned=$("$helper" checkout "$sha")
[ "$(git -C "$owned" rev-parse HEAD)" = "$sha" ]
if git -C "$owned" symbolic-ref -q HEAD; then exit 1; fi
if "$helper" install "$sandbox/repo"; then exit 1; fi
if "$helper" cleanup "$sandbox/repo"; then exit 1; fi
git clone -q "$sandbox/origin" "$sandbox/foreign"
if (cd "$sandbox/foreign" && "$helper" cleanup "$owned"); then exit 1; fi
"$helper" install "$owned"
[ "$(cat "$owned/npm-install-fixture")" = "$(cd "$owned" && pwd -P)" ]
[ ! -e npm-install-fixture ]
rm "$owned/package-lock.json"
if "$helper" install "$owned"; then exit 1; fi
touch "$owned/yarn.lock"
if "$helper" install "$owned"; then exit 1; fi
"$helper" cleanup "$owned"
[ ! -e "$owned" ]
owned=""
[ "$(git rev-parse HEAD)" = "$sha" ]
echo 'Reviewer checkout tests passed'
