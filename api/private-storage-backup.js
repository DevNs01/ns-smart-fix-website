import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import { emitMonitoringEvent, sendMonitoringAlert } from './monitoring.js';

const BACKUP_ROUTE = '/api/private-storage-backup';
const SOURCE_BUCKETS = ['payment-proofs', 'finance-proofs'];
const PAGE_SIZE = 100;
const COPY_CONCURRENCY = 4;
const FILE_SIZE_LIMIT = 5 * 1024 * 1024;
const backupDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

class BackupError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function authorized(request) {
  const secret = process.env.CRON_SECRET;
  const provided = request.headers?.authorization;
  if (!secret || typeof provided !== 'string') return false;
  const expected = Buffer.from('Bearer ' + secret);
  const actual = Buffer.from(provided);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function check(response, code) {
  if (!response.ok) throw new BackupError(code);
  return response;
}

function backupClients(signal, fetchImpl = fetch) {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DEV8_R2_ENDPOINT, DEV8_R2_BUCKET,
    DEV8_R2_ACCESS_KEY_ID, DEV8_R2_SECRET_ACCESS_KEY } = process.env;
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(SUPABASE_URL ?? '') || !SUPABASE_SERVICE_ROLE_KEY ||
      !/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com\/?$/i.test(DEV8_R2_ENDPOINT ?? '') ||
      !/^[a-z0-9-]{3,63}$/.test(DEV8_R2_BUCKET ?? '') || !DEV8_R2_ACCESS_KEY_ID || !DEV8_R2_SECRET_ACCESS_KEY) {
    throw new BackupError('configuration');
  }

  const signing = new AwsClient({
    accessKeyId: DEV8_R2_ACCESS_KEY_ID,
    secretAccessKey: DEV8_R2_SECRET_ACCESS_KEY,
    service: 's3',
    region: 'auto'
  });

  return {
    source(path, options = {}) {
      return fetchImpl(new URL('/storage/v1/' + path, SUPABASE_URL), {
        ...options,
        headers: {
          apikey: SUPABASE_SERVICE_ROLE_KEY,
          Authorization: 'Bearer ' + SUPABASE_SERVICE_ROLE_KEY,
          ...options.headers
        },
        redirect: 'error',
        signal
      });
    },
    async archive(key, options = {}) {
      const path = '/' + DEV8_R2_BUCKET + '/' + encodePath(key);
      const signed = await signing.sign(new URL(path, DEV8_R2_ENDPOINT), {
        ...options,
        redirect: 'error',
        signal
      });
      return fetchImpl(signed);
    }
  };
}

async function sourceInventory(source) {
  const files = [];
  for (const bucket of SOURCE_BUCKETS) {
    const settings = await check(await source('bucket/' + bucket), 'source_bucket').json();
    if (settings.public !== false) throw new BackupError('source_bucket_privacy');

    const prefixes = [''];
    for (const prefix of prefixes) {
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const response = check(await source('object/list/' + bucket, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefix, limit: PAGE_SIZE, offset, sortBy: { column: 'name', order: 'asc' } })
        }), 'source_inventory');
        const rows = await response.json();
        if (!Array.isArray(rows)) throw new BackupError('source_inventory');
        for (const row of rows) {
          if (typeof row.name !== 'string' || !row.name || ['.', '..'].includes(row.name) ||
              /[/\\\u0000-\u001f]/.test(row.name)) throw new BackupError('source_path');
          const path = prefix ? prefix + '/' + row.name : row.name;
          if (row.id === null) {
            prefixes.push(path);
          } else {
            const bytes = row.metadata?.size;
            if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > FILE_SIZE_LIMIT) {
              throw new BackupError('source_object_size');
            }
            files.push({ bucket, path, bytes, updatedAt: row.updated_at ?? null, etag: row.metadata?.eTag ?? null });
          }
        }
        if (rows.length < PAGE_SIZE) break;
      }
    }
  }
  return files;
}

async function readManifest(archive, date) {
  const response = await archive('daily/' + date + '/manifest.json');
  if (response.status === 404) return null;
  const manifest = await check(response, 'manifest_read').json();
  if (manifest.version !== 1 || manifest.date !== date || !Array.isArray(manifest.files)) {
    throw new BackupError('manifest_invalid');
  }
  return { date, objects: manifest.files.length, bytes: manifest.bytes };
}

async function copyFile({ source, archive }, snapshot, file) {
  const original = check(await source('object/authenticated/' + file.bucket + '/' + encodePath(file.path)), 'source_read');
  const bytes = Buffer.from(await original.arrayBuffer());
  if (bytes.length !== file.bytes) throw new BackupError('source_object_changed');
  const digest = sha256(bytes);
  const contentType = original.headers.get('content-type') || 'application/octet-stream';
  const key = snapshot + '/files/' + file.bucket + '/' + file.path;
  check(await archive(key, {
    method: 'PUT',
    headers: { 'Content-Type': contentType, 'If-None-Match': '*' },
    body: bytes
  }), 'archive_write');
  const verified = check(await archive(key), 'archive_read');
  if (sha256(Buffer.from(await verified.arrayBuffer())) !== digest) throw new BackupError('archive_checksum');
  return { bucket: file.bucket, path: file.path, key, bytes: bytes.length, sha256: digest, contentType };
}

export async function makeBackup(clients, date) {
  const { source, archive } = clients;
  const previous = await readManifest(archive, date);
  if (previous) return previous;

  const snapshot = 'daily/' + date + '/' + randomUUID();
  const inventory = await sourceInventory(source);
  const files = [];
  for (let start = 0; start < inventory.length; start += COPY_CONCURRENCY) {
    const batch = inventory.slice(start, start + COPY_CONCURRENCY);
    files.push(...await Promise.all(batch.map(file => copyFile(clients, snapshot, file))));
  }
  if (JSON.stringify(await sourceInventory(source)) !== JSON.stringify(inventory)) {
    throw new BackupError('source_inventory_changed');
  }

  const bytes = files.reduce((total, file) => total + file.bytes, 0);
  const manifest = { version: 1, date, completedAt: new Date().toISOString(), bytes, files };
  const result = await archive('daily/' + date + '/manifest.json', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'If-None-Match': '*' },
    body: JSON.stringify(manifest)
  });
  if (result.ok || result.status === 412) {
    const confirmed = await readManifest(archive, date);
    if (confirmed) return confirmed;
  }
  throw new BackupError('manifest_write');
}

export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).json({ error: 'Method not allowed.' });
  }
  if (!authorized(request)) return response.status(401).json({ error: 'Unauthorized.' });

  const date = backupDate.format(new Date());
  const checkOnly = request.query?.check === '1';
  try {
    const clients = backupClients(AbortSignal.timeout(checkOnly ? 15_000 : 150_000));
    const result = checkOnly ? await readManifest(clients.archive, date) : await makeBackup(clients, date);
    if (!result) throw new BackupError('backup_missing');
    emitMonitoringEvent(checkOnly ? 'storage_backup_current' : 'storage_backup_complete', 'info', {
      route: BACKUP_ROUTE,
      state: 'verified'
    });
    return response.status(200).json({ ok: true, ...result });
  } catch (error) {
    const code = error instanceof BackupError ? error.code : 'request_failed';
    await sendMonitoringAlert({
      category: checkOnly ? 'storage_backup_stale' : 'storage_backup_failed',
      severity: 'critical',
      details: { route: BACKUP_ROUTE, stage: checkOnly ? 'freshness' : 'snapshot', code },
      dedupeKey: 'private-storage-backup-' + date
    });
    return response.status(503).json({ ok: false, code });
  }
}
