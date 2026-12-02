import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeStaffErrorEvent } from '../src/admin-sentry.js';

const origin = 'https://nssmartfixsolution.com';

test('staff error tracking sends only a fixed message and sanitized application frames', () => {
  const sensitive = 'fixture-customer@example.invalid';
  const exception = {
    type: 'TypeError',
    value: sensitive,
    stacktrace: {
      frames: [
        { filename: 'https://example.invalid/src/admin.js', vars: { sensitive } },
        { filename: `${origin}/admin/invoice/${sensitive}` },
        { filename: `${origin}/static/admin-example.js?user=${sensitive}#token`, lineno: 15, colno: 42, vars: { sensitive } }
      ]
    }
  };
  const event = sanitizeStaffErrorEvent({
    event_id: 'a'.repeat(32),
    timestamp: 0,
    environment: 'preview',
    release: 'build-123',
    exception: { values: [exception] },
    request: { headers: { Cookie: sensitive }, data: { otp: sensitive } },
    user: { email: sensitive },
    breadcrumbs: [{ message: sensitive }]
  }, origin);
  const filename = `${origin}/static/admin-example.js`;
  assert.deepEqual(event, {
    event_id: 'a'.repeat(32),
    timestamp: 0,
    platform: 'javascript',
    level: 'error',
    environment: 'preview',
    release: 'build-123',
    exception: {
      values: [{
        type: 'TypeError',
        value: 'Unexpected staff portal error',
        stacktrace: { frames: [{ filename, abs_path: filename, in_app: true, lineno: 15, colno: 42 }] }
      }]
    }
  });
});

test('staff error tracking drops events with no portal JavaScript frame', () => {
  assert.equal(sanitizeStaffErrorEvent({
    exception: { values: [{ stacktrace: { frames: [{ filename: 'https://example.invalid/widget.js' }] } }] }
  }, origin), null);
  assert.equal(sanitizeStaffErrorEvent({ message: 'A standalone log message' }, origin), null);
});
