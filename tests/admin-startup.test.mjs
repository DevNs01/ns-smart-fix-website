import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/admin-startup.js', import.meta.url), 'utf8');
const markup = readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

function openPortal(href) {
  const head = {};
  const message = { textContent: 'Checking secure session…' };
  const link = { hidden: true };
  const navigations = [];
  const historyChanges = [];
  const listeners = [];
  const document = {
    head,
    readyState: 'loading',
    addEventListener: (type, listener) => listeners.push({ type, listener }),
    getElementById: id => ({ 'admin-startup-message': message, 'admin-startup-retry': link })[id]
  };
  let onError;
  const window = {
    location: { href, replace: next => navigations.push(new URL(next)) },
    history: { replaceState: (_state, _title, next) => historyChanges.push(new URL(next)) },
    addEventListener(type, listener, capture) {
      assert.equal(type, 'error');
      assert.equal(capture, true);
      onError = listener;
    }
  };
  runInNewContext(source, { window, document, URL });
  return {
    fail: asset => onError({ target: { parentNode: head, ...asset } }),
    ready() {
      document.readyState = 'interactive';
      for (const { listener, type } of listeners) {
        assert.equal(type, 'DOMContentLoaded');
        listener();
      }
    },
    message, link, navigations, historyChanges
  };
}

test('missing portal bundles can revalidate and recovery loads before the entry assets', () => {
  assert.match(markup, /<script src="\/admin-startup\.js"><\/script>[\s\S]*<link rel="stylesheet"/);
  assert.ok(!config.headers.some(rule => rule.source === '/assets/(.*)'));
  const bundleCache = config.headers.find(rule => rule.source === '/static/(.*)')
    .headers.find(header => header.key === 'Cache-Control').value;
  assert.equal(bundleCache, 'public, max-age=0, must-revalidate');
});

test('an entry file failure reloads once and preserves the portal URL and recovery fragment', () => {
  const url = 'https://example.invalid/admin?view=staff#type=recovery';
  const page = openPortal(url);
  page.fail({ tagName: 'SCRIPT', type: 'module' });
  page.fail({ tagName: 'LINK', rel: 'stylesheet' });
  assert.equal(page.navigations.length, 1);
  const [retry] = page.navigations;
  assert.ok(retry.searchParams.has('_portal_retry'));
  retry.searchParams.delete('_portal_retry');
  assert.equal(retry.href, url);
});

test('a second failure shows a retry link without another automatic reload', () => {
  const page = openPortal('https://example.invalid/admin?_portal_retry=1#type=recovery');
  page.fail({ tagName: 'LINK', rel: 'stylesheet' });
  page.ready();
  assert.equal(page.navigations.length, 0);
  assert.equal(page.historyChanges.length, 0);
  assert.equal(page.message.textContent, 'The staff portal could not load.');
  assert.equal(page.link.hidden, false);
  assert.equal(page.link.href, 'https://example.invalid/admin#type=recovery');
});

test('a successful retry clears the marker and ignores unrelated script failures', () => {
  const page = openPortal('https://example.invalid/admin?_portal_retry=1&view=staff');
  page.fail({ tagName: 'SCRIPT', type: 'text/javascript' });
  page.ready();
  assert.equal(page.navigations.length, 0);
  assert.equal(page.link.hidden, true);
  assert.equal(page.historyChanges[0].href, 'https://example.invalid/admin?view=staff');
});
