const ACTIVITY_INTERVAL_MS = 10_000;
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];

export function monitorPortalIdle(initialMs, { checkSession, recordActivity, lockPortal, onExpired }) {
  let deadline = Date.now() + initialMs;
  let timeout;
  let activityTimer;
  let lastInput;
  let lastSent = -Infinity;
  let sending = false;
  let checking = false;
  let stopped = false;

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    clearTimeout(activityTimer);
    for (const event of ACTIVITY_EVENTS) document.removeEventListener(event, noteActivity);
    document.removeEventListener('visibilitychange', resumed);
    window.removeEventListener('pageshow', resumed);
  }

  function expire(confirmed) {
    stop();
    onExpired(confirmed);
  }

  function scheduleCheck() {
    clearTimeout(timeout);
    timeout = setTimeout(confirmSession, Math.max(0, deadline - Date.now()));
  }

  function syncDeadline(remainingMs) {
    if (!Number.isInteger(remainingMs) || remainingMs <= 0) {
      expire(false);
      return;
    }
    deadline = Math.max(deadline, Date.now() + remainingMs);
    scheduleCheck();
  }

  async function confirmSession() {
    if (stopped || checking) return;
    if (Date.now() < deadline) {
      scheduleCheck();
      return;
    }
    checking = true;
    lockPortal(true);
    try {
      const session = await checkSession();
      if (!stopped) {
        syncDeadline(session.idleRemainingMs);
        if (!stopped) lockPortal(false);
      }
    } catch (error) {
      if (!stopped) expire(error.status === 401);
    } finally {
      checking = false;
    }
  }

  function scheduleActivity() {
    if (stopped || sending || activityTimer !== undefined || lastInput === undefined) return;
    const delay = lastSent + ACTIVITY_INTERVAL_MS - Date.now();
    if (delay > 0) {
      activityTimer = setTimeout(() => {
        activityTimer = undefined;
        void sendActivity();
      }, delay);
    } else {
      void sendActivity();
    }
  }

  async function sendActivity() {
    if (stopped || lastInput === undefined) return;
    const now = Date.now();
    const age = Math.max(0, now - lastInput);
    lastInput = undefined;
    if (age > ACTIVITY_INTERVAL_MS) return;
    lastSent = now;
    sending = true;
    try {
      const result = await recordActivity(age);
      if (!stopped) syncDeadline(result.idleRemainingMs);
    } catch (error) {
      if (!stopped && error.status === 401) expire(true);
    } finally {
      sending = false;
      scheduleActivity();
    }
  }

  function noteActivity(event) {
    if (!event.isTrusted || document.hidden || stopped || checking) return;
    if (Date.now() >= deadline) {
      void confirmSession();
      return;
    }
    lastInput = Date.now();
    scheduleActivity();
  }

  function resumed() {
    if (!document.hidden) void confirmSession();
  }

  for (const event of ACTIVITY_EVENTS) document.addEventListener(event, noteActivity, { passive:true });
  document.addEventListener('visibilitychange', resumed);
  window.addEventListener('pageshow', resumed);
  scheduleCheck();
  return stop;
}
