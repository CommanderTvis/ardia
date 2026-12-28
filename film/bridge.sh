mkdir -p target/film; B=crates/ardia-engine/src/macos/bridge.mm
t() { ARDIA_TEST_DESKTOP= cargo test -p ardia-engine --test appkit_main_thread > /tmp/t.log 2>&1; echo "BRIDGE $1 exit $?"; grep -E "print preview|^error|error\[|-->|FAILED" /tmp/t.log | cut -c1-260 | sed 's/^/BRIDGE    /' | head -${2:-6}; }
rustfmt --check --edition 2024 crates/ardia-engine/tests/appkit_main_thread/cases.rs > /tmp/f.log 2>&1; echo "BRIDGE fmt exit $?"; head -30 /tmp/f.log | sed 's/^/BRIDGE    /'
t fixed 30; cp $B /tmp/keep
p() { python3 - "$B" "$2" "$3" <<'P'
import sys
f,o,n=sys.argv[1:]; s=open(f).read(); assert s.count(o)==1,(o,s.count(o)); open(f,"w").write(s.replace(o,n))
P
cmp -s $B /tmp/keep && echo "BRIDGE $1 NOT PLANTED"; t "$1"; cp /tmp/keep $B; }
p fault-not-registered '  ardia_dialog_keys::NotePageDialog(window.window, event.window);' ''
p fault-not-held-back ' || ardia_dialog_keys::HoldBack(command[@"command"])' ''
p fault-plain-menu '[[ABMenuBar alloc] initWithTitle:@"Main Menu"]' '[[NSMenu alloc] initWithTitle:@"Main Menu"]'
