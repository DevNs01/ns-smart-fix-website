export function renderStaffMfa(root, auth, { api, onVerified, onExpired }) {
  const factors = Array.isArray(auth.factors) ? auth.factors : [];
  const needsSetup = factors.length === 0;
  root.innerHTML = `
    <main class="login-page">
      <section class="login-brand" aria-label="NS Smart Fix Solution staff portal">
        <a href="/" class="brand-link" aria-label="Return to NS Smart Fix Solution website">
          <img src="/assets/ns-smart-fix-logo-transparent.png" alt="NS Smart Fix Solution">
        </a>
        <div><h1>Two-factor authentication</h1><p>Use an authenticator app to protect your staff account.</p></div>
      </section>
      <section class="login-panel"><div class="login-card">
        <h2>${needsSetup ? 'Set up your authenticator' : 'Enter your authenticator code'}</h2>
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
              <input id="mfa-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
            </div>
            <button class="primary-button" type="submit">Verify and continue</button>
          </form>
        </div>
        <p id="mfa-error" class="form-error" role="alert" hidden></p>
        <p class="login-help">If you lost access to your authenticator, contact your portal administrator.</p>
        <button id="sign-out" class="text-button" type="button">Sign out</button>
        <p id="sign-out-error" class="form-error" role="alert" hidden></p>
      </div></section>
    </main>`;

  const codePanel = root.querySelector('#mfa-code-panel');
  const codeInput = root.querySelector('#mfa-code');
  const device = root.querySelector('#mfa-factor');
  const form = root.querySelector('#mfa-verify-form');
  const start = root.querySelector('#mfa-enroll');
  const error = root.querySelector('#mfa-error');
  let enrolledId;
  for (const [index, factor] of factors.entries()) {
    device.add(new Option(factor.name || `Authenticator ${index + 1}`, factor.id));
  }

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
      codeInput.focus();
    } finally {
      button.disabled = false;
    }
  });
}
