#import <AppKit/AppKit.h>

@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned)width height:(unsigned)height refreshRate:(double)rate;
@end

@interface CGVirtualDisplaySettings : NSObject
@property(nonatomic) unsigned hiDPI;
@property(nonatomic, retain) NSArray *modes;
@end

@interface CGVirtualDisplayDescriptor : NSObject
@property(nonatomic, retain) dispatch_queue_t queue;
@property(nonatomic, copy) NSString *name;
@property(nonatomic) unsigned maxPixelsWide, maxPixelsHigh, productID, vendorID, serialNum;
@property(nonatomic) CGSize sizeInMillimeters;
@end

@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@property(nonatomic, readonly) unsigned displayID;
@end

static constexpr unsigned kWidth = 1496, kHeight = 967;

static bool TurnsUntil(bool (^done)(void)) {
  NSDate *end = [NSDate dateWithTimeIntervalSinceNow:15];
  while (!done() && end.timeIntervalSinceNow > 0) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
  return done();
}

static int Fail(const char *why) {
  printf("%s\n", why);
  return 1;
}

int main() {
  @autoreleasepool {
    [NSApplication sharedApplication].activationPolicy = NSApplicationActivationPolicyProhibited;
    if (!NSClassFromString(@"CGVirtualDisplay")) return Fail("this macOS has no CGVirtualDisplay");
    CGVirtualDisplayDescriptor *descriptor = [CGVirtualDisplayDescriptor new];
    descriptor.queue = dispatch_get_main_queue();
    descriptor.name = @"Ardia film";
    descriptor.maxPixelsWide = kWidth * 2;
    descriptor.maxPixelsHigh = kHeight * 2;
    descriptor.sizeInMillimeters = CGSizeMake(345, 223);
    descriptor.vendorID = 0xA4D1;
    descriptor.productID = 2;
    descriptor.serialNum = 1;
    CGVirtualDisplay *display = [[CGVirtualDisplay alloc] initWithDescriptor:descriptor];
    CGVirtualDisplaySettings *settings = [CGVirtualDisplaySettings new];
    settings.hiDPI = 1;
    settings.modes = @[ [[CGVirtualDisplayMode alloc] initWithWidth:kWidth height:kHeight refreshRate:60] ];
    if (!display || ![display applySettings:settings]) return Fail("macOS refused the virtual screen");
    const CGDirectDisplayID ours = display.displayID, before = CGMainDisplayID();
    if (!TurnsUntil(^{ return (bool)CGDisplayIsOnline(ours); })) return Fail("the virtual screen never came online");
    CGDisplayConfigRef change;
    CGBeginDisplayConfiguration(&change);
    CGConfigureDisplayOrigin(change, ours, 0, 0);
    if (before != ours) CGConfigureDisplayOrigin(change, before, kWidth, 0);
    if (CGCompleteDisplayConfiguration(change, kCGConfigureForAppOnly) != kCGErrorSuccess) return Fail("macOS didn't make the virtual screen the main one");
    const bool ready = TurnsUntil(^{
      NSScreen *main = NSScreen.screens.firstObject;
      return CGMainDisplayID() == ours && NSWidth(main.frame) == kWidth && NSHeight(main.frame) == kHeight && main.backingScaleFactor == 2;
    });
    if (!ready) return Fail("the main screen didn't become a 2x screen");
    printf("retina %ux%u\n", kWidth, kHeight);
    fflush(stdout);
    [NSThread detachNewThreadWithBlock:^{
      char byte;
      while (read(STDIN_FILENO, &byte, 1) > 0) {}
      exit(0);
    }];
    [NSRunLoop.currentRunLoop addPort:[NSPort port] forMode:NSDefaultRunLoopMode];
    while (display) [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:NSDate.distantFuture];
  }
  return 0;
}
