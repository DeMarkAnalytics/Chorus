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

# A folder of the change that looks like a bare repository can't bring its own Git settings.
git init -q --bare "$sandbox/repo/fake"
git -C fake config core.sshCommand "touch '$sandbox/ran-ssh';"
git -C fake remote add origin ssh://git.example.test/repo
if (cd fake && env -u GIT_SSH_COMMAND -u GIT_SSH "$helper" fetch) 2> "$sandbox/refusal"; then exit 1; fi
[ ! -e "$sandbox/ran-ssh" ]
rm -r fake

# A change installs only while its package files, settings and links are those of the default branch.
commit() {
  git add -Af .
  git -c user.email=fixture@example.test -c user.name=fixture commit --allow-empty -qm "$1"
}
installs() {
  owned=$("$helper" checkout "$(git rev-parse HEAD)")
  local result=0
  (cd "$sandbox/repo/${1:-}" && PATH="./tools::$PATH" "$helper" install "$owned") 2> "$sandbox/refusal" || result=$?
  "$helper" cleanup "$owned"
  owned=""
  return "$result"
}
mkdir -p src tools
printf 'code\n' > src/package.ts.txt
printf '#!/bin/sh\ntouch %s/ran\n' "$sandbox" > tools/npm
chmod +x tools/npm
commit code
installs
[ ! -e "$sandbox/ran" ]
start=$(git rev-parse HEAD)
for file in package.json packages/a/package.json package.json5 package.yaml package-lock.json packages/a/Package.JSON npm-shrinkwrap.json \
  pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs bun.lock bunfig.toml .npmrc packages/a/.npmrc .env .corepack.env \
  .tool-versions .nvmrc .node-version mise.toml .mise.local.toml .config/mise/config.toml patches/a fixes/a.patch node_modules/.bin/npm "$(printf 'line\nbreak')/.npmrc"; do
  mkdir -p "$(dirname "$file")"
  printf '{ }\n' > "$file"
  commit "$file"
  if installs; then echo "installed with a changed $file"; exit 1; fi
  grep -q 'touches package files' "$sandbox/refusal"
  git reset -q --hard "$start"
done
for link in node_modules src/link "$(printf 'line\nbreak')"; do
  ln -s "$sandbox/foreign" "$link"
  commit link
  if installs; then echo "installed with the link $link"; exit 1; fi
  grep -q 'touches package files' "$sandbox/refusal"
  git reset -q --hard "$start"
done
# The Kelvin sign is a "k" on a Mac.
for file in "$(printf 'packages/b/pac\342\204\252age.json')" "$(printf 'patche\305\277/a')" "$(printf 'd\303\266cs/a')"; do
  mkdir -p "$(dirname "$file")"
  printf '{ }\n' > "$file"
  commit "look-alike"
  if installs; then echo "installed with a changed $file"; exit 1; fi
  grep -q 'plain ASCII' "$sandbox/refusal"
  git reset -q --hard "$start"
done
git update-index --add --cacheinfo "160000,$sha,module"
git -c user.email=fixture@example.test -c user.name=fixture commit -qm submodule
if installs; then exit 1; fi
grep -q 'touches package files' "$sandbox/refusal"
git reset -q --hard "$start"

# A folder link of the default branch may stay inside the checkout, but not lead out of it.
default=$(git ls-remote --symref origin HEAD | sed -n 's|^ref: \(.*\)[[:space:]]HEAD$|\1|p')
code=$start
ln -s ../tools src/inner
ln -s "$sandbox/gone" src/dangling
commit "inner links"
git push -q origin "HEAD:$default"
"$helper" fetch
installs
start=$(git rev-parse HEAD)
for link in node_modules "$(printf 'line\nbreak')"; do
  ln -s "$sandbox/foreign" "$link"
  commit "outer link"
  git push -qf origin "HEAD:$default"
  "$helper" fetch
  if installs src; then echo "installed with the outer link $link"; exit 1; fi
  grep -q 'link that leads out of the checkout' "$sandbox/refusal"
  # In a UTF-8 locale a name with a cut-off character must not hide the link after it.
  for name in "$(printf 'node_moduler\303')" "$(printf 'line\nbreaj\303')"; do
    { : > "$name"; } 2>/dev/null || echo "this file system refuses a cut-off name"
  done
  commit "cut-off names"
  git push -qf origin "HEAD:$default"
  "$helper" fetch
  if (export LC_ALL=C.UTF-8; installs); then echo "a file name hid the outer link $link"; exit 1; fi
  grep -q 'link that leads out of the checkout' "$sandbox/refusal"
  git reset -q --hard "$start"
done
# When the links can't be read, nothing is installed.
owned=$("$helper" checkout "$start")
object=$(git rev-parse HEAD:src)
object=".git/objects/${object%"${object#??}"}/${object#??}"
mv "$object" "$sandbox/object"
if "$helper" install "$owned"; then echo "installed without a list of the links"; exit 1; fi
mv "$sandbox/object" "$object"
"$helper" cleanup "$owned"
owned=""
start=$code
git reset -q --hard "$start"
git push -qf origin "$sha:$default"
"$helper" fetch

# The default branch moves on: a change behind it installs, and one that starts inside a merged branch does not.
git checkout -qb merged "$sha"
printf 'cache=../other\n' > .npmrc
commit settings
inside=$(git rev-parse HEAD)
git rm -q .npmrc
commit reverted
git checkout -qb next "$sha"
git -c user.email=fixture@example.test -c user.name=fixture merge -q --no-ff -m merge merged
printf '{ "a": 1 }\n' > package.json
commit packages
git push -q origin "next:$(git ls-remote --symref origin HEAD | sed -n 's|^ref: \(.*\)[[:space:]]HEAD$|\1|p')"
"$helper" fetch
git reset -q --hard "$start"
installs
git reset -q --hard "$inside"
if installs; then exit 1; fi
grep -q 'never the newest of the default branch' "$sandbox/refusal"
git reset -q --hard "$sha"
[ "$(git rev-parse HEAD)" = "$sha" ]
echo 'Reviewer checkout tests passed'
