#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <WebKit/WebKit.h>
#import <math.h>
#import <stdio.h>
#import <unistd.h>
#import <objc/runtime.h>

static void qa_no_legacy_activation(id app, SEL selector, BOOL ignore) {
  (void)app; (void)selector; (void)ignore;
}
static void qa_no_activation(id app, SEL selector) {
  (void)app; (void)selector;
}

// Installed only by opted-in QA, before Tauri constructs its event loop.
// Tao requests activation at launch even when every window is hidden. Block
// those public application requests within this process, preserving the
// foreground application rather than activating and restoring it afterward.
int qa_native_disable_activation(void) {
  if (!NSThread.isMainThread) return -1;
  Method legacy = class_getInstanceMethod(NSApplication.class, @selector(activateIgnoringOtherApps:));
  Method modern = class_getInstanceMethod(NSApplication.class, @selector(activate));
  if (!legacy) return -1;
  method_setImplementation(legacy, (IMP)qa_no_legacy_activation);
  // activate was added in macOS 14; older systems have only the legacy method.
  if (modern) method_setImplementation(modern, (IMP)qa_no_activation);
  return 0;
}

typedef struct {
  long long window_number;
  unsigned int display_id;
  double view_width;
  double view_height;
  double view_x;
  double view_y;
  double screen_width;
  double screen_height;
  int visible;
  int contained;
} QaNativeInfo;

static CGPoint pointer_location(void);

static void send_click(WKWebView *view, NSWindow *window, NSPoint point,
                       NSTimeInterval now) {
  NSInteger number = window.windowNumber;
  NSEvent *down = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown
    location:point modifierFlags:0 timestamp:now + 0.01 windowNumber:number
    context:nil eventNumber:1 clickCount:1 pressure:1];
  NSEvent *up = [NSEvent mouseEventWithType:NSEventTypeLeftMouseUp
    location:point modifierFlags:0 timestamp:now + 0.08 windowNumber:number
    context:nil eventNumber:2 clickCount:1 pressure:0];
  [view mouseDown:down];
  [view mouseUp:up];
}

#define QA_DRAG_STEPS 16

static void send_drag(WKWebView *view, NSWindow *window, NSPoint from, NSPoint to,
                      NSTimeInterval now) {
  NSInteger number = window.windowNumber;
  NSTimeInterval t = now + 0.01;
  [view mouseDown:[NSEvent mouseEventWithType:NSEventTypeLeftMouseDown
    location:from modifierFlags:0 timestamp:t windowNumber:number
    context:nil eventNumber:1 clickCount:1 pressure:1]];
  for (int i = 1; i <= QA_DRAG_STEPS; i++) {
    double f = (double)i / QA_DRAG_STEPS;
    NSPoint p = NSMakePoint(from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f);
    t += 0.016;
    [view mouseDragged:[NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged
      location:p modifierFlags:0 timestamp:t windowNumber:number
      context:nil eventNumber:1 clickCount:1 pressure:1]];
  }
  [view mouseUp:[NSEvent mouseEventWithType:NSEventTypeLeftMouseUp
    location:to modifierFlags:0 timestamp:t + 0.016 windowNumber:number
    context:nil eventNumber:2 clickCount:1 pressure:0]];
}

int qa_native_place(void *raw_window, unsigned int display_id, int show) {
  if (!raw_window) return -1;
  @try {
    NSWindow *window = (__bridge NSWindow *)raw_window;
    pid_t foreground = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    CGPoint before = pointer_location();
    NSScreen *target = nil;
    for (NSScreen *screen in NSScreen.screens) {
      NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
      if (number.unsignedIntValue == display_id) target = screen;
    }
    // CoreGraphics can return bounds before AppKit registers the new screen.
    // The startup worker retries this condition without blocking the event loop.
    if (!target) return -4;
    NSRect frame = window.frame;
    NSRect screen_frame = target.frame;
    if (frame.size.width > screen_frame.size.width - 100 ||
        frame.size.height > screen_frame.size.height - 100) return -1;
    NSPoint origin = NSMakePoint(screen_frame.origin.x + 50,
      NSMaxY(screen_frame) - frame.size.height - 50);
    window.collectionBehavior |= NSWindowCollectionBehaviorCanJoinAllSpaces;
    [window setFrameOrigin:origin];
    if (show) [window orderFrontRegardless];
    NSNumber *actual = window.screen.deviceDescription[@"NSScreenNumber"];
    CGPoint after = pointer_location();
    // Keep failures terminal, but preserve which isolation check failed.
    // A combined -2 made intermittent startup failures impossible to diagnose.
    BOOL contained = NSContainsRect(screen_frame, window.frame);
    BOOL active = NSApp.isActive;
    pid_t foreground_after = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    int code = 0;
    if (actual.unsignedIntValue != display_id) code = -5;
    else if (!contained) code = -6;
    else if (active) code = -7;
    else if (foreground != foreground_after) code = -8;
    else if (!isfinite(before.x) || !isfinite(before.y) ||
             !isfinite(after.x) || !isfinite(after.y)) code = -10;
    else if (!CGPointEqualToPoint(before, after)) code = -9;
    if (code) {
      fprintf(stderr, "[qa] placement code=%d show=%d display=%u actual=%u "
        "frame=%s target=%s contained=%d active=%d foreground=%d/%d "
        "pointer=(%.3f,%.3f)/(%.3f,%.3f)\n", code, show, display_id,
        actual.unsignedIntValue, NSStringFromRect(window.frame).UTF8String,
        NSStringFromRect(screen_frame).UTF8String, contained, active,
        foreground, foreground_after, before.x, before.y, after.x, after.y);
    }
    return code;
  } @catch (NSException *exception) {
    return -3;
  }
}

static CGPoint pointer_location(void) {
  CGEventRef event = CGEventCreate(NULL);
  if (!event) return CGPointMake(NAN, NAN);
  CGPoint point = CGEventGetLocation(event);
  CFRelease(event);
  return point;
}

int qa_native_info(void *raw_view, void *raw_window, QaNativeInfo *out) {
  if (!raw_view || !raw_window || !out) return -1;
  @try {
    WKWebView *view = (__bridge WKWebView *)raw_view;
    NSWindow *window = (__bridge NSWindow *)raw_window;
    NSScreen *screen = window.screen;
    NSNumber *screen_id = screen.deviceDescription[@"NSScreenNumber"];
    NSRect frame = window.frame;
    NSRect screen_frame = screen.frame;
    out->window_number = window.windowNumber;
    out->display_id = screen_id.unsignedIntValue;
    out->view_width = view.bounds.size.width;
    out->view_height = view.bounds.size.height;
    NSRect view_on_screen = [window convertRectToScreen:[view convertRect:view.bounds toView:nil]];
    out->view_x = NSMinX(view_on_screen) - NSMinX(screen_frame);
    out->view_y = NSMaxY(screen_frame) - NSMaxY(view_on_screen);
    out->screen_width = screen_frame.size.width;
    out->screen_height = screen_frame.size.height;
    out->visible = window.isVisible && window.isOnActiveSpace;
    out->contained = NSContainsRect(screen_frame, frame);
    return 0;
  } @catch (NSException *exception) {
    return -3;
  }
}

// kind: 1=click, 2=type, 3=scroll, 4=drag. Coordinates are view-local from top left.
// A drag presses at (x, y), moves in equal steps and releases at (x2, y2).
int qa_native_action(void *raw_view, void *raw_window, int kind,
                     double x, double y, const char *utf8, double delta,
                     double x2, double y2,
                     long long expected_window_number, unsigned int expected_display_id) {
  if (!raw_view || !raw_window) return -1;
  @try {
    WKWebView *view = (__bridge WKWebView *)raw_view;
    NSWindow *window = (__bridge NSWindow *)raw_window;
    NSNumber *screen_id = window.screen.deviceDescription[@"NSScreenNumber"];
    if (!window.isVisible || window.windowNumber != expected_window_number ||
        screen_id.unsignedIntValue != expected_display_id ||
        !NSContainsRect(window.screen.frame, window.frame)) return -1;
    NSRect bounds = view.bounds;
    if (x < 0 || y < 0 || x >= bounds.size.width || y >= bounds.size.height) return -1;
    pid_t foreground = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    CGPoint before = pointer_location();
    if (NSApp.isActive) return -21;
    if (foreground == getpid()) return -22;
    if (!isfinite(before.x)) return -23;

    NSPoint local_point = NSMakePoint(x, view.isFlipped ? y : bounds.size.height - y);
    NSPoint point = [view convertPoint:local_point toView:nil];
    NSTimeInterval now = NSDate.timeIntervalSinceReferenceDate;
    NSInteger number = window.windowNumber;
    if (kind == 1) {
      [window makeFirstResponder:view];
      send_click(view, window, point, now);
    } else if (kind == 2) {
      if (!utf8) return -1;
      NSString *text = [NSString stringWithUTF8String:utf8];
      if (!text) return -1;
      [window makeFirstResponder:view];
      send_click(view, window, point, now);
      for (NSUInteger i = 0; i < text.length;) {
        NSRange range = [text rangeOfComposedCharacterSequenceAtIndex:i];
        NSString *character = [text substringWithRange:range];
        NSEvent *down = [NSEvent keyEventWithType:NSEventTypeKeyDown
          location:point modifierFlags:0 timestamp:now windowNumber:number
          context:nil characters:character charactersIgnoringModifiers:character
          isARepeat:NO keyCode:0];
        NSEvent *up = [NSEvent keyEventWithType:NSEventTypeKeyUp
          location:point modifierFlags:0 timestamp:now windowNumber:number
          context:nil characters:character charactersIgnoringModifiers:character
          isARepeat:NO keyCode:0];
        [view keyDown:down];
        [view keyUp:up];
        i = NSMaxRange(range);
      }
    } else if (kind == 3) {
      if (!isfinite(delta) || delta == 0 || fabs(delta) > 1000) return -1;
      CGEventRef raw = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, (int32_t)delta);
      if (!raw) return -1;
      // With _window attached, AppKit interprets this event location in the
      // target window's coordinates, not the virtual display's global space.
      CGEventSetLocation(raw, CGPointMake(point.x,
        NSScreen.screens[0].frame.size.height - point.y));
      CGEventSetIntegerValueField(raw, kCGMouseEventWindowUnderMousePointer, number);
      CGEventSetIntegerValueField(raw, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, number);
      CGEventSetIntegerValueField(raw, kCGScrollWheelEventIsContinuous, 1);
      CGEventSetIntegerValueField(raw, kCGScrollWheelEventScrollPhase, kCGScrollPhaseChanged);
      NSEvent *wheel = [NSEvent eventWithCGEvent:raw];
      [wheel setValue:window forKey:@"_window"];
      if (fabs(wheel.locationInWindow.x - point.x) > 5) { CFRelease(raw); return -31; }
      if (fabs(wheel.locationInWindow.y - point.y) > 5) { CFRelease(raw); return -32; }
      [view scrollWheel:wheel];
      CFRelease(raw);
    } else if (kind == 4) {
      if (!isfinite(x2) || !isfinite(y2) || x2 < 0 || y2 < 0 ||
          x2 >= bounds.size.width || y2 >= bounds.size.height) return -1;
      NSPoint end_local = NSMakePoint(x2, view.isFlipped ? y2 : bounds.size.height - y2);
      NSPoint end = [view convertPoint:end_local toView:nil];
      [window makeFirstResponder:view];
      send_drag(view, window, point, end, now);
    } else {
      return -1;
    }

    CGPoint after = pointer_location();
    if (NSApp.isActive) return -24;
    if (NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != foreground) return -25;
    if (!CGPointEqualToPoint(before, after)) return -26;
    return 0;
  } @catch (NSException *exception) {
    return -3;
  }
}
