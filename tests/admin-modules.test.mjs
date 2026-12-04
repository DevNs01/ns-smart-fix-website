import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderRequests } from '../src/admin-modules.js';

const frontend = readFileSync(new URL('../src/admin-modules.js', import.meta.url), 'utf8');
const api = readFileSync(new URL('../api/admin-auth.js', import.meta.url), 'utf8');
const adminShell = readFileSync(new URL('../src/admin.js', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/202609100004_complete_admin_modules.sql', import.meta.url), 'utf8');
const draftEditingMigration = readFileSync(new URL('../supabase/migrations/202609110002_draft_quotation_editing.sql', import.meta.url), 'utf8');
const securityBoundaryMigration = readFileSync(new URL('../supabase/migrations/20261018032632_prepare_security_boundaries.sql', import.meta.url), 'utf8');
const readOnlyMigration = readFileSync(new URL('../supabase/migrations/20261018032714_enforce_portal_read_only.sql', import.meta.url), 'utf8');

for (const module of ['Dashboard','Customers','Requests','Quotations','Payments','Receipts','Settings','Users','Audit']) {
  test(`${module} has a production renderer`, () => assert.match(frontend, new RegExp(`render${module}`)));
}

test('all module data uses the same-origin authenticated API', () => {
  for (const route of ['dashboard','customers','requests','quotations','payments','receipts','settings','users','audit']) {
    assert.match(api, new RegExp(`route === '/${route}'`));
  }
  assert.doesNotMatch(frontend, /localStorage|sessionStorage/);
});

test('dashboard request queue uses the quotation request database schema', () => {
  assert.match(api, /select=id,public_reference,customer_name,services,status,created_at/);
  assert.doesNotMatch(api, /select=id,public_reference,full_name,service_required/);
  assert.match(frontend, /item\.customer_name/);
  assert.match(frontend, /item\.services/);
  assert.doesNotMatch(frontend, /item\.full_name|item\.service_required/);
});

test('quotation delivery requires confirmation and exposes a PDF preview', () => {
  assert.match(frontend, /Approve & Send PDF/);
  assert.match(frontend, /Confirmed customer email/);
  assert.match(frontend, /quotation-pdf/);
  assert.match(api, /route === '\/quotation-send'/);
  assert.match(api, /body\.confirmed/);
  assert.match(api, /attachments/);
});

test('sent quotations can be resent after a controlled two-minute cooldown', () => {
  assert.match(frontend, /Resend PDF/);
  assert.match(frontend, /Resend in/);
  assert.match(frontend, /QUOTATION_RESEND_COOLDOWN_MS = 2 \* 60 \* 1000/);
  assert.match(api, /quotationResendWaitSeconds/);
  assert.match(api, /'Retry-After'/);
  assert.match(api, /isResend \? 'resend' : 'approve_and_send'/);
});

test('only unsent draft quotations expose audited editing', () => {
  assert.match(frontend, /q\.status==='draft'&&!q\.sent_at/);
  assert.match(frontend, /Edit Draft/);
  assert.match(frontend, /quotation-detail/);
  assert.match(frontend, /quotation-update/);
  assert.match(adminShell, /String\(action\)\.split\('&'\)/);
  assert.match(api, /route === '\/quotation-detail'/);
  assert.match(api, /route === '\/quotation-update'/);
  assert.match(api, /existing\[0\]\.status !== 'draft' \|\| existing\[0\]\.sent_at \|\| existing\[0\]\.approved_at/);
  assert.match(api, /rpc\/replace_draft_quotation/);
  assert.match(api, /auditSupplemental\(session,'update','quotations'/);
  assert.match(draftEditingMigration, /grant delete on table public\.quotation_items to authenticated/);
  assert.match(securityBoundaryMigration, /for update[\s\S]*Only an unreserved draft quotation can be edited/i);
  assert.match(readOnlyMigration, /revoke all on table[\s\S]*public\.quotation_items[\s\S]*from public, anon, authenticated/i);
});

test('quotation delivery reloads the exact reserved snapshot', () => {
  assert.match(api, /bundle = await quotationBundle\(id, session\)/);
  assert.match(api, /approved_at=eq\.\$\{encodeURIComponent\(reservedTimestamp\)\}/);
  assert.match(api, /storedRecipient !== recipientEmail/);
  assert.match(api, /Idempotency-Key/);
});

test('customer master records support audited profile editing', () => {
  assert.match(frontend, /Edit profile/);
  assert.match(frontend, /customer-update/);
  assert.match(frontend, /Registration number/);
  assert.match(frontend, /Active customer/);
  assert.match(api, /route === '\/customer-update'/);
  assert.match(api, /auditSupplemental\(session, 'update', 'customers'/);
  assert.match(api, /status=eq\.draft&sent_at=is\.null/);
  assert.match(api, /status=in\.\(draft,unpaid\)/);
  assert.match(frontend, /Save and synchronize/);
});

test('requests expose a complete accessible detail view', () => {
  assert.match(frontend, /View details/);
  assert.match(frontend, /request-detail-dialog/);
  assert.match(frontend, /Description of requirement/);
  assert.match(frontend, /Preferred site visit/);
  assert.match(frontend, /Selected file names/);
  assert.match(frontend, /aria-labelledby="request-detail-title"/);
});

test('module load failures show a generic message and an operable retry', async t => {
  const createElement = tagName => Object.assign(new EventTarget(), {
    tagName,
    attributes: new Map(),
    children: [],
    setAttribute(name, value) { this.attributes.set(name, value); },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; }
  });
  const region = createElement('main');
  const reload = t.mock.fn();
  globalThis.document = { createElement, getElementById: id => id === 'portal-content' ? region : null };
  globalThis.window = { location: { reload } };
  t.after(() => { delete globalThis.document; delete globalThis.window; });

  await renderRequests(async () => { throw new Error('Sample upstream diagnostic'); });

  const [view] = region.children;
  const [, heading, message, retry] = view.children;
  assert.equal(region.attributes.get('aria-busy'), 'false');
  assert.equal(view.attributes.get('role'), 'alert');
  assert.equal(heading.textContent, 'Requests unavailable');
  assert.equal(message.textContent, 'This section could not load. Please try again.');
  assert.equal(retry.textContent, 'Try again');
  retry.dispatchEvent(new Event('click'));
  assert.equal(reload.mock.callCount(), 1);
});

test('financial and audit tables remain authenticated only', () => {
  assert.match(migration, /public\.payments to authenticated/);
  assert.match(migration, /public\.receipts to authenticated/);
  assert.match(migration, /actor_id = auth\.uid\(\)/);
  assert.doesNotMatch(migration, /\bto anon\b/);
});
