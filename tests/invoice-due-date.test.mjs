import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import adminAuth from '../api/admin-auth.js';
import { fixtureFactor, fixtureToken } from './fixtures/portal-auth.mjs';

test('staff can update an invoice due date and regenerate its PDF', async t => {
  const settings = {
    SUPABASE_URL:'https://invoice-test.supabase.co',
    SUPABASE_PUBLISHABLE_KEY:'test-publishable-key-invoice',
    SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key-invoice'
  };
  const previousSettings = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previousSettings)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  t.mock.timers.enable({ apis:['Date'], now:new Date('2026-11-30T16:01:00Z') });

  const actorId = '00000000-0000-4000-8000-000000000001';
  const accessToken = fixtureToken(actorId);
  const invoice = {
    id:'00000000-0000-4000-8000-000000000002',
    invoice_number:'NSS-INV-TEST', invoice_date:'2026-11-25', due_date:'2026-11-28',
    status:'overdue', archived_at:null, grand_total:120, amount_paid:0, balance:120
  };
  const audit = [];
  let invoiceWrites = 0;
  let conflictingWrite = false;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, settings.SUPABASE_URL);
    const { headers } = options;
    if (url.pathname === '/auth/v1/user') return Response.json({ id:actorId, factors:[fixtureFactor] });
    if (url.pathname === '/rest/v1/profiles') {
      return Response.json([{ id:actorId, is_active:true, role:'staff' }]);
    }
    if (url.pathname === '/rest/v1/rpc/portal_session_idle') return Response.json(300000);
    if (url.pathname === '/rest/v1/audit_logs') {
      assert.equal(headers['X-NS-Actor-Id'], actorId);
      audit.push(JSON.parse(options.body));
      return new Response(null, { status:201 });
    }
    if (url.pathname === '/rest/v1/invoices') {
      assert.equal(url.searchParams.get('id'), `eq.${invoice.id}`);
      if (url.searchParams.get('archived_at') === 'is.null' && invoice.archived_at) return Response.json([]);
      if (options.method === 'PATCH') {
        assert.equal(headers['X-NS-Actor-Id'], actorId);
        assert.equal(headers.apikey, settings.SUPABASE_SERVICE_ROLE_KEY);
        assert.equal(url.searchParams.get('archived_at'), 'is.null');
        assert.equal(url.searchParams.get('due_date'), `eq.${invoice.due_date}`);
        assert.equal(url.searchParams.get('status'), `eq.${invoice.status}`);
        invoiceWrites++;
        if (conflictingWrite) return Response.json([]);
        const change = JSON.parse(options.body);
        assert.ok(Object.keys(change).every(key => ['due_date', 'status'].includes(key)));
        Object.assign(invoice, change);
      } else {
        assert.equal(headers.Authorization, `Bearer ${accessToken}`);
      }
      return Response.json([invoice]);
    }
    assert.ok(['/rest/v1/invoice_items', '/rest/v1/company_settings', '/rest/v1/payments'].includes(url.pathname));
    return Response.json([]);
  });

  async function call(action, body, signedIn = true) {
    const response = { setHeader() {}, end(value) { this.body = value; } };
    await adminAuth({
      url:`/api/admin-auth?action=${action}`,
      method:body ? 'POST' : 'GET',
      headers:{ host:'localhost', origin:'http://localhost', cookie:signedIn ? `ns_admin_access=${accessToken}` : '' },
      body
    }, response);
    return response;
  }
  const update = (dueDate, previousDueDate = invoice.due_date, signedIn = true) =>
    call('invoice-due-date-update', { id:invoice.id, dueDate, previousDueDate }, signedIn);

  assert.equal((await update('2026-12-15', invoice.due_date, false)).statusCode, 401);
  assert.equal((await update('2026-11-31')).statusCode, 400);
  assert.equal((await update('2026-11-24')).statusCode, 400);
  assert.equal((await update('2026-12-15', '2026-11-27')).statusCode, 409);
  invoice.archived_at = '2026-11-30T12:00:00Z';
  assert.equal((await update('2026-12-15')).statusCode, 404);
  invoice.archived_at = null;
  assert.equal(invoiceWrites, 0);
  conflictingWrite = true;
  assert.equal((await update('2026-12-15')).statusCode, 409);
  conflictingWrite = false;
  assert.equal(audit.length, 0);

  const saved = await update('2026-12-15');
  assert.equal(saved.statusCode, 200);
  assert.equal(JSON.parse(saved.body).invoice.status, 'unpaid');
  assert.equal(audit[0].action, 'update_due_date');
  assert.deepEqual(audit[0].new_value, {
    previousDueDate:'2026-11-28', dueDate:'2026-12-15', source:'application_event'
  });
  assert.equal((await update('2026-12-15', '2026-11-28')).statusCode, 200);
  assert.equal(invoiceWrites, 2);
  assert.equal(audit.length, 1);

  const detail = await call(`invoice-detail&id=${invoice.id}`);
  assert.equal(JSON.parse(detail.body).invoice.due_date, '2026-12-15');
  const pdf = await call(`invoice-pdf&id=${invoice.id}`);
  assert.equal(pdf.statusCode, 200);
  const streams = [...pdf.body.toString('latin1').matchAll(/stream\n([\s\S]*?)\nendstream/g)]
    .map(match => inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
  assert.ok(streams.some(stream => stream.includes('(Due 15 Dec 2026)')));

  assert.equal((await update('2026-12-01')).statusCode, 200);
  assert.equal(invoice.status, 'unpaid');
  assert.equal((await update('2026-11-30')).statusCode, 200);
  assert.equal(invoice.status, 'overdue');
  Object.assign(invoice, { status:'partially_paid', amount_paid:20, balance:100 });
  assert.equal((await update('2026-12-16')).statusCode, 200);
  assert.equal(invoice.status, 'partially_paid');
  assert.equal(invoice.balance, 100);
  assert.equal(invoice.amount_paid, 20);

  for (const status of ['paid', 'cancelled', 'void']) {
    invoice.status = status;
    assert.equal((await update('2026-12-17')).statusCode, 409);
  }
  Object.assign(invoice, { status:'draft', amount_paid:0, balance:120 });
  assert.equal((await update(invoice.invoice_date)).statusCode, 200);
  assert.equal(invoice.status, 'draft');
  assert.equal(invoice.due_date, invoice.invoice_date);
  const issued = await call('document-status', { id:invoice.id, kind:'invoice', status:'unpaid' });
  assert.equal(issued.statusCode, 200);
  assert.equal(JSON.parse(issued.body).document.status, 'overdue');
});
