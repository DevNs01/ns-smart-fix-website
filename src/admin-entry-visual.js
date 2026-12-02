import { icon } from './admin-icons.js';

export const portalEntryVisual = `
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
  </div>`;
