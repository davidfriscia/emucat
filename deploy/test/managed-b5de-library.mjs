import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { setTimeout } from 'node:timers/promises';

const base = 'http://127.0.0.1:35425/api/v1';
const origin = 'https://app.b5c3.invalid';
const login = await globalThis.fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'owner', password: process.env.ADMIN_PASSWORD }),
});
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';', 1)[0];
const { csrfToken } = await login.json();
async function request(path, method = 'GET', body, expected = 200) {
  const response = await globalThis.fetch(`${base}/browser/software${path}`, {
    method,
    headers: { origin, cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  assert.equal(response.status, expected, text);
  return JSON.parse(text);
}
const file = (name, fill) => {
  const bytes = Buffer.alloc(368_640, fill);
  return {
    name,
    status: 'published',
    label: null,
    base64: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    metadata: {
      originalFilename: name,
      format: 'raw',
      mediaKind: 'floppy',
      geometry: { cylinders: 40, heads: 2, sectorsPerTrack: 9, bytesPerSector: 512 },
    },
  };
};
if (process.argv[2] === 'seed') {
  const level = (name) => ({ name, metadata: {}, status: 'published' });
  const seeded = await request(
    '/import',
    'POST',
    {
      mode: 'commit',
      collection: {
        title: level('Legacy fixture'),
        release: level('1.0'),
        distribution: level('Standard'),
        set: level('Media'),
      },
      images: [file('Old disk.img', 1)],
    },
    201,
  );
  assert.equal(seeded.committed, true);
} else {
  const waitIdle = async () => {
    for (let attempt = 0; attempt < 90; attempt++) {
      const view = await request('/overview');
      assert.equal(view.available, true);
      if (view.scans.every(({ status }) => status !== 'running')) return view;
      await setTimeout(500);
    }
    throw new Error('Scan did not finish');
  };
  await waitIdle();
  const scan = await request('/scans', 'POST', { verify: true }, 202);
  const view = await waitIdle();
  const report = view.scans.find(({ id }) => id === scan.id);
  assert.equal(report.status, 'completed', JSON.stringify(report));
  const { items } = await request('?kind=image&q=Filesystem+fixture');
  assert.deepEqual(
    items.map((item) => item.metadata.originalFilename),
    process.argv[2] === 'verify' ? ['Disk 1.img'] : ['Disk 1.img', 'Disk 2.img'],
  );
  assert.equal(items[0].location.availability, 'available');
  assert.equal(items[0].asset.sha256, file('Disk 1.img', 0).sha256);
  if (process.argv[2] === 'verify') {
    const {
      items: [set],
    } = await request('?kind=set&q=Installation+Disks');
    const upload = await request(
      '/import',
      'POST',
      {
        mode: 'commit',
        setId: set.id,
        revision: set.revision,
        images: [file('Disk 2.img', 2)],
      },
      201,
    );
    assert.equal(upload.committed, true);
  }
}
