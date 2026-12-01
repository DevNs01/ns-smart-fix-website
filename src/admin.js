import { renderInvoices } from './admin-invoices.js';
import { renderFinance } from './admin-finance.js';
import { addArchiveActions, renderAudit, renderCustomers, renderDashboard, renderPayments, renderQuotationsWithResend, renderReceipts, renderRequests, renderSettings, renderUsers } from './admin-modules.js';
import { icon } from './admin-icons.js';
import { enhanceAdminModule, enhanceAdminShell, observeAdminModules } from './admin-ui.js';
import { mountPortalCaptcha } from './admin-captcha.js';
import { renderStaffMfa } from './admin-mfa.js';
import { monitorPortalIdle } from './admin-idle.js';
import { phoneNavigationMarkup, wirePhoneNavigation } from './admin-mobile.js';

const root = document.getElementById('admin-app');
let stopIdleMonitor;

const modules = [
  ['dashboard', 'Dashboard', 'dashboard'], ['customers', 'Customers', 'customers'],
  ['requests', 'Requests', 'requests'], ['quotations', 'Quotations', 'quotations'],
  ['invoices', 'Invoices', 'invoices'], ['finance', 'Business Finance', 'finance'], ['payments', 'Payments', 'payments'],
  ['receipts', 'Receipts', 'receipts'], ['settings', 'Company Settings', 'settings'],
  ['users', 'User Management', 'users'], ['audit', 'Audit Log', 'audit']
];
const moduleGroups = [
  ['Overview', ['dashboard']],
  ['Sales', ['requests', 'quotations', 'customers']],
  ['Finance', ['finance', 'invoices', 'payments', 'receipts']],
  ['Administration', ['settings', 'users', 'audit']]
];

function escapeHtml(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');
}

async function api(action, options = {}) {
  const [route, ...queryParts] = String(action).split('&');
  const query = queryParts.length ? `&${queryParts.join('&')}` : '';
  const response = await fetch(`/api/admin-auth?action=${encodeURIComponent(route)}${query}`, {
    ...options,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (result.code === 'mfa_required') window.location.reload();
    if (result.code === 'session_idle' && stopIdleMonitor && route !== 'session' && route !== 'activity') {
      renderLogin(result.error);
    }
    const error = new Error(result.error || 'The secure service is unavailable.');
    error.status = response.status;
    error.data = result;
    throw error;
  }
  return result;
}

function showStaffSession(auth) {
  stopIdleMonitor?.();
  if (!Number.isInteger(auth.idleRemainingMs) || auth.idleRemainingMs <= 0) {
    renderLogin('Your portal session has ended. Sign in again.');
    return;
  }
  root.hidden = false;
  stopIdleMonitor = monitorPortalIdle(auth.idleRemainingMs, {
    checkSession:() => api('session', { signal:AbortSignal.timeout(5000) }),
    recordActivity:activityAgeMs => api('activity', {
      method:'POST', body:JSON.stringify({ activityAgeMs }), signal:AbortSignal.timeout(5000)
    }),
    lockPortal:locked => { root.hidden = locked; },
    onExpired:confirmed => renderLogin(confirmed
      ? 'You were signed out after 5 minutes of inactivity. Sign in again.'
      : 'Your session could not be confirmed. Sign in again.')
  });
  if (auth.mfaRequired !== false) {
    renderStaffMfa(root, auth, { api, onVerified:showStaffSession, onExpired:() => renderLogin('Please sign in again.') });
    wireSignOut();
    return;
  }
  renderPortal(auth.profile);
}

function renderLogin(message = '') {
  stopIdleMonitor?.();
  stopIdleMonitor = undefined;
  root.hidden = false;
  root.innerHTML = `
    <main class="login-page login-page--entry">
      <section class="login-brand" aria-label="NS Smart Fix Solution staff portal">
        <div class="login-brand-copy">
          <h1>Your business.<br>All in one place.</h1>
          <p>Manage customers, quotations, invoices and payments with clarity.</p>
        </div>
        <div class="login-product-visual" aria-hidden="true">
          <div class="login-visual-rail">
            <span class="active">${icon('dashboard')}</span>
            <span>${icon('customers')}</span>
            <span>${icon('quotations')}</span>
            <span>${icon('payments')}</span>
            <span>${icon('settings')}</span>
          </div>
          <div class="login-visual-window">
            <div class="login-visual-topbar"><i></i><i></i><i></i></div>
            <div class="login-visual-list">
              <div class="login-visual-row">
                <span>${icon('quotations')}</span>
                <div><strong>Quotations</strong><i></i><i></i></div>
                <b></b>
              </div>
              <div class="login-visual-row">
                <span>${icon('invoices')}</span>
                <div><strong>Invoices</strong><i></i><i></i></div>
                <b></b>
              </div>
              <div class="login-visual-row">
                <span>${icon('payments')}</span>
                <div><strong>Payments</strong><i></i><i></i></div>
                <b></b>
              </div>
            </div>
          </div>
          <span class="login-orbit-dot dot-one"></span>
          <span class="login-orbit-dot dot-two"></span>
          <span class="login-orbit-dot dot-three"></span>
        </div>
      </section>
      <section class="login-panel">
        <div class="login-card">
          <header class="login-card-header">
            <div>
              <span class="eyebrow">STAFF PORTAL</span>
              <h2>Welcome back</h2>
            </div>
            <a href="/" class="login-card-logo" aria-label="Return to NS Smart Fix Solution website">
              <img src="/assets/ns-smart-fix-logo-transparent.png" alt="NS Smart Fix Solution" width="800" height="600">
            </a>
          </header>
          <p>Sign in to your NS Smart Fix account.</p>
          <form id="login-form" novalidate>
            <div class="field">
              <label for="email">Email address</label>
              <input id="email" name="email" type="email" autocomplete="username" maxlength="254" placeholder="you@company.com" required>
            </div>
            <div class="field">
              <label for="password">Password</label>
              <div class="password-input">
                <input id="password" name="password" type="password" autocomplete="current-password" minlength="8" maxlength="200" placeholder="Enter your password" required>
                <button class="password-toggle" id="password-toggle" type="button" aria-label="Show password" aria-pressed="false">${icon('eye')}</button>
              </div>
              <button class="login-forgot" id="forgot-password" type="button">Forgot password?</button>
            </div>
            <div id="login-error" class="form-error" role="alert" ${message ? '' : 'hidden'}>${escapeHtml(message)}</div>
            <div class="captcha-label">Security verification</div>
            <div class="login-captcha" data-auth-captcha></div>
            <p class="form-error" data-auth-captcha-status role="status" hidden></p>
            <button class="primary-button" type="submit">Sign in</button>
          </form>
          <p class="login-help">Access is limited to authorised Admin and Staff accounts.<span>Need help? Contact your administrator.</span></p>
          <a class="back-link" href="/">Return to website</a>
        </div>
      </section>
    </main>`;

  const form = document.getElementById('login-form');
  const captcha = mountPortalCaptcha(form, 'staff_login');
  const password = document.getElementById('password');
  const passwordToggle = document.getElementById('password-toggle');
  passwordToggle.addEventListener('click', () => {
    const isVisible = password.type === 'text';
    password.type = isVisible ? 'password' : 'text';
    passwordToggle.setAttribute('aria-pressed', String(!isVisible));
    passwordToggle.setAttribute('aria-label', isVisible ? 'Show password' : 'Hide password');
  });
  document.getElementById('forgot-password').addEventListener('click', () => {
    captcha.dispose();
    renderRecoveryRequest();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button[type=submit]');
    const error = document.getElementById('login-error');
    if (!form.reportValidity()) return;
    const captchaToken = captcha.takeToken();
    if (!captchaToken) {
      error.textContent = 'Complete the security check before signing in.';
      error.hidden = false;
      return;
    }
    button.disabled = true;
    button.textContent = 'Signing in…';
    error.hidden = true;
    try {
      const fields = new FormData(form);
      const session = await api('login', {
        method: 'POST',
        body: JSON.stringify({ email: fields.get('email'), password: fields.get('password'), captchaToken })
      });
      captcha.dispose();
      showStaffSession(session);
    } catch (loginError) {
      error.textContent = loginError.message;
      error.hidden = false;
      button.disabled = false;
      button.textContent = 'Sign in';
    } finally {
      captcha.reset();
    }
  });
}

function renderRecoveryRequest() {
  root.innerHTML = `
    <main class="login-page">
      <section class="login-brand" aria-label="NS Smart Fix Solution password recovery">
        <a href="/" class="brand-link"><img src="/assets/ns-smart-fix-logo-transparent.png" alt="NS Smart Fix Solution"></a>
        <div><span class="eyebrow">SECURE ACCOUNT RECOVERY</span><h1>Reset your password.</h1><p>We will send a secure, time-limited recovery link to your authorized staff email.</p></div>
      </section>
      <section class="login-panel"><div class="login-card">
        <span class="eyebrow">PASSWORD RESET</span><h2>Request a recovery link</h2><p>Enter your staff email address.</p>
        <form id="recovery-form" novalidate>
          <div class="field"><label for="recovery-email">Email address</label><input id="recovery-email" name="email" type="email" autocomplete="email" maxlength="254" required></div>
          <div id="recovery-status" class="form-error" role="status" hidden></div>
          <div data-auth-captcha></div>
          <p class="form-error" data-auth-captcha-status role="status" hidden></p>
          <button class="primary-button" type="submit">Send recovery email</button>
        </form>
        <button class="text-button" id="back-to-login" type="button">← Back to sign in</button>
      </div></section>
    </main>`;
  const form = document.getElementById('recovery-form');
  const captcha = mountPortalCaptcha(form, 'staff_recovery');
  document.getElementById('back-to-login').addEventListener('click', () => {
    captcha.dispose();
    renderLogin();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const button = form.querySelector('button[type=submit]');
    const status = document.getElementById('recovery-status');
    const captchaToken = captcha.takeToken();
    if (!captchaToken) {
      status.classList.remove('success-message');
      status.textContent = 'Complete the security check before requesting a recovery link.';
      status.hidden = false;
      return;
    }
    button.disabled = true;
    button.textContent = 'Sending…';
    status.hidden = true;
    try {
      const fields = new FormData(form);
      await api('recover', { method: 'POST', body: JSON.stringify({ email: fields.get('email'), captchaToken }) });
      status.classList.add('success-message');
      status.textContent = 'If this is an authorized account, a recovery email has been sent. Please check your inbox and junk folder.';
      status.hidden = false;
      form.reset();
    } catch (error) {
      status.classList.remove('success-message');
      status.textContent = error.message;
      status.hidden = false;
    } finally {
      captcha.reset();
      button.disabled = false;
      button.textContent = 'Send recovery email';
    }
  });
}

function renderNewPassword(accessToken) {
  root.innerHTML = `
    <main class="login-page">
      <section class="login-brand" aria-label="NS Smart Fix Solution set new password">
        <a href="/" class="brand-link"><img src="/assets/ns-smart-fix-logo-transparent.png" alt="NS Smart Fix Solution"></a>
        <div><span class="eyebrow">SECURE ACCOUNT RECOVERY</span><h1>Create a new password.</h1><p>Choose a strong password that you do not use for another account.</p></div>
      </section>
      <section class="login-panel"><div class="login-card">
        <span class="eyebrow">NEW PASSWORD</span><h2>Secure your account</h2><p>Your password must contain at least 12 characters.</p>
        <form id="new-password-form" novalidate>
          <div class="field"><label for="new-password">New password</label><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="12" maxlength="200" required></div>
          <div class="field"><label for="confirm-password">Confirm new password</label><input id="confirm-password" name="confirmPassword" type="password" autocomplete="new-password" minlength="12" maxlength="200" required></div>
          <div id="recovery-mfa" hidden>
            <div id="recovery-authenticator-choice" class="field" hidden>
              <label for="recovery-authenticator">Authenticator</label><select id="recovery-authenticator"></select>
            </div>
            <div class="field"><label for="recovery-code">Six-digit authenticator code</label>
              <input id="recovery-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6">
            </div>
          </div>
          <div id="password-error" class="form-error" role="alert" hidden></div>
          <button class="primary-button" type="submit">Update password</button>
        </form>
      </div></section>
    </main>`;
  const form = document.getElementById('new-password-form');
  const mfa = document.getElementById('recovery-mfa');
  const device = document.getElementById('recovery-authenticator');
  const code = document.getElementById('recovery-code');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const fields = new FormData(form);
    const password = String(fields.get('password') || '');
    const error = document.getElementById('password-error');
    if (password !== fields.get('confirmPassword')) {
      error.textContent = 'The passwords do not match.';
      error.hidden = false;
      return;
    }
    const button = form.querySelector('button');
    button.disabled = true;
    button.textContent = 'Updating…';
    error.hidden = true;
    try {
      await api('update-password', {
        method:'POST', body:JSON.stringify({ accessToken,password,factorId:device.value,code:code.value.trim() })
      });
      renderLogin('Your password has been updated. Sign in with your new password.');
    } catch (updateError) {
      if (updateError.data?.code === 'recovery_mfa_required' && Array.isArray(updateError.data.factors)) {
        device.replaceChildren(...updateError.data.factors.map((factor,index) =>
          new Option(factor.name || `Authenticator ${index + 1}`,factor.id)));
        document.getElementById('recovery-authenticator-choice').hidden = updateError.data.factors.length <= 1;
        mfa.hidden = false;
        code.required = true;
      }
      if (!mfa.hidden) {
        code.value = '';
        code.focus();
      }
      error.textContent = updateError.message;
      error.hidden = false;
      button.disabled = false;
      button.textContent = 'Update password';
    }
  });
}

function allowedModules(role) {
  return modules.filter(([key]) => role === 'admin' || !['settings', 'users', 'audit'].includes(key));
}

function renderPortal(profile) {
  const roleLabel = profile.role === 'admin' ? 'Admin' : 'Staff';
  root.innerHTML = `
    <div class="portal-shell">
      <aside class="sidebar" id="portal-sidebar">
        <a class="portal-logo" href="/admin" aria-label="NS Smart Fix portal dashboard">
          <img src="/assets/ns-smart-fix-logo-transparent.png" alt="NS Smart Fix Solution">
          <div><strong>NS Smart Fix</strong><span>Business Portal</span></div>
        </a>
        <nav aria-label="Portal navigation">
          ${moduleGroups.map(([group, keys]) => {
            const entries = allowedModules(profile.role).filter(([key]) => keys.includes(key));
            return entries.length ? `<section class="nav-group" aria-label="${group}"><span class="nav-group-label">${group}</span>${entries.map(([key,label,iconName])=>`<button type="button" class="nav-item${key==='dashboard'?' active':''}" data-module="${key}"><span class="nav-icon" aria-hidden="true">${icon(iconName)}</span><span>${label}</span></button>`).join('')}</section>` : '';
          }).join('')}
        </nav>
        <div class="sidebar-footer"><span class="sidebar-footer-icon">↗</span><div><strong>Grow your business</strong><small>with NS Smart Fix</small></div><a class="website-link" href="/">View public website <span>↗</span></a></div>
      </aside>
      ${phoneNavigationMarkup(profile, allowedModules(profile.role))}
      <div class="portal-main">
        <header class="portal-header">
          <button id="menu-button" class="menu-button" type="button" aria-controls="portal-sidebar" aria-expanded="false" aria-label="Open navigation">☰</button>
          <label class="global-search"><span aria-hidden="true">⌕</span><span class="visually-hidden">Search portal records</span><input id="global-search" type="search" placeholder="Search customers, invoices, quotations…"><kbd>⌘ K</kbd></label>
          <button class="notification-button" type="button" aria-label="No new notifications" title="No new notifications">♢</button>
          <div class="profile-menu">
            <div class="profile-copy"><strong>${escapeHtml(profile.full_name)}</strong><span>${roleLabel}</span></div>
            <span class="avatar" aria-hidden="true">${escapeHtml(profile.full_name.charAt(0).toUpperCase())}</span>
            <button id="sign-out" class="sign-out" type="button">Sign out</button>
          </div>
        </header>
        <p id="sign-out-error" class="form-error" role="alert" hidden></p>
        <main class="portal-content" id="portal-content">
          <section class="empty-state"><p>Loading dashboard…</p></section>
        </main>
      </div>
      <button type="button" class="sidebar-overlay" id="sidebar-overlay" aria-label="Close navigation"></button>
    </div>`;

  const sidebar = document.getElementById('portal-sidebar');
  const menu = document.getElementById('menu-button');
  const overlay = document.getElementById('sidebar-overlay');
  const closeMenu = () => { sidebar.classList.remove('open'); menu.setAttribute('aria-expanded', 'false'); };
  menu.addEventListener('click', () => {
    const open = sidebar.classList.toggle('open');
    menu.setAttribute('aria-expanded', String(open));
  });
  overlay.addEventListener('click', closeMenu);
  enhanceAdminShell();
  const portalContent = document.getElementById('portal-content');
  portalContent.dataset.module = 'dashboard';
  const updatePhoneNavigation = wirePhoneNavigation(portalContent.closest('.portal-shell'), signOut);
  updatePhoneNavigation('dashboard');
  observeAdminModules();

  const globalSearch=document.getElementById('global-search');
  document.addEventListener('keydown',event=>{if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){event.preventDefault();globalSearch.focus();}});
  globalSearch.addEventListener('keydown',event=>{if(event.key!=='Enter'||!globalSearch.value.trim())return;const query=globalSearch.value.trim();document.querySelector('[data-module="invoices"]')?.click();let attempts=0;const apply=()=>{const invoiceSearch=document.getElementById('invoice-search');if(invoiceSearch){invoiceSearch.value=query;invoiceSearch.dispatchEvent(new Event('input'));return;}if(attempts++<20)setTimeout(apply,100);};apply();});

  document.querySelectorAll('.nav-item').forEach(button => button.addEventListener('click', async () => {
    document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active'));
    button.classList.add('active');
    portalContent.dataset.module = button.dataset.module;
    updatePhoneNavigation(button.dataset.module);
    const renderers = { dashboard: () => renderDashboard(api, profile), customers: () => renderCustomers(api), requests: () => renderRequests(api), quotations: () => renderQuotationsWithResend(api, profile.role), finance: () => renderFinance(api,profile), invoices: async () => { await renderInvoices(api); addArchiveActions(api,'invoice',renderers.invoices); }, payments: () => renderPayments(api), receipts: () => renderReceipts(api), settings: () => renderSettings(api), users: () => renderUsers(api), audit: () => renderAudit(api) };
    await renderers[button.dataset.module]();
    enhanceAdminModule(button.dataset.module);
    closeMenu();
  }));

  wireSignOut();
  renderDashboard(api, profile).then(() => enhanceAdminModule('dashboard'));
}

async function signOut(button, error, finish = callback => callback()) {
  button.disabled = true;
  error.hidden = true;
  try {
    const result = await api('logout', { method: 'POST', body: '{}' });
    if (result.ok !== true) throw new Error('Sign-out was not confirmed.');
  } catch {
    error.textContent = 'Sign-out could not be confirmed. Please try again.';
    error.hidden = false;
    button.disabled = false;
    return;
  }
  finish(renderLogin);
}

function wireSignOut() {
  const button = document.getElementById('sign-out');
  button.addEventListener('click', () => signOut(button, document.getElementById('sign-out-error')));
}

function dashboardMarkup(profile) {
  return `
    <section class="welcome-row">
      <div><span class="eyebrow">OVERVIEW</span><h1>Good day, ${escapeHtml(profile.full_name.split(' ')[0])}</h1><p>Your secure business workspace is ready.</p></div>
      <span class="phase-badge">Phase 2 · Authentication active</span>
    </section>
    <section class="metric-grid" aria-label="Dashboard summary placeholders">
      ${[['Total quotations','—','blue'],['Pending quotations','—','orange'],['Total invoices','—','navy'],['Outstanding balance','—','green']]
        .map(([label, value, colour]) => `<article class="metric-card ${colour}"><span>${label}</span><strong>${value}</strong><small>Available after business modules are connected</small></article>`).join('')}
    </section>
    <section class="dashboard-grid">
      <article class="content-card"><div class="card-heading"><div><span class="eyebrow">IMPLEMENTATION STATUS</span><h2>Portal foundation</h2></div><span class="status success">Protected</span></div>
        <div class="readiness-list"><div><span>✓</span><p><strong>Secure authentication</strong>Server-managed session with active profile verification.</p></div><div><span>✓</span><p><strong>Role enforcement</strong>Admin and Staff permissions are backed by Supabase RLS.</p></div><div><span>→</span><p><strong>Next: Customer management</strong>Phase 3 will activate customer and enquiry workflows.</p></div></div>
      </article>
      <article class="content-card"><div class="card-heading"><div><span class="eyebrow">YOUR ACCESS</span><h2>${profile.role === 'admin' ? 'Administrator' : 'Staff member'}</h2></div></div>
        <p class="muted">Signed in as <strong>${escapeHtml(profile.full_name)}</strong>. ${profile.role === 'admin' ? 'You have access to portal configuration and staff management.' : 'Sensitive configuration and user management remain restricted.'}</p>
      </article>
    </section>`;
}

function emptyModuleMarkup(label) {
  return `<section class="empty-state"><span class="empty-icon">◇</span><h1>${escapeHtml(label)}</h1><p>This module is secured and reserved for its scheduled implementation phase.</p><button type="button" class="secondary-button" onclick="document.querySelector('[data-module=dashboard]').click()">Return to dashboard</button></section>`;
}

async function start() {
  const recovery = new URLSearchParams(window.location.hash.slice(1));
  const recoveryToken = recovery.get('type') === 'recovery' ? recovery.get('access_token') : '';
  if (recoveryToken) {
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    renderNewPassword(recoveryToken);
    return;
  }
  try {
    const session = await api('session');
    showStaffSession(session);
  } catch (error) {
    renderLogin(error.data?.code === 'session_idle' ? error.message : '');
  }
}

start();
