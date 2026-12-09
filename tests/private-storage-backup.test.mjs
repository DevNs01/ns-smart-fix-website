import assert from 'node:assert/strict';
import test from 'node:test';
import backupHandler, { makeBackup } from '../api/private-storage-backup.js';

function fixture({ corruptArchive = false } = {}) {
  const snapshots = new Map();
  const objects = new Map([
    ['payment-proofs/2026/invoice +1.pdf', Buffer.from('synthetic invoice')],
    ['finance-proofs/receipt.pdf', Buffer.from('synthetic receipt')]
  ]);
  return {
    snapshots,
    async source(path, options) {
      if (path.startsWith('bucket/')) return Response.json({ public: false });
      if (path.startsWith('object/list/')) {
        const bucket = path.split('/').at(-1);
        const { prefix } = JSON.parse(options.body);
        if (bucket === 'payment-proofs' && !prefix) return Response.json([{ id: null, name: '2026' }]);
        const entry = [...objects].find(([key]) => key.startsWith(bucket + '/'));
        return Response.json([{ id: 'file', name: entry[0].split('/').at(-1), metadata: { size: entry[1].length } }]);
      }
      const content = objects.get(decodeURIComponent(path.slice('object/authenticated/'.length)));
      return content ? new Response(content, { headers: { 'content-type': 'application/pdf' } }) : new Response(null, { status: 404 });
    },
    async archive(key, options) {
      if (options?.method === 'PUT') {
        if (snapshots.has(key)) return new Response(null, { status: 412 });
        snapshots.set(key, options.body);
        return new Response(null, { status: 200 });
      }
      if (!snapshots.has(key)) return new Response(null, { status: 404 });
      const body = corruptArchive && key.includes('/files/') ? Buffer.from('bad copy') : snapshots.get(key);
      return new Response(body);
    }
  };
}

test('a daily snapshot includes both private buckets and is safe to run twice', async () => {
  const clients = fixture();
  const date = '2026-12-09';
  const summary = await makeBackup(clients, date);
  assert.deepEqual(summary, { date, objects: 2, bytes: 34 });
  const manifest = JSON.parse(clients.snapshots.get('daily/' + date + '/manifest.json'));
  assert.deepEqual(manifest.files.map(file => [file.bucket, file.path]), [
    ['payment-proofs', '2026/invoice +1.pdf'], ['finance-proofs', 'receipt.pdf']
  ]);
  assert.ok(manifest.files.every(file => /^[0-9a-f]{64}$/.test(file.sha256)));
  assert.deepEqual(await makeBackup(clients, date), summary);
  assert.equal(clients.snapshots.size, 3);
});

test('a checksum failure leaves no successful daily manifest', async () => {
  const clients = fixture({ corruptArchive: true });
  await assert.rejects(makeBackup(clients, '2026-12-09'), { message: 'archive_checksum' });
  assert.equal(clients.snapshots.has('daily/2026-12-09/manifest.json'), false);
});

test('the backup route rejects an unauthenticated request before using storage', async () => {
  const reply = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(body) { return body; }
  };
  await backupHandler({ method: 'GET', headers: {} }, reply);
  assert.equal(reply.code, 401);
});
