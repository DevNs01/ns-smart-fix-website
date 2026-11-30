let turnstileLoader;

function loadTurnstile() {
  if (!turnstileLoader) {
    turnstileLoader = (async () => {
      const response = await fetch('/api/security-config', { headers:{ Accept:'application/json' } });
      if (!response.ok) throw new Error('Security verification is unavailable.');
      const { siteKey } = await response.json();
      if (typeof siteKey !== 'string' || !siteKey) throw new Error('Security verification is unavailable.');
      if (!window.turnstile) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
          script.async = true;
          script.onload = resolve;
          script.onerror = () => {
            script.remove();
            reject(new Error('Security verification is unavailable.'));
          };
          document.head.appendChild(script);
        });
      }
      return { siteKey, turnstile:window.turnstile };
    })().catch(error => {
      turnstileLoader = undefined;
      throw error;
    });
  }
  return turnstileLoader;
}

export function mountPortalCaptcha(form, action) {
  const container = form.querySelector('[data-auth-captcha]');
  const status = form.querySelector('[data-auth-captcha-status]');
  let token = '';
  let turnstile;
  let widget;
  let loading = false;
  let disposed = false;

  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  async function initialize() {
    if (loading || disposed || widget !== undefined) return;
    loading = true;
    showStatus('');
    try {
      const config = await loadTurnstile();
      if (disposed || !container.isConnected) return;
      turnstile = config.turnstile;
      widget = turnstile.render(container, {
        sitekey:config.siteKey,
        action,
        theme:'light',
        size:container.clientWidth < 300 ? 'compact' : 'flexible',
        'response-field':false,
        callback(value) {
          token = value;
          showStatus('');
        },
        'expired-callback'() { token = ''; },
        'timeout-callback'() { token = ''; },
        'error-callback'() {
          token = '';
          showStatus('Security verification failed. Please try again.');
        }
      });
    } catch {
      if (!disposed) showStatus('Security verification could not load. Try again or refresh the page.');
    } finally {
      loading = false;
    }
  }

  void initialize();
  return {
    takeToken() {
      const value = token;
      token = '';
      if (!value) void initialize();
      return value;
    },
    reset() {
      token = '';
      if (!disposed && widget !== undefined) turnstile.reset(widget);
    },
    dispose() {
      disposed = true;
      token = '';
      if (widget !== undefined) turnstile.remove(widget);
    }
  };
}
