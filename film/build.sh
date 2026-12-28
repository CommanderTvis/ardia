set -u; mkdir -p target/film; date +%T
scripts/agent/film-macos-app before --before "$1" --out target/before > /tmp/b.log 2>&1; echo "BUILD before exit $?"; tail -3 /tmp/b.log | cut -c1-300; date +%T
scripts/agent/film-macos-app after --out target/after > /tmp/a.log 2>&1; echo "BUILD after exit $?"; tail -3 /tmp/a.log | cut -c1-300; date +%T
echo done > target/film/done.txt
