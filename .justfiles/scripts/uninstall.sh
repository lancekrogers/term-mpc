#!/bin/sh
# uninstall.sh <prefix> — removes the command only; nothing is deleted in bulk.
set -eu

prefix="$1"
launcher="$prefix/bin/term-mpc"

if [ -f "$launcher" ]; then
  rm "$launcher"
  echo "removed: $launcher"
else
  echo "not installed: $launcher"
fi
[ -d "$prefix/share/term-mpc" ] && echo "left in place (app copy):   $prefix/share/term-mpc"
[ -d "$HOME/Library/Application Support/term-mpc" ] && echo "left in place (your projects): ~/Library/Application Support/term-mpc"
[ -d "$HOME/Library/Caches/term-mpc" ] && echo "left in place (audio helper): ~/Library/Caches/term-mpc"
exit 0
