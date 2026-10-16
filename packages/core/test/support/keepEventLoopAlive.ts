import { after } from 'node:test';

/**
 * Production transports deliberately `unref` their request, kill-grace and exit timers so a
 * pending timer never holds a real process open. A test that waits on such a timer through a
 * fake child or channel therefore has no ref'd handle of its own. On Node 22 the test runner
 * then sees an empty event loop and cancels the file before the timer fires. Importing this
 * module holds the loop open with one ref'd interval and releases it when the file's tests end.
 */
const keepAlive = setInterval(() => {}, 1_000);
after(() => clearInterval(keepAlive));
