import { createHash } from 'node:crypto';
import {
  consumeSharedBudget, emitMonitoringEvent, sendMonitoringAlert
} from './monitoring.js';

const MAX_BODY_BYTES = 24 * 1024;
const RECIPIENT = process.env.QUOTATION_TO_EMAIL || 'admin@nssmartfixsolution.com';
const SENDER = process.env.QUOTATION_FROM_EMAIL || 'NS Smart Fix Website <website@nssmartfixsolution.com>';
const WEBSITE_URL = 'https://nssmartfixsolution.com';
const LOGO_URL = `${WEBSITE_URL}/assets/ns-smart-fix-logo-transparent.png`;
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 5;
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const ACK_WINDOW_MS = 24 * 60 * 60 * 1000;
const SERVICE_LABELS = {
  electrical: 'Electrical Wiring', network: 'Network Cabling', server: 'Server Setup',
  product: 'IT Product Supply', webdesign: 'Web Design & Development', 'business-portal': 'Business Portal',
  tv: 'TV Bracket Installation', renovation: 'Minor Renovation',
  delivery: 'Delivery', troubleshoot: 'Troubleshooting'
};

function clean(value, max = 500) {
  return String(value || '').trim().replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, max);
}

function escapeHtml(value) {
  return clean(value, 3000).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');
}

function isEmail(value) {
  return !value || (value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
}

function isPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15;
}

function makeReference() {
  const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  return `NSQ-${stamp}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
}

function clientIp(request) {
  const forwarded = String(
    request.headers?.['x-vercel-forwarded-for'] || request.headers?.['x-forwarded-for'] || ''
  ).split(',')[0].trim();
  return forwarded || String(request.headers?.['x-real-ip'] || request.socket?.remoteAddress || 'unknown').slice(0, 80);
}

function duplicateFingerprint(input, ip) {
  const normalized = [
    clean(ip, 80).toLowerCase(),
    clean(input.fullName, 100).toLowerCase(),
    clean(input.phone, 24).replace(/\D/g, ''),
    clean(input.email, 254).toLowerCase(),
    [...(input.services || [])].sort().join(','),
    clean(input.description, 2000).toLowerCase().replace(/\s+/g, ' ')
  ].join('|');
  return createHash('sha256').update(normalized).digest('hex');
}

export async function checkRateLimit(ip, fetchImpl = fetch) {
  return consumeSharedBudget(
    'quotation-client', clean(ip, 80) || 'unknown',
    RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW_MS, fetchImpl
  );
}

export async function checkDuplicate(input, ip, fetchImpl = fetch) {
  const budget = await consumeSharedBudget(
    'quotation-duplicate', duplicateFingerprint(input, ip),
    1, DUPLICATE_WINDOW_MS, fetchImpl
  );
  return !budget.allowed;
}

async function storeQuotationRequest(input, reference) {
  const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  if (!url || !key) return false;
  const result = await fetch(`${url}/rest/v1/quotation_requests`, {
    method: 'POST',
    headers: { apikey:key, Authorization:`Bearer ${key}`, 'Content-Type':'application/json', Prefer:'return=minimal' },
    body: JSON.stringify({
      public_reference:reference, status:'new', customer_name:clean(input.fullName,100),
      company_name:clean(input.company,120)||null, phone:clean(input.phone,24), email:clean(input.email,254)||null,
      customer_type:clean(input.customerType,60)||null, services:(input.services||[]).map(key=>SERVICE_LABELS[key]),
      project_location:clean(input.location,250)||null, preferred_visit_date:clean(input.visitDate,20)||null,
      preferred_contact_method:clean(input.contactMethod,40)||null, budget_range:clean(input.budget,80)||null,
      urgency:clean(input.urgency,50)||null, description:clean(input.description,2000)||null,
      selected_file_names:(input.files||[]).map(name=>clean(name,120)), consented_at:new Date().toISOString(), source:'website'
    })
  });
  return result.ok;
}

export function resetProtectionStores() {
  // Shared production state is intentionally not process-local. Tests use an
  // isolated fake Supabase store instead of resetting module-level Maps.
}

export async function verifyTurnstile(token, ip, fetchImpl = fetch) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return process.env.NODE_ENV !== 'production';
  const body = new URLSearchParams({
    secret,
    response: clean(token, 2048),
    remoteip: clean(ip, 80),
    idempotency_key: crypto.randomUUID()
  });
  try {
    const result = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    if (!result.ok) return false;
    const verification = await result.json();
    return verification.success === true;
  } catch {
    return false;
  }
}

export function validatePayload(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Invalid request.';
  const fullName = clean(input.fullName, 100);
  const email = clean(input.email, 254);
  if (fullName.length < 2 || !/^[\p{L}\p{M} .'-]+$/u.test(fullName)) return 'A valid full name is required.';
  if (!isPhone(input.phone)) return 'A valid phone number is required.';
  if (!isEmail(email)) return 'The email address is invalid.';
  if (String(input.company || '').length > 120 || String(input.location || '').length > 250 || String(input.description || '').length > 2000) {
    return 'One or more fields exceed the allowed length.';
  }
  if (input.agree !== true) return 'Privacy consent is required.';
  if (input.services && (!Array.isArray(input.services) || input.services.some(key => !SERVICE_LABELS[key]))) return 'An invalid service was selected.';
  if (input.files && (!Array.isArray(input.files) || input.files.length > 5)) return 'An invalid file list was submitted.';
  if (input.files?.some(name => clean(name, 120) !== String(name || '').trim() || !/\.(?:jpe?g|png|webp|pdf)$/i.test(name))) return 'An invalid file name was submitted.';
  if (input.language && !['en', 'bm'].includes(input.language)) return 'An invalid language was selected.';
  if (input.visitDate) {
    const visitDate = new Date(`${clean(input.visitDate, 20)}T00:00:00+08:00`);
    const today = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }) + 'T00:00:00+08:00');
    if (Number.isNaN(visitDate.getTime()) || visitDate < today) return 'The preferred visit date is invalid.';
  }
  if (!clean(input.turnstileToken, 2048)) return 'Security verification is required.';
  return '';
}

function row(label, value) {
  return `<tr><th style="padding:10px 12px;text-align:left;vertical-align:top;background:#F5F7FA;border:1px solid #DDE5EE;width:190px;color:#0B1F33;">${escapeHtml(label)}</th><td style="padding:10px 12px;border:1px solid #DDE5EE;color:#374151;">${escapeHtml(value || 'Not provided')}</td></tr>`;
}

function emailHeader(eyebrow, title) {
  return `<div style="background:#0B1F33;padding:24px;border-radius:14px 14px 0 0;">
<table role="presentation" style="width:100%;border-collapse:collapse;"><tr>
<td style="width:112px;padding:0 18px 0 0;vertical-align:middle;">
<div style="background:#FFFFFF;border-radius:10px;padding:8px;text-align:center;">
<img src="${LOGO_URL}" width="96" alt="NS Smart Fix Solution" style="display:block;width:96px;max-width:100%;height:auto;margin:0 auto;border:0;">
</div></td>
<td style="vertical-align:middle;">
<div style="color:#F59E0B;font-size:13px;font-weight:700;letter-spacing:.08em;">${escapeHtml(eyebrow)}</div>
<h1 style="margin:8px 0 0;color:#FFFFFF;font-size:24px;line-height:1.25;">${escapeHtml(title)}</h1>
</td></tr></table></div>`;
}

export function buildEmail(input, reference) {
  const services = (input.services || []).map(key => SERVICE_LABELS[key]).join(', ');
  const files = (input.files || []).map(name => clean(name, 120)).join(', ');
  const received = new Intl.DateTimeFormat('en-MY', {
    dateStyle: 'full', timeStyle: 'medium', timeZone: 'Asia/Kuala_Lumpur'
  }).format(new Date());
  const details = [
    ['Reference', reference], ['Received', received], ['Full Name', clean(input.fullName, 100)],
    ['Company', clean(input.company, 120)], ['Phone', clean(input.phone, 24)],
    ['Email', clean(input.email, 254)], ['Customer Type', clean(input.customerType, 60)],
    ['Services Required', services], ['Project Location', clean(input.location, 250)],
    ['Preferred Site Visit', clean(input.visitDate, 20)], ['Preferred Contact Method', clean(input.contactMethod, 40)],
    ['Budget Range', clean(input.budget, 80)], ['Urgency', clean(input.urgency, 50)],
    ['Selected File Names', files]
  ];
  const plain = [
    'NEW QUOTATION REQUEST', '', ...details.map(([label, value]) => `${label}: ${value || 'Not provided'}`),
    '', 'Description:', clean(input.description, 2000) || 'Not provided', '',
    'Note: Selected files are not attached to this email. Ask the customer to send them through WhatsApp if required.'
  ].join('\n');
  const html = `<!doctype html>
<html><body style="margin:0;background:#F5F7FA;font-family:Arial,sans-serif;color:#1F2937;">
<div style="max-width:720px;margin:0 auto;padding:28px 16px;">
${emailHeader('NS SMART FIX SOLUTION', 'New Quotation Request')}
<div style="background:#FFFFFF;padding:24px;border:1px solid #DDE5EE;border-top:0;border-radius:0 0 14px 14px;">
<table style="width:100%;border-collapse:collapse;font-size:14px;">${details.map(([label, value]) => row(label, value)).join('')}</table>
<h2 style="font-size:16px;color:#0B1F33;margin:24px 0 8px;">Description of Requirement</h2>
<div style="white-space:pre-wrap;background:#F8FAFC;border:1px solid #DDE5EE;border-radius:8px;padding:14px;font-size:14px;line-height:1.6;">${escapeHtml(input.description || 'Not provided')}</div>
<p style="margin:20px 0 0;color:#64748B;font-size:12px;line-height:1.5;">Selected files are not attached automatically. If required, ask the customer to send them through WhatsApp.</p>
</div></div></body></html>`;
  return { html, plain };
}

export function buildCustomerEmail(language, reference) {
  const isBm = language === 'bm';
  const copy = isBm
    ? {
        subject: `[${reference}] Pengesahan Permohonan Sebut Harga`,
        title: 'Permohonan Sebut Harga Diterima',
        label: 'Nombor rujukan',
        response: 'Pasukan kami akan menyemak permohonan dalam tempoh satu hari bekerja.',
        ignore: 'Jika anda tidak menghantar permohonan ini, abaikan e-mel ini.',
        website: 'Layari Laman Web Kami'
      }
    : {
        subject: `[${reference}] Quotation Request Confirmation`,
        title: 'Quotation Request Received',
        label: 'Reference number',
        response: 'Our team will review the request within one business day.',
        ignore: 'If you did not submit this request, you can ignore this email.',
        website: 'Visit Our Website'
      };
  const plain = [copy.title, `${copy.label}: ${reference}`, copy.response, copy.ignore, WEBSITE_URL].join('\n\n');
  const html = `<!doctype html>
<html lang="${isBm ? 'ms' : 'en'}"><body style="margin:0;background:#F5F7FA;font-family:Arial,sans-serif;color:#1F2937;">
<div style="max-width:720px;margin:0 auto;padding:28px 16px;">
${emailHeader('NS SMART FIX SOLUTION', copy.title)}
<div style="background:#FFFFFF;padding:24px;border:1px solid #DDE5EE;border-top:0;border-radius:0 0 14px 14px;">
<p><strong>${copy.label}:</strong> ${escapeHtml(reference)}</p>
<p>${copy.response}</p>
<p>${copy.ignore}</p>
<p><a href="${WEBSITE_URL}">${copy.website}</a></p>
</div></div></body></html>`;
  return { html, plain, subject:copy.subject };
}

async function acknowledgementAllowed(email) {
  try {
    const recipient = await consumeSharedBudget('quotation-ack-recipient', email.toLowerCase(), 3, ACK_WINDOW_MS);
    if (!recipient.allowed) return false;
    const total = await consumeSharedBudget('quotation-ack-total', 'website', 30, ACK_WINDOW_MS);
    return total.allowed;
  } catch {
    emitMonitoringEvent('email_delivery_failed', 'warning', {
      route: '/api/quotation', stage: 'customer_acknowledgement', code: 'budget_unavailable'
    });
    return false;
  }
}

export default async function handler(request, response) {
  const startedAt = Date.now();
  const monitorSlowResponse = async status => {
    const durationMs = Date.now() - startedAt;
    const threshold = Math.max(500, Number(process.env.MONITORING_SLOW_API_MS) || 3000);
    if (durationMs >= threshold) {
      await sendMonitoringAlert({
        category: 'slow_api_response',
        severity: 'warning',
        details: { route: '/api/quotation', stage: 'submission', status, durationMs },
        dedupeKey: `quotation-slow:${status}`
      });
    }
  };
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return response.status(405).json({ error: 'Method not allowed.' });
  }
  const contentType = String(request.headers?.['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) return response.status(415).json({ error: 'Content type must be application/json.' });
  if (!process.env.RESEND_API_KEY) return response.status(503).json({ error: 'Email service is not configured.' });
  if (Number(request.headers['content-length'] || 0) > MAX_BODY_BYTES) return response.status(413).json({ error: 'Request is too large.' });
  response.setHeader('Cache-Control', 'no-store');
  const ip = clientIp(request);
  let rateLimit;
  try {
    rateLimit = await checkRateLimit(ip);
  } catch {
    emitMonitoringEvent('quotation_rate_limit_failed', 'critical', {
      route: '/api/quotation', stage: 'shared_rate_limit', status: 503
    });
    return response.status(503).json({ error: 'Security service is temporarily unavailable. Please try again.' });
  }
  response.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  response.setHeader('X-RateLimit-Remaining', String(rateLimit.remaining));
  if (!rateLimit.allowed) {
    response.setHeader('Retry-After', String(rateLimit.retryAfter));
    return response.status(429).json({ error: 'Too many requests. Please wait before trying again.' });
  }
  const payload = request.body;
  const validationError = validatePayload(payload);
  if (validationError) return response.status(400).json({ error: validationError });
  if (!await verifyTurnstile(payload.turnstileToken, ip)) {
    return response.status(403).json({ error: 'Security verification failed. Please try again.' });
  }
  let duplicate;
  try {
    duplicate = await checkDuplicate(payload, ip);
  } catch {
    emitMonitoringEvent('quotation_rate_limit_failed', 'critical', {
      route: '/api/quotation', stage: 'shared_duplicate_limit', status: 503
    });
    return response.status(503).json({ error: 'Security service is temporarily unavailable. Please try again.' });
  }
  if (duplicate) {
    return response.status(409).json({ error: 'This request was already submitted. Please wait before sending it again.' });
  }

  const reference = makeReference();
  const email = buildEmail(payload, reference);
  const replyTo = clean(payload.email, 254);
  let resendResponse;
  try {
    resendResponse = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: SENDER, to: [RECIPIENT],
        subject: `[${reference}] Quotation Request — ${clean(payload.fullName, 100)}`,
        html: email.html, text: email.plain, ...(replyTo ? { reply_to: replyTo } : {})
      })
    });
  } catch {
    await sendMonitoringAlert({
      category: 'quotation_submission_failed',
      severity: 'critical',
      details: { route: '/api/quotation', stage: 'admin_email', status: 502, code: 'network_error' },
      dedupeKey: 'quotation-admin-email-network'
    });
    return response.status(502).json({ error: 'Email delivery could not be confirmed. Please wait before trying again.' });
  }
  if (!resendResponse.ok) {
    await sendMonitoringAlert({
      category: 'email_delivery_failed',
      severity: 'critical',
      details: { route: '/api/quotation', stage: 'admin_email', status: resendResponse.status },
      dedupeKey: `quotation-admin-email:${resendResponse.status}`
    });
    return response.status(502).json({ error: 'Email delivery failed. Please wait before trying again.' });
  }
  try {
    const stored = await storeQuotationRequest(payload, reference);
    if (!stored && process.env.SUPABASE_SERVICE_ROLE_KEY) await sendMonitoringAlert({ category:'quotation_submission_failed', severity:'warning', details:{route:'/api/quotation',stage:'database_storage',status:502}, dedupeKey:'quotation-storage' });
  } catch {
    await sendMonitoringAlert({ category:'quotation_submission_failed', severity:'warning', details:{route:'/api/quotation',stage:'database_storage',code:'network_error'}, dedupeKey:'quotation-storage-network' });
  }
  let acknowledgementSent = false;
  if (replyTo && await acknowledgementAllowed(replyTo)) {
    const customerEmail = buildCustomerEmail(payload.language, reference);
    try {
      const acknowledgementResponse = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from:SENDER, to:[replyTo], reply_to:RECIPIENT,
          subject:customerEmail.subject, html:customerEmail.html, text:customerEmail.plain
        })
      });
      acknowledgementSent = acknowledgementResponse.ok;
      if (!acknowledgementResponse.ok) {
        emitMonitoringEvent('email_delivery_failed', 'warning', {
          route: '/api/quotation', stage: 'customer_acknowledgement', status: acknowledgementResponse.status
        });
      }
    } catch {
      emitMonitoringEvent('email_delivery_failed', 'warning', {
        route: '/api/quotation', stage: 'customer_acknowledgement', code: 'network_error'
      });
    }
  }
  emitMonitoringEvent('quotation_submission_completed', 'info', {
    route: '/api/quotation',
    stage: 'submission',
    status: 200,
    durationMs: Date.now() - startedAt
  });
  await monitorSlowResponse(200);
  return response.status(200).json({ ok:true, reference, acknowledgementSent });
}
