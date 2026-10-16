/*
 * Exec artifact page diagnostics. Runs at document start in every artifact page, before any
 * artifact script, and records what went wrong so `artifact_inspect` can report it to the agent.
 *
 * Bounded: at most MAX entries of at most MAX_TEXT characters; the oldest are dropped first.
 * It changes nothing the page does: console.error still logs, and errors still propagate.
 */
(function () {
  'use strict';
  var MAX = 50;
  var MAX_TEXT = 500;
  var entries = [];

  function record(kind, message) {
    if (entries.length >= MAX) entries.shift();
    entries.push({ kind: kind, message: String(message).slice(0, MAX_TEXT) });
  }

  function describe(value) {
    if (value && typeof value === 'object' && 'message' in value) return value.message;
    try {
      return typeof value === 'string' ? value : JSON.stringify(value);
    } catch (_error) {
      return String(value);
    }
  }

  window.addEventListener('error', function (event) {
    var target = event.target;
    if (target && target !== window && (target.src || target.href)) {
      record('resource', 'Could not load ' + (target.src || target.href));
      return;
    }
    var where = event.filename ? ' (' + event.filename.split('/').pop() + ':' + event.lineno + ')' : '';
    record('error', (event.message || 'Script error') + where);
  }, true);

  window.addEventListener('unhandledrejection', function (event) {
    record('rejection', describe(event.reason));
  });

  document.addEventListener('securitypolicyviolation', function (event) {
    record('blocked', 'Blocked by the artifact sandbox (' + event.violatedDirective + '): ' + (event.blockedURI || 'inline'));
  });

  var consoleError = console.error;
  console.error = function () {
    record('console', Array.prototype.map.call(arguments, describe).join(' '));
    return consoleError.apply(console, arguments);
  };

  Object.defineProperty(window, '__execArtifactErrors', {
    value: function () { return entries.slice(); },
  });
})();
