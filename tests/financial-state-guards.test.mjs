import assert from 'node:assert/strict';
import test from 'node:test';
import adminAuth from '../api/admin-auth.js';
import { fixtureFactor, fixtureToken } from './fixtures/portal-auth.mjs';

const actorId = '10000000-0000-4000-8000-000000000001';
const recordId = '10000000-0000-4000-8000-000000000002';
const settings = {
  SUPABASE_URL: 'https://financial-fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key-cash',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key-cash',
  RESEND_API_KEY: 'test-key'
};

function mockPortal(t, dispatch) {
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') return Response.json({ id:actorId, factors:[fixtureFactor] });
    if (url.pathname === '/rest/v1/profiles') {
      return Response.json([{ id:actorId, role:'admin', is_active:true }]);
    }
    if (url.pathname === '/rest/v1/rpc/portal_session_idle') return Response.json(300000);
    if (options.method === 'PATCH') {
      assert.equal(options.headers.apikey, settings.SUPABASE_SERVICE_ROLE_KEY);
      assert.equal(options.headers['X-NS-Actor-Id'], actorId);
    }
    return dispatch(url, options);
  });
}

async function post(action, body) {
  const response = { setHeader() {}, end(value) { this.body = JSON.parse(value); } };
  await adminAuth({
    url:`/api/admin-auth?action=${action}`,
    method:'POST',
    headers:{ host:'localhost', origin:'http://localhost', cookie:`ns_admin_access=${fixtureToken(actorId)}` },
    body
  }, response);
  return response;
}

test('invoice archive returns a conflict when the invoice receives payment before the write', async t => {
  const invoice = { id:recordId, status:'unpaid', amount_paid:0, archived_at:null };
  let auditWrites = 0;
  mockPortal(t, (url, options) => {
    if (url.pathname === '/rest/v1/invoices' && options.method !== 'PATCH') return Response.json([invoice]);
    if (url.pathname === '/rest/v1/payments') {
      invoice.amount_paid = 30;
      invoice.status = 'partially_paid';
      return Response.json([]);
    }
    if (url.pathname === '/rest/v1/invoices') {
      assert.equal(url.searchParams.get('status'), 'eq.unpaid');
      assert.equal(url.searchParams.get('amount_paid'), 'eq.0');
      assert.equal(url.searchParams.get('archived_at'), 'is.null');
      return Response.json([]);
    }
    auditWrites++;
    return Response.json({});
  });
  const response = await post('record-archive', { id:recordId, kind:'invoice', reason:'Record cleanup' });
  assert.equal(response.statusCode, 409);
  assert.equal(invoice.archived_at, null);
  assert.equal(auditWrites, 0);
});

test('a quotation resend preserves a customer decision saved during delivery', async t => {
  const quotation = {
    id:recordId, quotation_number:'Q-TEST', status:'sent', sent_at:'2026-01-01T00:00:00Z',
    customer_snapshot:{ email:'customer@example.com', name:'Test Customer' }, grand_total:20
  };
  let finalizeAttempts = 0;
  mockPortal(t, (url, options) => {
    if (url.pathname === '/rest/v1/quotation_items') return Response.json([]);
    if (url.pathname === '/rest/v1/company_settings') return Response.json([{ company_name:'Test Business' }]);
    if (url.origin === 'https://api.resend.com') {
      quotation.status = 'accepted';
      return Response.json({ id:'fixture-delivery' });
    }
    assert.equal(url.pathname, '/rest/v1/quotations');
    if (options.method !== 'PATCH') return Response.json([quotation]);
    assert.equal(url.searchParams.get('archived_at'), 'is.null');
    assert.equal(url.searchParams.get('status'), 'eq.sent');
    const payload = JSON.parse(options.body);
    if (!payload.email_provider_id) {
      quotation.sent_at = payload.sent_at.replace('Z', '+00:00');
      quotation.delivery_reservation_until = payload.delivery_reservation_until;
      return Response.json([quotation]);
    }
    finalizeAttempts++;
    assert.equal(url.searchParams.get('sent_at'), `eq.${quotation.sent_at}`);
    assert.equal(payload.status, undefined);
    return Response.json([]);
  });
  const response = await post('quotation-send', {
    id:recordId, confirmed:true, recipientEmail:'customer@example.com'
  });
  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /email was delivered/);
  assert.equal(finalizeAttempts, 1);
  assert.equal(quotation.status, 'accepted');
});

test('a quotation cannot be archived while its delivery reservation is active', async t => {
  mockPortal(t, (url, options) => {
    assert.equal(url.pathname, '/rest/v1/quotations');
    if (options.method !== 'PATCH') return Response.json([{ id:recordId, status:'sent' }]);
    assert.equal(url.searchParams.get('status'), 'eq.sent');
    const filter = url.searchParams.get('or');
    assert.match(filter, /^\(delivery_reservation_until\.is\.null,delivery_reservation_until\.lt\..*Z\)$/);
    return Response.json([]);
  });
  const response = await post('record-archive', { id:recordId, kind:'quotation', reason:'Record cleanup' });
  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /delivery is in progress/);
});
