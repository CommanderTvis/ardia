set -euo pipefail
scripts/agent/film-macos-app before --before "$1" --out target/before
scripts/agent/film-macos-app after --out target/after
command -v ffmpeg || brew install ffmpeg
node film/sigterm.mjs
