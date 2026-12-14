#!/usr/bin/env bash
set -euo pipefail
umask 077
shopt -s nullglob globstar
fail() { printf '%s\n' "$1" >&2; exit 1; }

check=false
if [[ $# == 1 && $1 == --check ]]; then
  check=true
elif [[ $# != 0 ]]; then
  fail 'Usage: bash install.sh [--check]'
fi
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || fail 'Use Ubuntu Desktop on x86_64.'
for tool in curl sha256sum tar xz; do
  command -v "$tool" >/dev/null || fail "Missing command: $tool"
done
src=$(cd -P -- "$(dirname -- "$0")" && pwd)
marker='# Managed by StreamTurn Desktop'
base=${TMPDIR:-/tmp}

if ! $check; then
  (( EUID != 0 )) || fail 'Run this as your desktop user without sudo.'
  command -v google-chrome >/dev/null || fail 'Install Google Chrome first.'
  systemctl --user show-environment >/dev/null 2>&1 || fail 'Run this in your desktop session.'
  base="$HOME/.local/opt"
  target="$base/streamturn"
  unit="$HOME/.config/systemd/user/streamturn.service"
  desktop="$HOME/.local/share/applications/streamturn.desktop"
  # Refuse to replace an unrelated installation, launcher or service.
  if [[ -e $target || -L $target ]]; then
    [[ -d $target && ! -L $target && -O $target && -f $target/.installed &&
       ! -L $target/.installed ]] && grep -Fxq "$marker" "$target/.installed" ||
      fail "An unrelated location already exists at $target."
  fi
  for path in "$unit" "$desktop"; do
    if [[ -e $path || -L $path ]]; then
      [[ -f $path && ! -L $path && -O $path ]] && grep -Fxq "$marker" "$path" ||
        fail "An unrelated file already exists at $path."
    fi
  done
  mkdir -p -- "$base"
fi

build=$(mktemp -d -- "$base/.streamturn-build.XXXXXXXX")
cleanup() {
  if [[ -d $build/previous ]]; then
    printf 'Previous installation retained at %s/previous\n' "$build" >&2
    return
  fi
  rm -rf -- "$build"
}
trap cleanup EXIT
mkdir "$build/app" "$build/home"
cd -- "$src"
for path in ./*.mjs ./*.js ./*.css ./*.html mark.svg config.example.json package.json package-lock.json \
            LICENSE-*.txt start.sh streamturn.service; do
  [[ -f $path && ! -L $path ]] || fail "Missing or invalid release file: $path"
  install -m 600 -- "$path" "$build/app/"
done

# Test in a temporary home. The installed app creates its own data on first start.
(
  export HOME="$build/home" XDG_CONFIG_HOME="$build/home/.config" XDG_DATA_HOME="$build/home/.local/share"
  unset NODE_OPTIONS NODE_PATH
  cd -- "$build/app"
  file=node-v24.24.0-linux-x64.tar.xz
  curl -fsSL --proto '=https' --proto-redir '=https' --max-time 180 "https://nodejs.org/dist/v24.24.0/$file" -o "$file"
  echo "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17  $file" | sha256sum -c -
  mkdir runtime
  tar -xJf "$file" --no-same-owner -C runtime --strip-components=1
  rm -- "$file"
  export PATH="$PWD/runtime/bin:$PATH"
  npm ci --ignore-scripts --no-fund --no-audit --registry=https://registry.npmjs.org/
  node --input-type=module -e "import { chromium } from 'playwright-core'; if (!chromium?.connectOverCDP) process.exit(1)"
  node --test ./*.test.mjs
  node app.mjs --check
  cd -- "$src"
  extras=(extras/**/*.test.mjs)
  if (( ${#extras[@]} )); then node --test "${extras[@]}"; fi
)
if $check; then
  echo 'Checks passed. No service or browser was started.'
  exit 0
fi

printf '%s\n' "$marker" > "$build/app/.installed"
cat > "$build/streamturn.desktop" <<EOF
[Desktop Entry]
$marker
Type=Application
Name=StreamTurn
Comment=Open the local Twitch and Kick dashboard
Exec=/bin/bash "$target/start.sh" --open
Terminal=false
Icon=$target/mark.svg
Categories=Network;
EOF
mkdir -p -- "${unit%/*}" "${desktop%/*}"
if [[ -d $target ]]; then mv -T -- "$target" "$build/previous"; fi
if ! mv -T -- "$build/app" "$target"; then
  if [[ -d $build/previous && ! -e $target ]]; then mv -T -- "$build/previous" "$target"; fi
  fail 'Could not install StreamTurn.'
fi
install -m 600 -- "$target/streamturn.service" "$unit"
install -m 600 -- "$build/streamturn.desktop" "$desktop"
systemctl --user daemon-reload
systemctl --user enable streamturn.service
systemctl --user restart streamturn.service
if [[ -d $build/previous ]]; then rm -rf -- "$build/previous"; fi
echo 'Open StreamTurn from Applications. To choose a Chrome window, paste http://127.0.0.1:17842/ into that window.'
