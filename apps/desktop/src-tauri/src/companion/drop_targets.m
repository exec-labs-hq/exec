#import <AppKit/AppKit.h>
#import <math.h>

// Keep this policy identical to Corner::nearest: screen-local coordinates start at top left.
int exec_voice_drop_target_corner(double x, double y, double width, double height) {
  return (x >= width / 2.0 ? 1 : 0) + (y >= height / 2.0 ? 2 : 0);
}

static BOOL containsCenter(NSRect screen, NSPoint center) {
  // Rust's top-left coordinates include the top edge and exclude the bottom edge.
  return center.x >= NSMinX(screen) && center.x < NSMaxX(screen) &&
    center.y > NSMinY(screen) && center.y <= NSMaxY(screen);
}

@interface ExecVoiceDropTargetView : NSView
@property(nonatomic) NSSize targetSize;
@property(nonatomic) NSInteger selectedCorner;
@end

@implementation ExecVoiceDropTargetView
- (BOOL)isFlipped { return YES; }
- (BOOL)isOpaque { return NO; }
- (void)drawRect:(NSRect)dirtyRect {
  (void)dirtyRect;
  @try {
    CGFloat width = MIN(self.targetSize.width, NSWidth(self.bounds) / 2.0);
    CGFloat height = MIN(self.targetSize.height, NSHeight(self.bounds) / 2.0);
    CGFloat radius = MIN(width, height);
    for (NSInteger corner = 0; corner < 4; corner++) {
      NSBezierPath *path = [NSBezierPath bezierPath];
      [path moveToPoint:NSZeroPoint];
      [path lineToPoint:NSMakePoint(width, 0)];
      [path lineToPoint:NSMakePoint(width, height - radius)];
      const CGFloat kappa = 0.5522847498307936;
      [path curveToPoint:NSMakePoint(width - radius, height)
          controlPoint1:NSMakePoint(width, height - radius + radius * kappa)
          controlPoint2:NSMakePoint(width - radius + radius * kappa, height)];
      [path lineToPoint:NSMakePoint(0, height)];
      [path closePath];
      NSAffineTransform *transform = [NSAffineTransform transform];
      [transform translateXBy:(corner & 1) ? NSWidth(self.bounds) : 0
                         yBy:(corner & 2) ? NSHeight(self.bounds) : 0];
      [transform scaleXBy:(corner & 1) ? -1 : 1 yBy:(corner & 2) ? -1 : 1];
      [path transformUsingAffineTransform:transform];
      BOOL selected = self.selectedCorner == corner;
      [[NSColor.secondaryLabelColor colorWithAlphaComponent:selected ? 0.24 : 0.12] setFill];
      [path fill];
      [[NSColor.labelColor colorWithAlphaComponent:selected ? 0.65 : 0.38] setStroke];
      path.lineWidth = selected ? 1.5 : 1;
      const CGFloat dashes[] = { 2.5, 2.5 };
      [path setLineDash:dashes count:2 phase:0];
      [path stroke];
    }
  } @catch (__unused NSException *exception) {
    // A drawing failure must never escape an AppKit callback.
  }
}
@end

@interface ExecVoiceDropTargetPanel : NSPanel
@end
@implementation ExecVoiceDropTargetPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
- (NSRect)constrainFrameRect:(NSRect)frame toScreen:(NSScreen *)screen {
  (void)screen;
  return frame; // Bottom targets attach to the physical edge, including behind the Dock.
}
@end

@interface ExecVoiceDropTargets : NSObject
@property(nonatomic, strong) ExecVoiceDropTargetPanel *panel;
@property(nonatomic, strong) ExecVoiceDropTargetView *view;
@property(nonatomic, weak) NSWindow *widget;
@property(nonatomic, strong) NSTimer *timer;
@property(nonatomic) NSTimeInterval startedAt;
@property(nonatomic) NSTimeInterval releasedAt;
- (BOOL)update;
- (void)hide;
@end

@implementation ExecVoiceDropTargets
- (instancetype)init {
  self = [super init];
  if (!self) return nil;
  _panel = [[ExecVoiceDropTargetPanel alloc] initWithContentRect:NSZeroRect
    styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
    backing:NSBackingStoreBuffered defer:YES];
  _panel.releasedWhenClosed = NO;
  _panel.opaque = NO;
  _panel.backgroundColor = NSColor.clearColor;
  _panel.hasShadow = NO;
  _panel.ignoresMouseEvents = YES;
  _panel.hidesOnDeactivate = NO;
  _panel.floatingPanel = YES;
  _panel.level = NSStatusWindowLevel - 1;
  _panel.excludedFromWindowsMenu = YES;
  _panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
    NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary |
    NSWindowCollectionBehaviorIgnoresCycle;
  _view = [[ExecVoiceDropTargetView alloc] initWithFrame:NSZeroRect];
  _view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  _view.selectedCorner = -1;
  _panel.contentView = _view;
  return self;
}
- (void)hide {
  [self.timer invalidate];
  self.timer = nil;
  self.widget = nil;
  [self.panel orderOut:nil];
}
- (BOOL)update {
  NSWindow *widget = self.widget;
  if (!widget || !widget.visible || widget.miniaturized) return NO;
  // Stay just below the widget without changing its level or taking focus from another app.
  NSWindowLevel level = widget.level - 1;
  if (self.panel.level != level) self.panel.level = level;
  NSPoint center = NSMakePoint(NSMidX(widget.frame), NSMidY(widget.frame));
  NSScreen *screen = nil;
  for (NSScreen *candidate in NSScreen.screens) {
    if (containsCenter(candidate.frame, center)) { screen = candidate; break; }
  }
  if (!screen) screen = widget.screen;
  if (!screen) return NO;
  NSRect full = screen.frame;
  NSRect bounds = full;
  bounds.size.height = MIN(NSMaxY(full), NSMaxY(screen.visibleFrame)) - NSMinY(full);
  if (NSWidth(bounds) <= 0 || NSHeight(bounds) <= 0) return NO;
  NSInteger corner = exec_voice_drop_target_corner(center.x - NSMinX(full),
    NSMaxY(full) - center.y, NSWidth(full), NSHeight(full));
  BOOL resized = !NSEqualRects(self.panel.frame, bounds);
  if (resized) [self.panel setFrame:bounds display:NO];
  if (resized || self.view.selectedCorner != corner) {
    self.view.selectedCorner = corner;
    self.view.needsDisplay = YES;
  }
  return YES;
}
- (void)tick:(NSTimer *)timer {
  (void)timer;
  @try {
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if ((NSEvent.pressedMouseButtons & 3) != 0) self.releasedAt = 0;
    else if (self.releasedAt == 0) self.releasedAt = now;
    if (now - self.startedAt >= 120 ||
        (self.releasedAt != 0 && now - self.releasedAt >= 0.75) || ![self update]) {
      [self hide];
    }
  } @catch (__unused NSException *exception) {
    @try { [self hide]; } @catch (__unused NSException *cleanupException) {}
  }
}
@end

static ExecVoiceDropTargets *dropTargets;

int exec_voice_drop_targets_show(void *rawWidget, double width, double height) {
  if (!NSThread.isMainThread) return -1;
  if (!rawWidget || !isfinite(width) || !isfinite(height) || width <= 0 || height <= 0)
    return -2;
  @try {
    NSWindow *widget = (__bridge NSWindow *)rawWidget;
    if (![widget isKindOfClass:NSWindow.class]) return -2;
    if (!dropTargets) dropTargets = [[ExecVoiceDropTargets alloc] init];
    [dropTargets hide];
    dropTargets.widget = widget;
    dropTargets.view.targetSize = NSMakeSize(width, height);
    dropTargets.view.needsDisplay = YES;
    dropTargets.startedAt = NSProcessInfo.processInfo.systemUptime;
    dropTargets.releasedAt = 0;
    if (![dropTargets update]) { [dropTargets hide]; return -3; }
    [dropTargets.panel orderFrontRegardless];
    dropTargets.timer = [NSTimer timerWithTimeInterval:1.0 / 60.0
      target:dropTargets selector:@selector(tick:) userInfo:nil repeats:YES];
    // Cocoa's native window dragging runs its own tracking loop.
    [NSRunLoop.mainRunLoop addTimer:dropTargets.timer forMode:NSRunLoopCommonModes];
    return 0;
  } @catch (__unused NSException *exception) {
    @try { [dropTargets hide]; } @catch (__unused NSException *cleanupException) {}
    return -4;
  }
}

int exec_voice_drop_targets_hide(void) {
  if (!NSThread.isMainThread) return -1;
  @try {
    [dropTargets hide];
    return 0;
  } @catch (__unused NSException *exception) {
    return -4;
  }
}
