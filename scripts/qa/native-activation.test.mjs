import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { test } from 'node:test';

test('QA suppresses app-requested activation without invoking the real activator',
  { skip: process.platform !== 'darwin' }, () => {
    const root = mkdtempSync(join(tmpdir(), 'exec-qa-activation-'));
    try {
      const harness = join(root, 'activation.m');
      const binary = join(root, 'activation');
      writeFileSync(harness, `
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import <dlfcn.h>
static int calls = 0;
static void record_legacy(id self, SEL cmd, BOOL ignore) { calls++; }
static void record_modern(id self, SEL cmd) { calls++; }
int main(void) {
  @autoreleasepool {
    method_setImplementation(class_getInstanceMethod(NSApplication.class,
      @selector(activateIgnoringOtherApps:)), (IMP)record_legacy);
    Method modern = class_getInstanceMethod(NSApplication.class, @selector(activate));
    if (modern) method_setImplementation(modern, (IMP)record_modern);
    // Only dispatch is under test. Do not initialize a real WindowServer client.
    NSApplication *app = class_createInstance(NSApplication.class, 0);
    [app activateIgnoringOtherApps:YES]; if (modern) [app activate];
    if (calls != (modern ? 2 : 1)) return 1; // Control reaches the recorders.
    calls = 0;
    int (*install)(void) = dlsym(RTLD_DEFAULT, "qa_native_disable_activation");
    if (install && install() != 0) return 2;
    [app activateIgnoringOtherApps:YES]; if (modern) [app activate];
    printf("%d\\n", calls);
    object_dispose(app);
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
      assert.equal(execFileSync(binary, { encoding: 'utf8', timeout: 30_000 }).trim(), '0',
        'QA launch must not call through to either application activator');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
