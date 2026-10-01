#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>

// Feasibility probe only. The product bridge must use a debug-only WebKit
// event path and validate every action against its own QA window.
static id virtualDisplay;
static NSWindow *probeWindow;
static WKWebView *probeWebView;
static CGDirectDisplayID displayID;
static BOOL primaryStayedUntouched;

static void fail(NSString *reason) {
  fprintf(stderr, "FAIL: %s\n", reason.UTF8String);
  exit(1);
}

static CGPoint pointerLocation(void) {
  CGEventRef event = CGEventCreate(NULL);
  if (!event) fail(@"cannot read pointer location");
  CGPoint location = CGEventGetLocation(event);
  CFRelease(event);
  return location;
}

static id makeVirtualDisplay(void) {
  Class descriptorClass = NSClassFromString(@"CGVirtualDisplayDescriptor");
  Class displayClass = NSClassFromString(@"CGVirtualDisplay");
  Class modeClass = NSClassFromString(@"CGVirtualDisplayMode");
  Class settingsClass = NSClassFromString(@"CGVirtualDisplaySettings");
  if (!descriptorClass || !displayClass || !modeClass || !settingsClass) fail(@"virtual display API unavailable");
  id descriptor = [[descriptorClass alloc] init];
  ((void (*)(id, SEL, id))objc_msgSend)(descriptor, @selector(setDispatchQueue:), dispatch_get_main_queue());
  ((void (*)(id, SEL, id))objc_msgSend)(descriptor, @selector(setName:), @"QA Local Input Probe");
  ((void (*)(id, SEL, unsigned int))objc_msgSend)(descriptor, @selector(setMaxPixelsWide:), 800);
  ((void (*)(id, SEL, unsigned int))objc_msgSend)(descriptor, @selector(setMaxPixelsHigh:), 600);
  ((void (*)(id, SEL, CGSize))objc_msgSend)(descriptor, @selector(setSizeInMillimeters:), CGSizeMake(200, 150));
  ((void (*)(id, SEL, unsigned int))objc_msgSend)(descriptor, @selector(setProductID:), 0x2222);
  ((void (*)(id, SEL, unsigned int))objc_msgSend)(descriptor, @selector(setVendorID:), 0x3333);
  ((void (*)(id, SEL, unsigned int))objc_msgSend)(descriptor, @selector(setSerialNum:), 0x4444);
  ((void (*)(id, SEL, CGPoint))objc_msgSend)(descriptor, @selector(setWhitePoint:), CGPointMake(0.3125, 0.3291));
  ((void (*)(id, SEL, CGPoint))objc_msgSend)(descriptor, @selector(setBluePrimary:), CGPointMake(0.1494, 0.0557));
  ((void (*)(id, SEL, CGPoint))objc_msgSend)(descriptor, @selector(setGreenPrimary:), CGPointMake(0.2559, 0.6983));
  ((void (*)(id, SEL, CGPoint))objc_msgSend)(descriptor, @selector(setRedPrimary:), CGPointMake(0.6797, 0.3203));
  ((void (*)(id, SEL, unsigned int))objc_msgSend)(descriptor, @selector(setSerialNumber:), 0x4444);
  id display = ((id (*)(id, SEL, id))objc_msgSend)([displayClass alloc], @selector(initWithDescriptor:), descriptor);
  if (!display) fail(@"virtual display creation failed");
  displayID = ((unsigned int (*)(id, SEL))objc_msgSend)(display, @selector(displayID));
  id mode = ((id (*)(id, SEL, NSUInteger, NSUInteger, double))objc_msgSend)([modeClass alloc], @selector(initWithWidth:height:refreshRate:), 800, 600, 60.0);
  id settings = [[settingsClass alloc] init];
  ((void (*)(id, SEL, id))objc_msgSend)(settings, @selector(setModes:), @[mode]);
  if (!((BOOL (*)(id, SEL, id))objc_msgSend)(display, @selector(applySettings:), settings)) fail(@"virtual display settings failed");
  return display;
}

static void report(void) {
  NSString *script = @"JSON.stringify({clicks:window.clicks,text:document.querySelector('input').value,scroll:document.querySelector('#scroller').scrollTop})";
  [probeWebView evaluateJavaScript:script completionHandler:^(id value, NSError *error) {
    if (error || ![value isKindOfClass:NSString.class]) fail(@"WebKit result unavailable");
    NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
    NSDictionary *result = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    BOOL receivedInput = [result[@"clicks"] integerValue] == 1
      && [result[@"text"] isEqualToString:@"qa-test"]
      && [result[@"scroll"] integerValue] >= 100;
    if (!receivedInput || !primaryStayedUntouched) {
      fail([NSString stringWithFormat:@"input=%@ primaryUntouched=%d", result, primaryStayedUntouched]);
    }
    printf("PASS: virtualDisplay=%u click=1 text=qa-test scroll=%ld primaryFocusAndPointerUnchanged=yes\n",
           displayID, (long)[result[@"scroll"] integerValue]);
    exit(0);
  }];
}

static void runProbe(void) {
  CGRect bounds = CGDisplayBounds(displayID);
  if (displayID == CGMainDisplayID() || bounds.size.width < 400 || bounds.size.height < 300) fail(@"QA display not ready");
  NSScreen *screen = nil;
  for (NSScreen *candidate in NSScreen.screens) {
    NSNumber *number = candidate.deviceDescription[@"NSScreenNumber"];
    if (number.unsignedIntValue == displayID) screen = candidate;
  }
  if (!screen) fail(@"virtual screen absent from AppKit");
  probeWindow = [[NSWindow alloc] initWithContentRect:NSMakeRect(screen.frame.origin.x + 100, screen.frame.origin.y + 100, 400, 300)
                                          styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO screen:screen];
  probeWebView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 400, 300)];
  probeWindow.contentView = probeWebView;
  [probeWebView loadHTMLString:@"<button onclick='window.clicks++' style='position:absolute;left:20px;top:20px;width:80px;height:35px'>Click</button><input style='position:absolute;left:20px;top:75px;width:120px;height:30px'><div id='scroller' style='position:absolute;left:20px;top:130px;width:150px;height:100px;overflow:auto'><div style='height:500px'>scroll</div></div><script>window.clicks=0</script>" baseURL:nil];
  [probeWindow orderFrontRegardless];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    pid_t frontmost = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    CGPoint pointer = pointerLocation();
    NSInteger windowNumber = probeWindow.windowNumber;
    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    NSPoint fieldPoint = NSMakePoint(60, 210);
    [probeWindow makeFirstResponder:probeWebView];
    NSPoint targets[] = { NSMakePoint(60, 260), fieldPoint };
    for (int i = 0; i < 2; i++) {
      NSEvent *down = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:targets[i] modifierFlags:0 timestamp:now windowNumber:windowNumber context:nil eventNumber:1 clickCount:1 pressure:1];
      NSEvent *up = [NSEvent mouseEventWithType:NSEventTypeLeftMouseUp location:targets[i] modifierFlags:0 timestamp:now + 0.08 windowNumber:windowNumber context:nil eventNumber:2 clickCount:1 pressure:0];
      [probeWebView mouseDown:down];
      [probeWebView mouseUp:up];
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      NSString *letters = @"qa-test";
      for (NSUInteger i = 0; i < letters.length; i++) {
        NSString *character = [letters substringWithRange:NSMakeRange(i, 1)];
        NSEvent *down = [NSEvent keyEventWithType:NSEventTypeKeyDown location:fieldPoint modifierFlags:0 timestamp:now windowNumber:windowNumber context:nil characters:character charactersIgnoringModifiers:character isARepeat:NO keyCode:0];
        NSEvent *up = [NSEvent keyEventWithType:NSEventTypeKeyUp location:fieldPoint modifierFlags:0 timestamp:now windowNumber:windowNumber context:nil characters:character charactersIgnoringModifiers:character isARepeat:NO keyCode:0];
        [probeWebView keyDown:down];
        [probeWebView keyUp:up];
      }
      CGEventRef wheelCG = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, -100);
      if (!wheelCG) fail(@"scroll event creation failed");
      CGEventSetLocation(wheelCG, CGPointMake(60, NSScreen.screens[0].frame.size.height - 130));
      CGEventSetIntegerValueField(wheelCG, kCGMouseEventWindowUnderMousePointer, windowNumber);
      CGEventSetIntegerValueField(wheelCG, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, windowNumber);
      CGEventSetIntegerValueField(wheelCG, kCGScrollWheelEventIsContinuous, 1);
      CGEventSetIntegerValueField(wheelCG, kCGScrollWheelEventScrollPhase, kCGScrollPhaseChanged);
      NSEvent *wheel = [NSEvent eventWithCGEvent:wheelCG];
      [wheel setValue:probeWindow forKey:@"_window"];
      [probeWebView scrollWheel:wheel];
      CFRelease(wheelCG);
      CGPoint after = pointerLocation();
      primaryStayedUntouched = !NSApp.isActive
        && NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == frontmost
        && CGPointEqualToPoint(pointer, after);
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ report(); });
    });
  });
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSApp.activationPolicy = NSApplicationActivationPolicyAccessory;
    virtualDisplay = makeVirtualDisplay();
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ runProbe(); });
    [NSApp run];
  }
}
