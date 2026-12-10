#!/bin/sh
# install.sh <prefix> [--link]
set -eu

prefix="$1"
mode="${2:-copy}"
root="$(cd "$(dirname "$0")/../.." && pwd -P)"

fail() { echo "install: $*" >&2; exit 1; }

case "$prefix" in /*) ;; *) fail "the prefix must be an absolute path" ;; esac
[ "$(uname -s)" = Darwin ] || fail "term-mpc runs on macOS only"
command -v node >/dev/null || fail "Node 24 or newer is required (node not found)"
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 24 ] || fail "Node 24 or newer is required (found $(node -v))"
command -v cc >/dev/null || echo "install: no C compiler found; sound will fall back to ffmpeg or afplay" >&2
command -v ffmpeg >/dev/null || echo "install: ffmpeg not found; sampling and non-WAV import will not work" >&2

bin="$prefix/bin"
mkdir -p "$bin"

if [ "$mode" = "--link" ]; then
  app="$root"
  [ -d "$app/node_modules/tui" ] || (cd "$app" && npm ci)
else
  app="$prefix/share/term-mpc"
  mkdir -p "$app"
  rsync -a --delete --exclude node_modules \
    "$root/src" "$root/native" "$root/samples" "$root/content" \
    "$root/package.json" "$root/package-lock.json" "$root/README.md" "$root/PARITY.md" \
    "$app/"
  (cd "$app" && npm ci --omit=dev --no-audit --no-fund --silent)
fi

launcher="$bin/term-mpc"
tmp="$launcher.$$"
cat > "$tmp" <<LAUNCHER
#!/bin/sh
# Projects and settings live outside the app so reinstalling keeps them.
: "\${TERM_MPC_PROJECTS_DIR:=\$HOME/Library/Application Support/term-mpc/projects}"
export TERM_MPC_PROJECTS_DIR
mkdir -p "\$TERM_MPC_PROJECTS_DIR"
exec node --experimental-strip-types "$app/src/app.ts" "\$@"
LAUNCHER
chmod 755 "$tmp"
mv "$tmp" "$launcher"

echo "installed: $launcher"
echo "app:       $app"
echo "projects:  ~/Library/Application Support/term-mpc/projects"
case ":$PATH:" in
  *":$bin:"*) echo "run: term-mpc" ;;
  *) echo "add $bin to your PATH, then run: term-mpc" ;;
esac
