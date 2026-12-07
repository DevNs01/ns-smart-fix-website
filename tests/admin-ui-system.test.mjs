import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../src/admin.js', import.meta.url), 'utf8');
const mfa = readFileSync(new URL('../src/admin-mfa.js', import.meta.url), 'utf8');
const ui = readFileSync(new URL('../src/admin-ui.js', import.meta.url), 'utf8');
const icons = readFileSync(new URL('../src/admin-icons.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/admin.css', import.meta.url), 'utf8');
const invoices = readFileSync(new URL('../src/admin-invoices.js', import.meta.url), 'utf8');
const modules = readFileSync(new URL('../src/admin-modules.js', import.meta.url), 'utf8');

const moduleKeys = ['dashboard','customers','requests','quotations','invoices','payments','receipts','settings','users','audit'];
const cardHeaderLogo = /<header class="login-card-header">[\s\S]*?<a [^>]*class="login-card-logo"[^>]*>\s*<img src="\/assets\/ns-smart-fix-logo-transparent\.png"/;

test('every admin module uses the shared portal metadata and enhancement layer', () => {
  for (const key of moduleKeys) {
    assert.match(icons, new RegExp(`${key}: \\{ label:`));
  }
  assert.match(shell, /enhanceAdminModule\(button\.dataset\.module\)/);
  assert.match(shell, /observeAdminModules\(\)/);
  assert.match(ui, /scope\.dataset\.module/);
});

test('portal icons are local accessible SVGs from one consistent family', () => {
  assert.match(icons, /Lucide-style SVG primitives selected through IconBuddy/);
  assert.match(icons, /aria-hidden="true" focusable="false"/);
  assert.doesNotMatch(icons, /https?:\/\//);
  assert.match(shell, /icon\(iconName\)/);
  assert.match(invoices, /import \{ icon \} from '\.\/admin-icons\.js'/);
  assert.match(modules, /import \{ icon \} from '\.\/admin-icons\.js'/);
});

test('all record modules receive accessible search and responsive table labels', () => {
  for (const key of ['customers','requests','quotations','payments','receipts','users','audit']) {
    assert.match(ui, new RegExp(`'${key}'`));
  }
  assert.match(ui, /Search \$\{meta\.label\}/);
  assert.match(ui, /cell\.dataset\.label = headings\[index\]/);
  assert.match(ui, /aria-live="polite"/);
  assert.match(css, /content:attr\(data-label\)/);
});

test('portal-wide states and actions meet the shared interaction standard', () => {
  assert.match(modules, /aria-busy/);
  assert.match(modules, /module-loading/);
  assert.match(modules, /module-error/);
  assert.match(ui, /\.dialog-close/);
  assert.match(css, /min-height:42px/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /module-toolbar-enhanced/);
  assert.match(css, /module-list-tools/);
  assert.match(css, /settings-guide/);
});

test('staff sign-in uses the responsive branded entry layout and accessible controls', () => {
  assert.match(shell, /login-page login-page--entry/);
  const entry = shell.slice(shell.indexOf('function renderLogin('), shell.indexOf('function renderRecoveryRequest('));
  const [brandPanel, cardPanel] = entry.split('<section class="login-panel">');
  assert.doesNotMatch(brandPanel, /<img\b/);
  assert.match(cardPanel, cardHeaderLogo);
  assert.match(shell, /class="password-toggle"[^>]+aria-label="Show password"[^>]+aria-pressed="false"/);
  assert.match(shell, /password\.type = isVisible \? 'password' : 'text'/);
  assert.match(shell, /querySelector\('button\[type=submit\]'\)/);
  assert.match(css, /\.login-page--entry \{[^}]*grid-template-columns: minmax\(0, 34rem\) minmax\(0, 30rem\);[^}]*justify-content: center;/);
  assert.match(css, /@media \(max-width: 800px\)\s*\{\s*\.login-page--entry \{[^}]*grid-template-columns: minmax\(0, 30rem\);/);
  assert.match(css, /@media \(max-width: 800px\)[\s\S]+\.login-product-visual \{ display: none; \}/);
  assert.doesNotMatch(css, /inset-left/);
});

test('authenticator screens position the logo in the card header like sign-in', () => {
  const [brandPanel, cardPanel] = mfa.split('<section class="login-panel">');
  assert.doesNotMatch(brandPanel, /<img\b/);
  assert.match(cardPanel, cardHeaderLogo);
});

test('dashboard follows the approved financial command-centre layout', () => {
  for (const className of ['dashboard-metric-grid','dashboard-kpi-card','dashboard-work-queue','dashboard-queue-row','dashboard-collection']) {
    assert.match(modules, new RegExp(className));
    assert.match(css, new RegExp(`\\.${className}`));
  }
  assert.match(modules, /Collected this month/);
  assert.match(modules, /Open Business Finance/);
  assert.match(modules, /Company cash/);
  assert.match(modules, /Still to pay/);
  assert.match(modules, /queue-leading-icon/);
  assert.match(css, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /@media\(max-width:760px\).*dashboard-metric-grid\{grid-template-columns:1fr\}/s);
});
