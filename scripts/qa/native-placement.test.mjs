import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { test } from 'node:test';

test('placement distinguishes pending AppKit registration from a terminal error',
  { skip: process.platform !== 'darwin' }, () => {
    const root = mkdtempSync(join(tmpdir(), 'exec-qa-placement-'));
    try {
      const harness = join(root, 'placement.m');
      const binary = join(root, 'placement');
      writeFileSync(harness, `
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
extern int qa_native_place(void *, unsigned int, int);
// Pending-screen classification does not need a real foreground app or pointer.
CGEventRef CGEventCreate(CGEventSourceRef source) { return NULL; }
@interface QaScreens : NSObject
+ (NSArray *)screens;
+ (NSWorkspace *)sharedWorkspace;
@end
@implementation QaScreens
+ (NSArray *)screens { return @[]; }
+ (NSWorkspace *)sharedWorkspace { return nil; }
@end
int main(void) {
  @autoreleasepool {
    method_exchangeImplementations(class_getClassMethod(NSScreen.class, @selector(screens)),
      class_getClassMethod(QaScreens.class, @selector(screens)));
    method_exchangeImplementations(class_getClassMethod(NSWorkspace.class, @selector(sharedWorkspace)),
      class_getClassMethod(QaScreens.class, @selector(sharedWorkspace)));
    NSObject *window = [NSObject new];
    int code = qa_native_place(window, 123, 0);
    [window release];
    printf("%d\\n", code);
    return 0;
  }
}
`);
      execFileSync('/usr/bin/clang', ['-fno-objc-arc', harness,
        resolve('apps/desktop/src-tauri/src/qa/native_input.m'),
        '-framework', 'AppKit', '-framework', 'ApplicationServices',
        '-o', binary], { timeout: 30_000 });
      // A fresh unsigned AppKit binary can stall for seconds on first launch while the machine is busy
      // with the parallel gates. It exits at once when healthy, so the deadline only bounds a true hang.
      assert.equal(execFileSync(binary, { encoding: 'utf8', timeout: 30_000 }).trim(), '-4',
        'A not-yet-registered screen must be retryable, without touching a window');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

test('placement identifies each failed isolation invariant without accepting it',
  { skip: process.platform !== 'darwin' }, () => {
    const root = mkdtempSync(join(tmpdir(), 'exec-qa-placement-reasons-'));
    try {
      const binary = join(root, 'placement');
      execFileSync('/usr/bin/clang', ['-fno-objc-arc',
        resolve('scripts/qa/fixtures/placement.m'),
        '-framework', 'AppKit', '-framework', 'ApplicationServices',
        '-o', binary], { timeout: 30_000 });
      assert.deepEqual(execFileSync(binary, { encoding: 'utf8', timeout: 30_000 })
        .trim().split(/\s+/).map(Number), [0, -4, -5, -6, -7, -8, -9, -10].flatMap((code) => [code, code]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
