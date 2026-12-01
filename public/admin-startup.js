(() => {
  const retryParameter = '_portal_retry';
  let startupFailed = false;

  function showRetryLink() {
    const message = document.getElementById('admin-startup-message');
    const link = document.getElementById('admin-startup-retry');
    if (!message || !link) return;

    const retryUrl = new URL(window.location.href);
    retryUrl.searchParams.delete(retryParameter);
    message.textContent = 'The staff portal could not load.';
    link.href = retryUrl.href;
    link.hidden = false;
  }

  // A capture listener also sees failures fetching external resources before
  // the portal module runs. Only handle the entry page's head assets here.
  window.addEventListener('error', event => {
    const asset = event.target;
    if (startupFailed || asset?.parentNode !== document.head) return;
    const entryModule = asset.tagName === 'SCRIPT' && asset.type === 'module';
    const stylesheet = asset.tagName === 'LINK' && asset.rel === 'stylesheet';
    if (!entryModule && !stylesheet) return;

    startupFailed = true;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(retryParameter)) {
      url.searchParams.set(retryParameter, String(Date.now()));
      window.location.replace(url.href);
      return;
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', showRetryLink, { once: true });
    } else {
      showRetryLink();
    }
  }, true);

  document.addEventListener('DOMContentLoaded', () => {
    if (startupFailed) return;
    const url = new URL(window.location.href);
    if (url.searchParams.has(retryParameter)) {
      url.searchParams.delete(retryParameter);
      window.history.replaceState(window.history.state, '', url.href);
    }
  }, { once: true });
})();
