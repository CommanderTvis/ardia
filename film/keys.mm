#import <AppKit/AppKit.h>
static NSMutableArray *ran; static int refuse; static BOOL gone;
static BOOL dialogKey() { NSWindow *k = NSApp.keyWindow; return k && (k.sheetParent || NSApp.modalWindow); }
static NSMenuItem *match(NSMenu *m, NSEvent *e) { NSEventModifierFlags mask = NSEventModifierFlagCommand|NSEventModifierFlagShift|NSEventModifierFlagOption|NSEventModifierFlagControl; for (NSMenuItem *i in m.itemArray) { if (i.submenu) { if (NSMenuItem *f = match(i.submenu, e)) return f; } else if (i.keyEquivalent.length && [i.keyEquivalent isEqualToString:e.charactersIgnoringModifiers] && (i.keyEquivalentModifierMask & mask) == (e.modifierFlags & mask)) return i; } return nil; }
@interface Bar : NSMenu @end
@interface T : NSObject <NSMenuItemValidation> @end
@implementation T
- (void)perform:(NSMenuItem *)i { [ran addObject:i.title]; }
- (BOOL)validateMenuItem:(NSMenuItem *)i { return !(refuse == 1 && NSApp.keyWindow && (NSApp.keyWindow.sheetParent || NSApp.modalWindow)); }
@end
@implementation Bar
- (BOOL)performKeyEquivalent:(NSEvent *)e { if (refuse == 2 && dialogKey()) { NSMenuItem *i = match(self, e); if ([i.target isKindOfClass:T.class]) return NO; } return [super performKeyEquivalent:e]; }
@end
static void spin(double s) { NSDate *u = [NSDate dateWithTimeIntervalSinceNow:s]; while (u.timeIntervalSinceNow > 0) { NSEvent *e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.02] inMode:NSDefaultRunLoopMode dequeue:YES]; if (e) [NSApp sendEvent:e]; } }
static void spinModal(double s) { NSDate *u = [NSDate dateWithTimeIntervalSinceNow:s]; while (u.timeIntervalSinceNow > 0) [NSRunLoop.currentRunLoop runMode:NSModalPanelRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]]; }
static void key(NSString *c, unsigned short code, NSEventModifierFlags f) { NSWindow *w = NSApp.keyWindow; for (int up = 0; up < 2; up++) { NSEvent *e = [NSEvent keyEventWithType:up ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint modifierFlags:f timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:w.windowNumber context:nil characters:c charactersIgnoringModifiers:c isARepeat:NO keyCode:code]; if (refuse == 3 && !up && dialogKey()) { NSMenuItem *i = match(NSApp.mainMenu, e); if ([i.target isKindOfClass:T.class]) { if (![w performKeyEquivalent:e]) [w sendEvent:e]; continue; } } [NSApp sendEvent:e]; } }
static NSTextField *field(NSView *v) { if ([v isKindOfClass:NSTextField.class] && ((NSTextField *)v).editable && !v.hiddenOrHasHiddenAncestor && ((NSTextField *)v).enabled) return (NSTextField *)v; for (NSView *s in v.subviews) if (NSTextField *f = field(s)) return f; return nil; }
static void probe(const char *where, NSTextField *f) {
  NSString *L = [NSString stringWithFormat:@"%C", (unichar)NSLeftArrowFunctionKey], *R = [NSString stringWithFormat:@"%C", (unichar)NSRightArrowFunctionKey];
  struct { NSString *c; unsigned short code; const char *name; NSEventModifierFlags f; } keys[] = {{L,123,"cmd-left",NSEventModifierFlagCommand|NSEventModifierFlagFunction|NSEventModifierFlagNumericPad},{R,124,"cmd-right",NSEventModifierFlagCommand|NSEventModifierFlagFunction|NSEventModifierFlagNumericPad},{@"[",33,"cmd-[",NSEventModifierFlagCommand},{@"r",15,"cmd-r",NSEventModifierFlagCommand},{@"w",13,"cmd-w",NSEventModifierFlagCommand},{@"a",0,"cmd-a",NSEventModifierFlagCommand}};
  for (int r = 0; r < 4; r++) { refuse = r; for (auto &k : keys) {
    NSText *ed = f.currentEditor; if (!ed) { [f.window makeFirstResponder:f]; ed = f.currentEditor; } if (!ed) { printf("KEYS %s no editor\n", where); return; }
    ed.selectedRange = NSMakeRange(ed.string.length / 2, 0); [ran removeAllObjects]; key(k.c, k.code, k.f);
    printf("KEYS %s refuse=%d %s: menu ran [%s], selection %lu+%lu of %lu, shown %d\n", where, r, k.name, [ran componentsJoinedByString:@","].UTF8String, ed.selectedRange.location, ed.selectedRange.length, ed.string.length, f.window.visible); } }
}
@interface V : NSView @end
@implementation V - (void)drawRect:(NSRect)r { [@"hello" drawAtPoint:NSMakePoint(20,20) withAttributes:nil]; } @end
int main() { @autoreleasepool {
  [NSApplication sharedApplication]; NSApp.activationPolicy = NSApplicationActivationPolicyRegular; ran = [NSMutableArray new]; T *t = [T new];
  NSMenu *bar = [Bar new]; auto sub = [&](NSString *n) { NSMenuItem *i = [bar addItemWithTitle:n action:nil keyEquivalent:@""]; i.submenu = [[NSMenu alloc] initWithTitle:n]; return i.submenu; };
  sub(@"App"); NSMenu *edit = sub(@"Edit"); [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"]; NSMenu *go = sub(@"Go");
  auto add = [&](NSString *n, NSString *k) { NSMenuItem *i = [go addItemWithTitle:n action:@selector(perform:) keyEquivalent:k]; i.target = t; };
  add(@"Back", @"["); add(@"Back2", [NSString stringWithFormat:@"%C", (unichar)NSLeftArrowFunctionKey]); add(@"Forward2", [NSString stringWithFormat:@"%C", (unichar)NSRightArrowFunctionKey]); add(@"Reload", @"r"); add(@"Close Tab", @"w"); NSApp.mainMenu = bar;
  [NSApp finishLaunching]; [NSApp activateIgnoringOtherApps:YES];
  NSWindow *w = [[NSWindow alloc] initWithContentRect:NSMakeRect(100,100,800,600) styleMask:15 backing:NSBackingStoreBuffered defer:NO]; w.releasedWhenClosed = NO; V *page = [[V alloc] initWithFrame:NSMakeRect(0,0,400,400)]; [w.contentView addSubview:page]; [w makeKeyAndOrderFront:nil]; spin(1); printf("KEYS active %d key %d\n", NSApp.active, w.keyWindow);
  auto panel = [] { NSPanel *p = [[NSPanel alloc] initWithContentRect:NSMakeRect(0,0,300,100) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO]; p.releasedWhenClosed = NO; NSTextField *f = [NSTextField textFieldWithString:@"some words here"]; f.frame = NSMakeRect(20,40,250,24); [p.contentView addSubview:f]; return p; };
  NSPanel *s = panel(); [w beginSheet:s completionHandler:nil]; spin(1); probe("sheet", field(s.contentView)); [w endSheet:s]; spin(.5);
  NSPanel *m = panel(); NSModalSession ms = [NSApp beginModalSessionForWindow:m]; [NSApp runModalSession:ms]; probe("modal", field(m.contentView)); [NSApp endModalSession:ms]; [m close]; spin(.5);
  NSSavePanel *sp = [NSSavePanel savePanel]; sp.nameFieldStringValue = @"some words"; [sp beginSheetModalForWindow:w completionHandler:^(NSModalResponse r) {}]; spin(4); { NSTextField *f = field(sp.contentView.superview ?: sp.contentView); printf("KEYS save key=%s field=%s first=%s\n", NSApp.keyWindow.className.UTF8String, f.className.UTF8String, NSApp.keyWindow.firstResponder.className.UTF8String); if (f) probe("save", f); else for (int r = 0; r < 4; r++) { refuse = r; [ran removeAllObjects]; key([NSString stringWithFormat:@"%C", (unichar)NSLeftArrowFunctionKey],123,NSEventModifierFlagCommand|NSEventModifierFlagFunction|NSEventModifierFlagNumericPad); printf("KEYS save refuse=%d cmd-left: menu ran [%s]\n", r, [ran componentsJoinedByString:@","].UTF8String); } } [w endSheet:sp]; spin(1);
  NSPrintOperation *op = [NSPrintOperation printOperationWithView:page]; op.showsPrintPanel = YES; dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 6 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ NSWindow *k = NSApp.keyWindow; NSTextField *f = field(k.contentView); printf("KEYS print key=%s sheet=%d modal=%s field=%s\n", k.className.UTF8String, k.sheetParent != nil, NSApp.modalWindow.className.UTF8String, f.className.UTF8String); if (f) { [k makeFirstResponder:f]; f.currentEditor.string = @"12"; probe("print", f); } fflush(stdout); _exit(0); });
  [op runOperationModalForWindow:w delegate:nil didRunSelector:nil contextInfo:nil]; spin(12); printf("KEYS print never came\n"); return 0; } }
