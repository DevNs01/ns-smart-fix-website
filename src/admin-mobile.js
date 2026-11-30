import { icon } from './admin-icons.js';

export const phoneViewport = () => window.matchMedia('(width < 768px)');
export const isPortalPhone = () => phoneViewport().matches;
export const escapePortalText = value => String(value ?? '').replaceAll('&','&amp;')
  .replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#039;');

let dialogSequence = 0;

// Native dialogs provide the focus trap. A same-URL history entry lets Back
// dismiss a phone overlay without leaving or rebuilding the current list.
export function openPortalDialog(dialog, { canClose = () => true } = {}) {
  const opener = document.activeElement;
  const marker = isPortalPhone() ? `portal-${++dialogSequence}` : null;
  let afterClose;
  let approved = false;
  dialog.showModal();
  if (marker) history.pushState({ ...history.state, portalDialog:marker }, '', location.href);

  const onBack = event => {
    if (!dialog.isConnected) {
      window.removeEventListener('popstate', onBack);
      return;
    }
    if (!dialog.open || event.state?.portalDialog === marker) return;
    if (!approved && !canClose()) {
      history.pushState({ ...history.state, portalDialog:marker }, '', location.href);
      return;
    }
    dialog.close();
  };
  const close = next => {
    if (!dialog.open || approved || !canClose()) return;
    afterClose = next;
    approved = true;
    if (marker && history.state?.portalDialog === marker) history.back();
    else dialog.close();
  };
  const onCancel = event => { event.preventDefault(); close(); };
  if (marker) {
    window.addEventListener('popstate', onBack);
    dialog.addEventListener('cancel', onCancel);
  }
  dialog.addEventListener('close', () => {
    window.removeEventListener('popstate', onBack);
    dialog.removeEventListener('cancel', onCancel);
    if (marker && history.state?.portalDialog === marker) history.back();
    if (opener?.isConnected) opener.focus({ preventScroll:true });
    afterClose?.();
  }, { once:true });
  return { close };
}

const primaryModules = new Set(['dashboard', 'quotations', 'customers']);
const navButton = (key,label,symbol) =>
  `<button type="button" data-phone-nav="${key}">${icon(symbol)}<span>${label}</span></button>`;

export function phoneNavigationMarkup(profile, modules) {
  const initials = escapePortalText(profile.full_name.trim().charAt(0).toUpperCase());
  return `<header class="phone-only phone-portal-header">
    <button class="phone-brand" data-phone-go="dashboard" type="button" aria-label="NS Smart Fix home">
      <img src="/assets/ns-smart-fix-logo-transparent.png" alt=""><strong>NS Smart Fix</strong>
    </button>
    <div class="phone-header-actions">
      <button class="phone-icon-button" type="button" data-phone-notifications aria-label="Notifications">${icon('bell')}</button>
      <button class="phone-icon-button phone-avatar" type="button" data-phone-more aria-label="Profile and more">${initials}</button>
    </div>
  </header>
  <nav class="phone-only phone-bottom-nav" aria-label="Mobile portal navigation">
    ${navButton('dashboard','Home','home')}
    ${navButton('quotations','Sales','tag')}
    ${navButton('customers','Clients','customers')}
    ${navButton('more','More','more')}
  </nav>
  <dialog class="phone-only phone-sheet phone-menu-sheet" data-phone-menu aria-labelledby="phone-menu-title">
    <div class="phone-sheet-heading"><h2 id="phone-menu-title">More</h2><button type="button" class="phone-icon-button" data-phone-close aria-label="Close menu">${icon('close')}</button></div>
    <div class="phone-menu-account"><strong>${escapePortalText(profile.full_name)}</strong><span>${profile.role === 'admin' ? 'Admin' : 'Staff'}</span></div>
    <div class="phone-menu-links">${modules.filter(([key])=>!primaryModules.has(key)).map(([key,label,symbol])=>
      `<button type="button" data-phone-go="${key}">${icon(symbol)}<span>${escapePortalText(label)}</span>${icon('chevronRight')}</button>`).join('')}
      <a href="/">${icon('external')}<span>View public website</span></a>
      <button type="button" data-phone-sign-out>${icon('logout')}<span>Sign out</span></button>
      <p class="form-error" data-phone-sign-out-error role="alert" hidden></p>
    </div>
  </dialog>
  <dialog class="phone-only phone-sheet phone-menu-sheet" data-phone-notification-sheet aria-labelledby="phone-notifications-title">
    <div class="phone-sheet-heading"><h2 id="phone-notifications-title">Notifications</h2><button type="button" class="phone-icon-button" data-phone-close aria-label="Close notifications">${icon('close')}</button></div>
    <p class="phone-notifications-empty">No new notifications.</p>
  </dialog>`;
}

export function wirePhoneNavigation(shell, signOut) {
  const menu = shell.querySelector('[data-phone-menu]');
  const notifications = shell.querySelector('[data-phone-notification-sheet]');
  const media = phoneViewport();
  let overlay;
  const go = key => shell.querySelector(`.nav-item[data-module="${key}"]`)?.click();
  const open = dialog => { overlay = openPortalDialog(dialog); };
  shell.querySelectorAll('[data-phone-close]').forEach(button => button.onclick = () => overlay?.close());
  shell.querySelector('[data-phone-more]').onclick = () => open(menu);
  shell.querySelector('[data-phone-notifications]').onclick = () => open(notifications);
  shell.querySelectorAll('[data-phone-nav]').forEach(button => {
    button.onclick = () => button.dataset.phoneNav === 'more' ? open(menu) : go(button.dataset.phoneNav);
  });
  shell.querySelectorAll('[data-phone-go]').forEach(button => {
    button.onclick = () => menu.open ? overlay?.close(() => go(button.dataset.phoneGo)) : go(button.dataset.phoneGo);
  });
  shell.querySelector('[data-phone-sign-out]').onclick = event =>
    signOut(event.currentTarget, menu.querySelector('[data-phone-sign-out-error]'), finish => {
      if (menu.open || notifications.open) overlay.close(finish);
      else finish();
    });
  const onResize = () => {
    if (!shell.isConnected) media.removeEventListener('change', onResize);
    else if (!media.matches && (menu.open || notifications.open)) overlay?.close();
  };
  media.addEventListener('change', onResize);
  return key => {
    const section = primaryModules.has(key) ? key : 'more';
    shell.querySelectorAll('[data-phone-nav]').forEach(button => {
      if (button.dataset.phoneNav === section) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    });
  };
}
