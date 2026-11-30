import test from 'node:test';
import assert from 'node:assert/strict';
import healthHandler from '../api/health.js';
import monitorHandler, { isAutomatedClient } from '../api/monitor.js';
import {
  emitMonitoringEvent, resetMonitoringState, safePath, sendMonitoringAlert, sharedBudgetKey
} from '../api/monitoring.js';

function responseRecorder() {
  return {
    statusCode: 0, payload: null, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; }
  };
}

test('monitoring sanitizes routes and excludes arbitrary customer data', () => {
  const originalInfo = console.info;
  let logged = '';
  console.info = value => { logged = value; };
  try {
    const event = emitMonitoringEvent('quotation_submission_completed', 'info', {
      route: '/quotation?email=customer@example.com#private',
      status: 200,
      durationMs: 412,
      customerName: 'Private Customer',
      phone: '0123456789',
      description: 'Private quotation details'
    });
    assert.equal(event.route, '/quotation');
    assert.equal(event.status, 200);
    assert.equal(event.durationMs, 412);
    assert.doesNotMatch(logged, /customer@example|Private Customer|0123456789|Private quotation/);
    assert.equal(safePath('https://example.com/contact?email=private@example.com'), '/contact');
  } finally {
    console.info = originalInfo;
  }
});

test('email alerts contain operational metadata only', async () => {
  const originalKey = process.env.RESEND_API_KEY;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalError = console.error;
  process.env.RESEND_API_KEY = 'test-key';
  process.env.SUPABASE_URL = 'https://example-project.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-secret-key';
  console.error = () => {};
  resetMonitoringState();
  let request;
  try {
    const result = await sendMonitoringAlert({
      category: 'email_delivery_failed',
      severity: 'critical',
      details: {
        route: '/api/quotation?email=private@example.com',
        stage: 'admin_email',
        status: 503,
        customerEmail: 'private@example.com',
        message: 'Sensitive form contents'
      }
    }, async (url, options) => {
      if (String(url).includes('/consume_service_rate_limit')) {
        return { ok:true, json:async()=>[{ allowed:true, remaining:0, retry_after:0 }] };
      }
      request = JSON.parse(options.body);
      return { ok: true, status: 200 };
    });
    assert.equal(result.emailed, true);
    assert.deepEqual(request.to, ['admin@nssmartfixsolution.com']);
    assert.match(request.text, /admin_email/);
    assert.match(request.text, /operational metadata only/);
    assert.doesNotMatch(JSON.stringify(request), /private@example|Sensitive form contents/);
  } finally {
    console.error = originalError;
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceKey;
  }
});

test('monitoring keys are opaque and duplicate email claims use shared state', async () => {
  const originalResend = process.env.RESEND_API_KEY;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalError = console.error;
  process.env.RESEND_API_KEY = 'test-key';
  process.env.SUPABASE_URL = 'https://example-project.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-secret-key';
  console.error = () => {};
  const opaque = sharedBudgetKey('monitor-client', '203.0.113.88', process.env.SUPABASE_SERVICE_ROLE_KEY);
  assert.match(opaque, /^[0-9a-f]{64}$/);
  assert.equal(opaque.includes('203.0.113.88'), false);
  let claims = 0;
  let emails = 0;
  const sharedFetch = async url => {
    if (String(url).includes('/consume_service_rate_limit')) {
      claims += 1;
      return { ok:true, json:async()=>[{ allowed:claims === 1, remaining:0, retry_after:60 }] };
    }
    emails += 1;
    return { ok:true, status:200, json:async()=>({}) };
  };
  try {
    await sendMonitoringAlert({ category:'javascript_error', severity:'warning', dedupeKey:'same-alert' }, sharedFetch);
    await sendMonitoringAlert({ category:'javascript_error', severity:'warning', dedupeKey:'same-alert' }, sharedFetch);
    assert.equal(claims, 2);
    assert.equal(emails, 1);
  } finally {
    console.error = originalError;
    if (originalResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalResend;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceKey;
  }
});

test('health endpoint reports readiness without returning secrets', () => {
  const originalResend = process.env.RESEND_API_KEY;
  const originalTurnstile = process.env.TURNSTILE_SECRET_KEY;
  process.env.RESEND_API_KEY = 'private-resend-key';
  process.env.TURNSTILE_SECRET_KEY = 'private-turnstile-secret';
  try {
    const response = responseRecorder();
    healthHandler({ method: 'GET' }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(response.payload.ok, true);
    assert.equal(response.payload.checks.emailServiceConfigured, true);
    assert.equal(response.payload.checks.turnstileConfigured, true);
    assert.doesNotMatch(JSON.stringify(response.payload), /private-resend-key|private-turnstile-secret/);
  } finally {
    if (originalResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalResend;
    if (originalTurnstile === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = originalTurnstile;
  }
});

test('browser reports use bounded telemetry and never call the email provider', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.RESEND_API_KEY;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalError = console.error;
  process.env.RESEND_API_KEY = 'test-key';
  process.env.SUPABASE_URL = 'https://example-project.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-secret-key';
  const events = [];
  const requests = [];
  console.error = value => events.push(JSON.parse(value));
  globalThis.fetch = async url => {
    requests.push(String(url));
    return { ok:true, status:200, json:async()=>[{ allowed:true, remaining:9, retry_after:0 }] };
  };
  try {
    const accepted = responseRecorder();
    await monitorHandler({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.80',
        'user-agent': 'Mozilla/5.0 Chrome/153.0.0.0 Safari/537.36'
      },
      body: {
        type: 'app_load_timeout',
        page: '/services?customer=private',
        code: 'TypeError',
        source: '/assets/website.js?private=customer@example.com',
        line: 42,
        column: 17
      }
    }, accepted);
    assert.equal(accepted.statusCode, 202);
    assert.deepEqual(requests, ['https://example-project.supabase.co/rest/v1/rpc/consume_service_rate_limit']);
    assert.equal(events[0].severity, 'warning');
    assert.equal(events[0].route, '/services');
    assert.equal(events[0].source, '/assets/website.js');
    assert.doesNotMatch(JSON.stringify(events), /private|customer@example/);

    const rejected = responseRecorder();
    await monitorHandler({
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.81' },
      body: { type: 'customer_message', page: '/', message: 'private' }
    }, rejected);
    assert.equal(rejected.statusCode, 400);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceKey;
  }
});

test('browser monitoring ignores crawler-generated JavaScript alerts', async () => {
  assert.equal(isAutomatedClient('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), true);
  assert.equal(isAutomatedClient('Mozilla/5.0 Chrome/153.0.0.0 Safari/537.36'), false);

  const originalKey = process.env.RESEND_API_KEY;
  const originalSupabaseUrl = process.env.SUPABASE_URL;
  const originalServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.RESEND_API_KEY = 'test-key';
  process.env.SUPABASE_URL = 'https://example-project.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-secret-key';
  let emailRequests = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes('/consume_service_rate_limit')) {
      return { ok:true, status:200, json:async()=>[{ allowed:true, remaining:9, retry_after:0 }] };
    }
    emailRequests += 1;
    return { ok:true, status:200, json:async()=>({}) };
  };
  try {
    const response = responseRecorder();
    await monitorHandler({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.82',
        'user-agent': 'Mozilla/5.0 (Linux; Android 6.0.1) Chrome/153.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
      },
      body: { type: 'javascript_error', page: '/' }
    }, response);

    assert.equal(response.statusCode, 202);
    assert.deepEqual(response.payload, { ok: true, ignored: 'automated_client' });
    assert.equal(emailRequests, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalSupabaseUrl;
    if (originalServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceKey;
  }
});

test('scheduled uptime endpoint requires the Vercel cron secret', async () => {
  const originalSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-cron-secret';
  try {
    const response = responseRecorder();
    await monitorHandler({ method: 'GET', headers: { authorization: 'Bearer incorrect' } }, response);
    assert.equal(response.statusCode, 401);
  } finally {
    if (originalSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalSecret;
  }
});
