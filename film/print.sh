set -uo pipefail
command -v ffmpeg >/dev/null || brew install -q ffmpeg > /tmp/brew.log 2>&1; command -v zstd >/dev/null || brew install -q zstd
out=$PWD/target/film; mkdir -p "$out" /tmp/apps/b /tmp/apps/a; clang++ -fobjc-arc -framework AppKit film/press.mm -o /tmp/press || exit 1
ls "$AGENT_DOWNLOADS"/*/*; tar -xf $(ls "$AGENT_DOWNLOADS"/*/*-after-*/Ardia.app.tar.zst) -C /tmp/apps/a; tar -xf $(ls "$AGENT_DOWNLOADS"/*/*/Ardia.app.tar.zst | grep -v -- -after-) -C /tmp/apps/b
sed 's#target/film/${side.side}-#target/film/${process.env.FILM}-${side.side}-#' film/patch.py > /tmp/patch.py; python3 /tmp/patch.py
for one in ${2:-dialog-save dialog-keys dialog-webkit}; do /tmp/press 53 0; /tmp/press move 95 645; FILM=$one scripts/agent/film-flow --visible --scenario $one --mode ${1:-light} --before /tmp/apps/b/Ardia.app --after /tmp/apps/a/Ardia.app --out "$out/$one.mp4" 2>&1 | grep -v "^SHOT" | tail -12; c=${PIPESTATUS[0]}; echo "PRINT $one exit $c"; [ "$c" = 0 ] || screencapture -x "$out/$one-failed.png"; done; ls "$out"; exit 0
