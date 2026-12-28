H=crates/ardia-engine/src/macos/dialog_keys.h; T=crates/ardia-engine/tests/dialog_keys.mm; sw_vers -productVersion; mkdir -p target/film
run() { c++ -std=c++20 -fobjc-arc -Wall -Wextra -Werror -I crates/ardia-engine/src/macos $T -framework AppKit -o /tmp/dk 2>/tmp/dk.err || { echo "NATIVE $1 DOES NOT COMPILE"; grep error /tmp/dk.err | head -5; return; }; /tmp/dk 2>/tmp/dk.err; echo "NATIVE $1 exit $?"; cut -c1-250 /tmp/dk.err | sed 's/^/NATIVE    /' | head -4; }
run fixed; cp $H /tmp/keep
plant() { python3 - "$H" "$2" "$3" <<'P'
import sys
f,o,n=sys.argv[1:]; s=open(f).read(); assert s.count(o)==1,(o,s.count(o)); open(f,"w").write(s.replace(o,n))
P
cmp -s $H /tmp/keep && echo "NATIVE $1 NOT PLANTED"; run "$1"; cp /tmp/keep $H; }
plant fault-menu-first 'ardia_dialog_keys::MovesOrDeletesText(event) &&' 'false &&'
plant fault-everywhere 'return dialog ? key : nil;' 'return dialog || key ? key : nil;'
plant fault-alerts-too ' || [NSStringFromClass(dialog.class) containsString:@"Alert"]' ''
plant fault-clicks-too '!gAsking || ' ''
plant fault-swallows 'return ran && !ardia_dialog_keys::gHeldBack;' 'return ran;'
plant fault-only-sheets ' || (key && key == NSApp.modalWindow)' ''
plant fault-no-save-panel ' || [key isKindOfClass:NSSavePanel.class]' ''
plant fault-all-commands 'return [@[ @"back", @"forward", @"reload", @"forceReload", @"stop", @"closeTab", @"closeWindow" ] containsObject:command ?: @""];' 'return command != nil;'
plant fault-read-only-text 'return ((NSText *)responder).editable;' 'return true;'
plant fault-remote-text 'return responder && [NSStringFromClass(responder.class) containsString:@"RemoteView"];' 'return false;'
plant fault-preview-unknown '[PageDialogs() addObject:from];' '(void)from;'
plant fault-popups-too ' && [NSStringFromClass(from.class) hasPrefix:@"NativeWidgetMac"]' ''
plant fault-the-page-itself 'from != page && ' '((void)page, true) && '
plant fault-preview-not-held '  if ([PageDialogs() containsObject:dialog]) {
    gHeldBack = true;
    return true;
  }
' ''
