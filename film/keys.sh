mkdir -p target/film
sw_vers -productVersion; clang++ -std=c++20 -fobjc-arc -framework AppKit film/keys.mm -o /tmp/keys && (/tmp/keys & p=$!; for i in $(seq 1 45); do sleep 1; kill -0 $p 2>/dev/null || break; done; screencapture -x target/film/end.png; kill $p 2>/dev/null; true); echo "KEYS exit $?"
