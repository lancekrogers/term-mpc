# Sourced by install.sh, uninstall.sh and doctor.sh: the platform and the
# folders the installed command uses there (src/platform.ts has the app's).
xdg() { case "${1:-}" in /*) printf '%s' "$1" ;; *) printf '%s' "$2" ;; esac; }
case "$(uname -s)" in
  Darwin)
    os=mac
    data_dir="$HOME/Library/Application Support/term-mpc"
    cache_dir="$HOME/Library/Caches/term-mpc"
    ;;
  Linux)
    os=linux
    data_dir="$(xdg "${XDG_DATA_HOME:-}" "$HOME/.local/share")/term-mpc-data"
    cache_dir="$(xdg "${XDG_CACHE_HOME:-}" "$HOME/.cache")/term-mpc"
    ;;
  *) os="" ;;
esac
# Output players the Linux sink tries, in its order (ffmpeg stands for its pulse and alsa outputs).
linux_outputs="pw-cat pacat paplay ffmpeg aplay"
