#!/bin/sh
# install.sh <prefix> [--link]
set -eu

prefix="$1"
mode="${2:-copy}"
root="$(cd "$(dirname "$0")/../.." && pwd -P)"

fail() { echo "install: $*" >&2; exit 1; }
. "$root/.justfiles/scripts/platform.sh"

case "$prefix" in /*) ;; *) fail "the prefix must be an absolute path" ;; esac
[ -n "$os" ] || fail "term-mpc runs on macOS and Linux only (found $(uname -s))"
command -v node >/dev/null || fail "Node 24 or newer is required (node not found)"
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 24 ] || fail "Node 24 or newer is required (found $(node -v))"
if [ "$os" = mac ]; then
  command -v cc >/dev/null || echo "install: no C compiler found; sound will fall back to ffmpeg or afplay" >&2
else
  player=""
  for p in $linux_outputs; do command -v "$p" >/dev/null && { player="$p"; break; }; done
  [ -n "$player" ] || echo "install: no audio player found (pw-cat, pacat, paplay, ffmpeg, aplay); install pipewire, pulseaudio-utils or alsa-utils" >&2
  command -v pactl >/dev/null || echo "install: pactl not found; input devices will not be listed" >&2
fi
command -v ffmpeg >/dev/null || echo "install: ffmpeg not found; sampling and non-WAV import will not work" >&2

bin="$prefix/bin"
mkdir -p "$bin"

if [ "$mode" = "--link" ]; then
  app="$root"
  [ -d "$app/node_modules/tui" ] || (cd "$app" && npm ci)
else
  app="$prefix/share/term-mpc"
  mkdir -p "$app"
  set -- "$root/src" "$root/native" "$root/samples" "$root/content" "$root/docs" "$root/assets" \
    "$root/package.json" "$root/package-lock.json" "$root/README.md" "$root/PARITY.md"
  if command -v rsync >/dev/null; then
    rsync -a --delete --exclude node_modules "$@" "$app/"
  else
    echo "install: rsync not found; copying over the old app without removing stale files" >&2
    cp -R "$@" "$app/"
  fi
  (cd "$app" && npm ci --omit=dev --no-audit --no-fund --silent)
fi

if [ "$os" = mac ]; then
  shown="~/Library/Application Support/term-mpc/projects"
else
  shown="$data_dir/projects"
fi

# The app picks its folders itself (environment, then the config file, then
# the per-user data folder), so the launcher only starts it.
launcher="$bin/term-mpc"
tmp="$launcher.$$"
cat > "$tmp" <<LAUNCHER
#!/bin/sh
exec node --experimental-strip-types "$app/src/app.ts" "\$@"
LAUNCHER
chmod 755 "$tmp"
mv "$tmp" "$launcher"

echo "installed: $launcher"
echo "app:       $app"
echo "projects:  $shown (term-mpc config shows every setting)"
case ":$PATH:" in
  *":$bin:"*) echo "run: term-mpc" ;;
  *) echo "add $bin to your PATH, then run: term-mpc" ;;
esac
