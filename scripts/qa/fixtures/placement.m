// Execute the production placement function with controlled native observations.
// No real windows, activation, pointer movement or display changes occur here.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <objc/runtime.h>
static int sample;
static int scenario;
static CGPoint points[2];
static CGEventRef fixture_event(CGEventSourceRef source) {
  (void)source;
  return (CGEventRef)CFNumberCreate(NULL, kCFNumberIntType, &sample);
}
static CGPoint fixture_location(CGEventRef event) {
  (void)event;
  return points[sample++ % 2];
}
#define CGEventCreate fixture_event
#define CGEventGetLocation fixture_location
#include "../../../apps/desktop/src-tauri/src/qa/native_input.m"
#undef CGEventCreate
#undef CGEventGetLocation

@interface PlacementFixture : NSObject
@property NSRect frame;
@property NSUInteger collectionBehavior;
@property int pidReads;
+ (NSArray *)screens;
+ (id)sharedWorkspace;
- (NSDictionary *)deviceDescription;
- (id)screen;
- (id)frontmostApplication;
- (pid_t)processIdentifier;
- (BOOL)isActive;
- (void)setFrameOrigin:(NSPoint)origin;
- (void)orderFrontRegardless;
@end
static PlacementFixture *target;
static PlacementFixture *workspace;
@implementation PlacementFixture
+ (NSArray *)screens { return scenario == 1 ? @[] : @[target]; }
+ (id)sharedWorkspace { return workspace; }
- (NSDictionary *)deviceDescription { return @{@"NSScreenNumber": @123}; }
- (id)screen { return scenario == 2 ? nil : target; }
- (id)frontmostApplication { return self; }
- (pid_t)processIdentifier {
  self.pidReads++;
  return scenario == 5 && self.pidReads > 1 ? 101 : 100;
}
- (BOOL)isActive { return scenario == 4; }
- (void)setFrameOrigin:(NSPoint)origin {
  NSRect rect = self.frame;
  rect.origin = scenario == 3 ? NSMakePoint(0, 0) : origin;
  self.frame = rect;
}
- (void)orderFrontRegardless {}
@end
int main(void) {
  @autoreleasepool {
    method_exchangeImplementations(class_getClassMethod(NSScreen.class, @selector(screens)),
      class_getClassMethod(PlacementFixture.class, @selector(screens)));
    method_exchangeImplementations(class_getClassMethod(NSWorkspace.class, @selector(sharedWorkspace)),
      class_getClassMethod(PlacementFixture.class, @selector(sharedWorkspace)));
    target = [PlacementFixture new];
    target.frame = NSMakeRect(1512, -98, 1920, 1080);
    workspace = [PlacementFixture new];
    NSApp = (NSApplication *)workspace;
    PlacementFixture *window = [PlacementFixture new];
    for (scenario = 0; scenario <= 7; scenario++) {
      for (int show = 0; show <= 1; show++) {
        sample = 0; workspace.pidReads = 0;
        points[0] = CGPointMake(100, 200);
        points[1] = scenario == 6 ? CGPointMake(101, 200) : points[0];
        if (scenario == 7) points[0] = CGPointMake(NAN, NAN);
        window.frame = NSMakeRect(0, 0, 1320, 860);
        printf("%d ", qa_native_place(window, 123, show));
        // Detect any production refactor that bypasses the controlled sampler.
        if (sample != (scenario == 1 ? 1 : 2)) return 1;
      }
    }
    printf("\n");
    NSApp = nil;
    [window release]; [workspace release]; [target release];
  }
}
