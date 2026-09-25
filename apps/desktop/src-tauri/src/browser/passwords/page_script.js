// Exec saved-password helper. Runs in an isolated WebKit script world on the
// main frame of every built-in browser page: it shares the DOM with the page
// but not its JavaScript, so page code cannot see, call, or fake it. It only
// reports submitted sign-ins to Exec and fills a sign-in when Exec asks.
(() => {
  'use strict';
  if (window.__execPasswords) return;
  window.__execPasswords = true;

  const MAX_FIELD = 1024;
  const post = (message) => {
    try {
      window.webkit.messageHandlers.execPasswords.postMessage(JSON.stringify(message));
    } catch (_) {
      // Exec is not listening (the page is closing). Nothing to do.
    }
  };

  const visible = (el) => el.isConnected && !el.disabled && el.getClientRects().length > 0;
  const textLike = (el) => ['text', 'email', 'tel', ''].includes((el.getAttribute('type') || '').toLowerCase());
  const inputsIn = (scope) => Array.from(scope.querySelectorAll('input')).filter(visible);

  const passwordField = (filled) => Array.from(document.querySelectorAll('input[type="password"]'))
    .find((el) => visible(el) && (!filled || el.value));

  // The username is the nearest text-like field before the password.
  const usernameField = (password) => {
    const inputs = inputsIn(password.form || document);
    for (let i = inputs.indexOf(password) - 1; i >= 0; i -= 1) {
      if (textLike(inputs[i])) return inputs[i];
    }
    return null;
  };

  const identifierField = () => inputsIn(document).find((el) => el.value && textLike(el) && (
    el.type === 'email'
    || /username|email/i.test(el.getAttribute('autocomplete') || '')
    || /user|email|login/i.test(`${el.name} ${el.id}`)
  ));

  let lastSent = '';
  let settleTimers = [];

  // After a sign-in is sent, a page that stays put (single-page apps) tells
  // Exec the form went away, which is when "Save password?" may appear.
  const watchSettle = (field) => {
    settleTimers.forEach(clearTimeout);
    settleTimers = [1500, 4000].map((delay) => setTimeout(() => {
      if (!visible(field)) {
        settleTimers.forEach(clearTimeout);
        post({ kind: 'settled' });
      }
    }, delay));
  };

  const capture = () => {
    const password = passwordField(true);
    if (password) {
      const username = (usernameField(password)?.value || '').slice(0, MAX_FIELD);
      const value = password.value.slice(0, MAX_FIELD);
      const key = `${username}\n${value}`;
      if (key === lastSent) return;
      lastSent = key;
      post({ kind: 'credential', username, password: value });
      watchSettle(password);
      return;
    }
    const identifier = identifierField();
    if (identifier) post({ kind: 'identifier', username: identifier.value.slice(0, MAX_FIELD) });
  };

  document.addEventListener('submit', capture, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) capture();
  }, true);
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('button, input[type="submit"], [role="button"]')) capture();
  }, true);

  // Set a value the way typing does, so page frameworks see the change.
  const setValue = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  window.__execFill = (login) => {
    if (location.origin !== login.origin) return false;
    const password = passwordField(false);
    const username = password ? usernameField(password) : identifierField() || inputsIn(document).find(textLike);
    if (username && login.username) setValue(username, login.username);
    if (password) setValue(password, login.password);
    lastSent = `${login.username}\n${login.password}`;
    return Boolean(password || username);
  };
})();
