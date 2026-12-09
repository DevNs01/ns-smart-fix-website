import { dedupeIntegration, globalHandlersIntegration, init } from '@sentry/browser';

const errorTypes = new Set([
  'Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError',
  'TypeError', 'URIError', 'AggregateError', 'DOMException'
]);
const environments = new Set(['development', 'preview', 'production']);
const staffScriptPath = /^\/(?:admin-startup\.js|support\.js|src\/admin(?:-[a-z-]+)?\.js|static\/(?:admin|support)-[a-z0-9_-]+\.js)$/i;
const releaseIdentifier = /^[a-z0-9._-]{1,100}$/i;

function safeStaffFrame(frame, origin) {
  if (typeof frame.filename !== 'string') return null;
  let url;
  try {
    url = new URL(frame.filename, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || !staffScriptPath.test(url.pathname)) return null;

  const filename = `${origin}${url.pathname}`;
  const safeFrame = { filename, abs_path: filename, in_app: true };
  if (Number.isSafeInteger(frame.lineno) && frame.lineno > 0) safeFrame.lineno = frame.lineno;
  if (Number.isSafeInteger(frame.colno) && frame.colno >= 0) safeFrame.colno = frame.colno;
  return safeFrame;
}

export function sanitizeStaffErrorEvent(event, origin) {
  const exception = event.exception?.values?.at(-1);
  const frames = (exception?.stacktrace?.frames ?? [])
    .map(frame => safeStaffFrame(frame, origin))
    .filter(Boolean)
    .slice(-12);
  if (!frames.length) return null;

  // Build a new payload so SDK additions or raw exception data can't pass through.
  const safeEvent = {
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: 'javascript',
    level: 'error',
    exception: {
      values: [{
        type: errorTypes.has(exception.type) ? exception.type : 'Error',
        value: 'Unexpected staff portal error',
        stacktrace: { frames }
      }]
    }
  };
  if (environments.has(event.environment)) safeEvent.environment = event.environment;
  if (releaseIdentifier.test(event.release ?? '')) safeEvent.release = event.release;
  return safeEvent;
}

export function initializeStaffErrorTracking({ dsn, environment, release, origin }) {
  if (!dsn) return;
  try {
    const destination = new URL(dsn);
    if (destination.protocol !== 'https:' || destination.port || destination.password ||
        !/^o[0-9]+\.ingest(?:\.[a-z0-9-]+)?\.sentry\.io$/.test(destination.hostname)) return;

    init({
      dsn,
      environment,
      release,
      defaultIntegrations: false,
      integrations: [globalHandlersIntegration(), dedupeIntegration()],
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
      tracePropagationTargets: [],
      sendClientReports: false,
      transportOptions: { fetchOptions: { credentials: 'omit', referrerPolicy: 'no-referrer' } },
      beforeSend: event => sanitizeStaffErrorEvent(event, origin)
    });
  } catch {
    // Monitoring setup must never block staff sign-in.
  }
}
