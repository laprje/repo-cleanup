#!/bin/zsh -il
# Double-click to start Repo Cleanup on a Mac.
cd "${0:A:h}" || exit 1
if ! command -v node >/dev/null; then
  print "\nRepo Cleanup needs Node.js, and it is not on this Mac yet.\n"
  print "1. Download the LTS installer from https://nodejs.org and open it."
  print "2. Double-click Repo Cleanup.command again.\n"
  read -sk "?Press any key to close."
  exit 1
fi
exec node server.mjs
