#!/bin/sh
# uninstall.sh <prefix> — removes the command only; nothing is deleted in bulk.
set -eu

prefix="$1"
. "$(dirname "$0")/platform.sh"
launcher="$prefix/bin/term-mpc"

if [ -f "$launcher" ]; then
  rm "$launcher"
  echo "removed: $launcher"
else
  echo "not installed: $launcher"
fi
[ -d "$prefix/share/term-mpc" ] && echo "left in place (app copy):   $prefix/share/term-mpc"
[ -n "$os" ] && [ -d "$data_dir" ] && echo "left in place (your projects): $data_dir"
[ -n "$os" ] && [ -d "$cache_dir" ] && echo "left in place (audio helper): $cache_dir"
exit 0
