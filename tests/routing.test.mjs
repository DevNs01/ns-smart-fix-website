import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const source = readFileSync(join(root, 'index.html'), 'utf8');
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));

const expectedRoutes = [
  '/',
  '/about',
  '/services',
  '/products',
  '/quotation',
  '/contact',
  '/faq',
  '/privacy',
  '/terms',
  '/warranty'
];

const serviceRoutes = [
  '/electrical-wiring-kuala-lumpur',
  '/network-cabling-kuala-lumpur',
  '/server-installation-malaysia',
  '/web-design-kuala-lumpur',
  '/business-portal'
];

test('all public pages have stable route paths', () => {
  for (const route of expectedRoutes) {
    assert.match(source, new RegExp(`['"]${route.replace('/', '\\/')}['"]`), `missing route ${route}`);
  }
  for (const route of serviceRoutes) {
    assert.match(source, new RegExp(route.slice(1)), `missing service route ${route}`);
  }
});

test('navigation uses history and handles browser back and forward', () => {
  assert.match(source, /window\.history\.pushState/);
  assert.match(source, /window\.addEventListener\('popstate'/);
  assert.match(source, /window\.removeEventListener\('popstate'/);
});

test('initial route state is applied after defaults so legal deep links are preserved', () => {
  assert.match(source, /openFaq:-1, qtyCounter:1,\s+\.\.\.routeStateFromPath/);
  assert.doesNotMatch(source, /\.\.\.routeStateFromPath[^}]+legalTab:'privacy'/);
});

test('navigation links expose real href destinations', () => {
  for (const key of ['home', 'about', 'services', 'products', 'quotation', 'contact', 'faq']) {
    assert.match(source, new RegExp(`href="\\{\\{ navHref\\.${key} \\}\\}"`), `missing semantic href for ${key}`);
  }
  for (const key of ['privacy', 'terms', 'warranty']) {
    assert.match(source, new RegExp(`href="\\{\\{ legalHref\\.${key} \\}\\}"`), `missing legal href for ${key}`);
  }
});

test('Vercel serves generated clean URLs and redirects legacy legal aliases', () => {
  assert.equal(vercel.cleanUrls,true);
  assert.deepEqual(vercel.rewrites,[
    {source:'/admin',destination:'/admin.html'},
    {source:'/admin/(.*)',destination:'/admin.html'}
  ]);
  const redirects = new Map(vercel.redirects.map(item => [item.source,item]));
  const hostRedirect = vercel.redirects.find(item => item.has?.some(condition => condition.type === 'host'));
  assert.equal(hostRedirect?.has[0].value,'www.nssmartfixsolution.com');
  assert.equal(hostRedirect?.destination,'https://nssmartfixsolution.com/:path*');
  assert.equal(redirects.get('/privacy-notice')?.destination,'/privacy');
  assert.equal(redirects.get('/terms-and-conditions')?.destination,'/terms');
  assert.equal(redirects.get('/warranty-and-service-policy')?.destination,'/warranty');
  assert.equal(redirects.get('/ms/terms-and-conditions')?.destination,'/ms/terms');
});

test('language switcher uses crawlable Bahasa Malaysia URLs', () => {
  assert.match(source,/normalized === '\/ms' \|\| normalized\.startsWith\('\/ms\/'\)/);
  assert.match(source,/lang === 'bm' \? \(path === '\/' \? '\/ms'/);
  assert.match(source,/link\[rel="alternate"\]\[hreflang=/);
});
