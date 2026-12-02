import { portalEntryVisual } from './admin-entry-visual.js';

const codeLength = 6;

export function renderStaffMfa(root, auth, { api, onVerified, onExpired }) {
  const factors = Array.isArray(auth.factors) ? auth.factors : [];
  const needsSetup = factors.length === 0;
  root.innerHTML = `
    <main class="login-page login-page--entry login-page--mfa">
      <section class="login-brand" aria-label="NS Smart Fix Solution staff portal">
        <div class="login-brand-copy">
          <h1>One more step.<br>You're nearly in.</h1>
          <p>An extra layer of protection for your NS Smart Fix workspace.</p>
        </div>
        ${portalEntryVisual}
      </section>
      <section class="login-panel"><div class="login-card">
        <header class="login-card-header">
          <div>
            <span class="eyebrow">TWO-FACTOR AUTHENTICATION</span>
            <h2>${needsSetup ? 'Set up your authenticator' : "Verify it's you"}</h2>
          </div>
          <a href="/" class="login-card-logo" aria-label="Return to NS Smart Fix Solution website">
            <img src="/assets/ns-smart-fix-logo-transparent.png" alt="NS Smart Fix Solution" width="800" height="600">
          </a>
        </header>
        <p>${needsSetup ? 'Add NS Smart Fix Portal to your authenticator app before continuing.' : 'Open your authenticator app and enter the current six-digit code.'}</p>
        <div ${needsSetup ? '' : 'hidden'}>
          <button id="mfa-enroll" type="button" class="primary-button">Start setup</button>
          <section id="mfa-setup" hidden>
            <p>Scan this QR code with your authenticator app, then enter the code it generates.</p>
            <img id="mfa-qr" width="200" height="200" alt="QR code for your staff authenticator">
            <details><summary>Enter a setup key instead</summary><code id="mfa-secret" class="mfa-secret"></code></details>
          </section>
        </div>
        <div id="mfa-code-panel" ${needsSetup ? 'hidden' : ''}>
          <form id="mfa-verify-form">
            <div class="field" ${factors.length > 1 ? '' : 'hidden'}>
              <label for="mfa-factor">Authenticator</label>
              <select id="mfa-factor"></select>
            </div>
            <div class="field">
              <label for="mfa-code">Six-digit code</label>
              <div class="mfa-code-entry">
                <span class="mfa-code-cells" aria-hidden="true">
                  ${'<span class="mfa-code-cell"></span>'.repeat(codeLength)}
                </span>
                <input id="mfa-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"
                  pattern="[0-9]{6}" maxlength="${codeLength}" aria-describedby="mfa-error"
                  title="Enter the six digits shown in your authenticator app" required>
              </div>
            </div>
            <button class="primary-button" type="submit">Verify and continue</button>
          </form>
        </div>
        <p id="mfa-error" class="form-error" role="alert" hidden></p>
        <p class="login-help">Lost access to your authenticator?<span>Contact your portal administrator.</span></p>
        <div class="mfa-footer">
          <button id="sign-out" class="text-button" type="button">Sign out</button>
          <p id="sign-out-error" class="form-error" role="alert" hidden></p>
        </div>
      </div></section>
    </main>`;

  const codePanel = root.querySelector('#mfa-code-panel');
  const codeInput = root.querySelector('#mfa-code');
  const codeCells = [...root.querySelectorAll('.mfa-code-cell')];
  const device = root.querySelector('#mfa-factor');
  const form = root.querySelector('#mfa-verify-form');
  const start = root.querySelector('#mfa-enroll');
  const error = root.querySelector('#mfa-error');
  let enrolledId;
  for (const [index, factor] of factors.entries()) {
    device.add(new Option(factor.name || `Authenticator ${index + 1}`, factor.id));
  }

  function syncCodeCells() {
    const current = Math.min(codeInput.selectionStart ?? codeInput.value.length, codeLength - 1);
    codeCells.forEach((cell, index) => {
      cell.textContent = codeInput.value[index] ?? '';
      cell.toggleAttribute('data-current', index === current);
    });
  }

  codeInput.addEventListener('input', () => {
    const digits = codeInput.value.replace(/[^0-9]/g, '').slice(0, codeLength);
    if (digits !== codeInput.value) codeInput.value = digits;
    syncCodeCells();
  });
  for (const event of ['focus', 'click', 'select', 'keyup']) {
    codeInput.addEventListener(event, syncCodeCells);
  }
  codeInput.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    const digits = text.replace(/[\s-]/g, '');
    if (digits === text || digits.length !== codeLength || /[^0-9]/.test(digits)) return;
    event.preventDefault();
    codeInput.value = digits;
    syncCodeCells();
  });

  function showError(failure) {
    if (failure.status === 401) {
      onExpired();
      return;
    }
    error.textContent = failure.message;
    error.hidden = false;
  }

  start.addEventListener('click', async () => {
    start.disabled = true;
    error.hidden = true;
    try {
      const enrollment = await api('mfa-enroll', { method:'POST',body:'{}' });
      if (!start.isConnected) return;
      if (!enrollment.factorId || !enrollment.qrImage?.startsWith('data:image/svg+xml;base64,')) {
        throw new Error('Authenticator setup could not be completed. Try again.');
      }
      enrolledId = enrollment.factorId;
      root.querySelector('#mfa-qr').src = enrollment.qrImage;
      root.querySelector('#mfa-secret').textContent = enrollment.secret;
      root.querySelector('#mfa-setup').hidden = false;
      start.hidden = true;
      codePanel.hidden = false;
      codeInput.focus();
    } catch (failure) {
      showError(failure);
    } finally {
      start.disabled = false;
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    error.hidden = true;
    try {
      const verified = await api('mfa-verify', {
        method:'POST', body:JSON.stringify({ factorId:enrolledId || device.value,code:codeInput.value.trim() })
      });
      if (!form.isConnected) return;
      if (verified.mfaRequired !== false) throw new Error('Two-factor verification is still required.');
      onVerified(verified);
    } catch (failure) {
      showError(failure);
      codeInput.value = '';
      syncCodeCells();
      codeInput.focus();
    } finally {
      button.disabled = false;
    }
  });
}
