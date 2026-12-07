import { consumeSharedBudget, emitMonitoringEvent, safePath, sendMonitoringAlert } from './monitoring.js';

const MAX_BODY_BYTES = 4 * 1024;
const CLIENT_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const CLIENT_LIMIT_MAX = 10;
const AUTOMATED_CLIENT = /(?:Googlebot|bingbot|DuckDuckBot|YandexBot|Baiduspider|Applebot|facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|WhatsApp|crawler|spider)/i;
const BROWSER_ERROR_CODES = new Set([
  'Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError',
  'URIError', 'AggregateError', 'DOMException', 'PromiseRejection'
]);
const PUBLIC_PAGES = new Set([
  '/', '/about', '/services', '/products', '/quotation', '/contact', '/faq',
  '/privacy', '/terms', '/warranty', '/support',
  '/electrical-wiring-kuala-lumpur', '/network-cabling-kuala-lumpur',
  '/server-installation-malaysia', '/it-infrastructure-design-malaysia',
  '/it-product-supply-malaysia', '/web-design-kuala-lumpur', '/business-portal', '/tv-bracket-installation-kuala-lumpur',
  '/minor-renovation-kuala-lumpur', '/delivery-installation-malaysia', '/it-troubleshooting-kuala-lumpur'
]);

function authorizedCron(request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret) && request.headers?.authorization === `Bearer ${secret}`;
}

async function clientAllowance(request) {
  const key = String(request.headers?.['x-vercel-forwarded-for']
    || request.headers?.['x-forwarded-for']
    || request.socket?.remoteAddress
    || 'unknown').split(',')[0].trim().slice(0, 80);
  return consumeSharedBudget('monitor-client', key, CLIENT_LIMIT_MAX, CLIENT_LIMIT_WINDOW_MS);
}

export function isAutomatedClient(userAgent) {
  return AUTOMATED_CLIENT.test(String(userAgent || ''));
}

function browserErrorCode(type, value) {
  const code = String(value || '');
  if (BROWSER_ERROR_CODES.has(code)) return code;
  return type;
}

function browserErrorSource(value) {
  const source = String(value || '').split(/[?#]/, 1)[0];
  if (['third_party', 'inline_or_unknown'].includes(source)) return source;
  return /^\/assets\/[\w.-]+\.js$/.test(source) && source.length <= 120
    ? source
    : 'inline_or_unknown';
}

function browserPage(value) {
  const path = safePath(value).replace(/\/$/, '') || '/';
  if (path === '/admin' || path.startsWith('/admin/')) return '/admin';
  if (path === '/ms') return path;
  const publicPath = path.startsWith('/ms/') ? path.slice(3) : path;
  return PUBLIC_PAGES.has(publicPath) ? path : '/other';
}

function boundedInteger(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1_000_000, Math.round(number)));
}

async function checkProduction(fetchImpl = fetch) {
  const started = Date.now();
  try {
    const result = await fetchImpl('https://nssmartfixsolution.com/api/health', {
      headers: { 'User-Agent': 'NS-Smart-Fix-Uptime-Monitor/1.0' },
      signal: AbortSignal.timeout(8000)
    });
    const durationMs = Date.now() - started;
    if (!result.ok) {
      await sendMonitoringAlert({
        category: 'website_uptime_failed',
        severity: 'critical',
        details: { route: '/api/health', status: result.status, durationMs, state: 'down' },
        dedupeKey: 'website-uptime-down'
      }, fetchImpl);
      return { ok: false, status: result.status, durationMs };
    }
    const slowThreshold = Math.max(500, Number(process.env.MONITORING_SLOW_API_MS) || 3000);
    if (durationMs >= slowThreshold) {
      await sendMonitoringAlert({
        category: 'slow_api_response',
        severity: 'warning',
        details: { route: '/api/health', status: result.status, durationMs, state: 'slow' },
        dedupeKey: 'health-slow'
      }, fetchImpl);
    }
    return { ok: true, status: result.status, durationMs };
  } catch {
    const durationMs = Date.now() - started;
    await sendMonitoringAlert({
      category: 'website_uptime_failed',
      severity: 'critical',
      details: { route: '/api/health', durationMs, code: 'network_or_timeout', state: 'down' },
      dedupeKey: 'website-uptime-down'
    }, fetchImpl);
    return { ok: false, status: 0, durationMs };
  }
}

export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  if (request.method === 'GET') {
    if (!authorizedCron(request)) return response.status(401).json({ error: 'Unauthorized.' });
    const result = await checkProduction();
    return response.status(result.ok ? 200 : 503).json(result);
  }
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'GET, POST');
    return response.status(405).json({ error: 'Method not allowed.' });
  }
  if (!String(request.headers?.['content-type'] || '').toLowerCase().includes('application/json')) {
    return response.status(415).json({ error: 'Content type must be application/json.' });
  }
  if (Number(request.headers?.['content-length'] || 0) > MAX_BODY_BYTES) {
    return response.status(413).json({ error: 'Request is too large.' });
  }
  let clientBudget;
  try {
    clientBudget = await clientAllowance(request);
  } catch {
    return response.status(503).json({ error: 'Monitoring protection is temporarily unavailable.' });
  }
  response.setHeader('X-RateLimit-Limit', String(CLIENT_LIMIT_MAX));
  response.setHeader('X-RateLimit-Remaining', String(clientBudget.remaining));
  if (!clientBudget.allowed) {
    response.setHeader('Retry-After', String(clientBudget.retryAfter));
    return response.status(429).json({ error: 'Too many reports.' });
  }

  const body = request.body;
  const allowedTypes = new Set(['javascript_error', 'unhandled_rejection', 'app_load_timeout']);
  if (!body || !allowedTypes.has(body.type)) return response.status(400).json({ error: 'Invalid report.' });
  if (isAutomatedClient(request.headers?.['user-agent'])) {
    return response.status(202).json({ ok: true, ignored: 'automated_client' });
  }
  const code = browserErrorCode(body.type, body.code);
  const source = browserErrorSource(body.source);
  emitMonitoringEvent(body.type, 'warning', {
    route: browserPage(body.page),
    stage: 'browser',
    code,
    source,
    line: boundedInteger(body.line),
    column: boundedInteger(body.column),
    status: 0
  });
  return response.status(202).json({ ok: true });
}
