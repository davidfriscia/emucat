import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  authenticatedSessionSchema,
  browserCatalogResponseSchema,
  browserVmDetailSchema,
  catalogVmDetailSchema,
  publicCatalogResponseSchema,
  publicVmDetailSchema,
  unifiedCatalogResponseSchema,
} from '@emucat/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registeredVmKeys } from '../src/agents/repository.js';
import { loadConfig } from '../src/config.js';
import {
  insertMedia,
  insertVm,
  startBrowserApp,
  TestClient,
  type BrowserTestContext,
} from './browser-app.js';
import {
  BROWSER_FIXTURE_DESCRIPTION,
  BROWSER_FIXTURE_NAME,
  seedBrowserVm,
} from './browser-vm-fixture.js';

const BROWSER_PATH = `/browser/vms/pcjs/${encodeURIComponent(BROWSER_FIXTURE_NAME)}`;
const PUBLIC_PATH = '/catalog/vms';
const ENGINES = ['86box', 'qemu', 'virtualbox'];

let context: BrowserTestContext;
let disabledApp: FastifyInstance;
let anonymous: TestClient;
let owner: TestClient;
let other: TestClient;
let admin: TestClient;
let ownerId: string;

beforeAll(async () => {
  context = await startBrowserApp({ browserEmulationEnabled: true });
  disabledApp = await context.buildAnother({ browserEmulationEnabled: false });
  anonymous = new TestClient(context.app);
  admin = new TestClient(context.app);
  expect((await admin.setup()).statusCode).toBe(201);
  async function loginUser(username: string) {
    const id = randomUUID();
    const password = randomUUID();
    const hash = await context.dependencies.passwords.hash(password);
    await context.pool.execute(
      'INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, ?, ?, ?, ?)',
      [id, username, username, 'user', hash],
    );
    const client = new TestClient(context.app);
    const response = await client.login(username, password);
    expect(response.statusCode).toBe(200);
    return { client, id: authenticatedSessionSchema.parse(response.json()).user.id };
  }
  ({ client: owner, id: ownerId } = await loginUser('b1-owner'));
  ({ client: other } = await loginUser('b1-other'));
  await seedBrowserVm(context.pool, ownerId);
  for (const emulatorType of ENGINES) {
    await insertVm(context.pool, { emulatorType, vmName: 'Reference', visibility: 'public' });
  }
});

afterAll(async () => {
  await disabledApp?.close();
  await context?.close();
});

describe('B1 private catalog', () => {
  it('defaults off and does not discover stored browser rows when disabled', async () => {
    expect(loadConfig({ DB_PASSWORD: 'fixture' }).browserEmulationEnabled).toBe(false);
    expect(
      loadConfig({ DB_PASSWORD: 'fixture', BROWSER_EMULATION_ENABLED: 'true' })
        .browserEmulationEnabled,
    ).toBe(true);
    const disabled = new TestClient(disabledApp);
    disabled.cookie = owner.cookie;
    for (const path of ['/browser/vms', BROWSER_PATH, `${PUBLIC_PATH}?view=unified`]) {
      expect((await disabled.get(path)).statusCode).toBe(404);
    }
    expect((await disabled.get('/auth/session')).json()).not.toHaveProperty(
      'browserEmulationEnabled',
    );
    const legacy = await disabled.get(PUBLIC_PATH);
    expect(publicCatalogResponseSchema.parse(legacy.json()).items).toHaveLength(3);
    expect(
      await registeredVmKeys(context.pool, [
        { emulatorType: 'qemu', vmName: BROWSER_FIXTURE_NAME },
        { emulatorType: 'qemu', vmName: 'reference' },
      ]),
    ).toEqual(new Set(['qemu/reference']));
  });

  it('only returns private metadata to the signed-in owner, with no-store and case-insensitive lookup', async () => {
    const list = await owner.get('/browser/vms?q=synthetic&pageSize=1');
    expect(list.statusCode).toBe(200);
    expect(list.headers['cache-control']).toBe('no-store');
    expect(browserCatalogResponseSchema.parse(list.json())).toMatchObject({
      items: [
        {
          vmName: BROWSER_FIXTURE_NAME,
          executionModel: 'browser',
          visibility: 'private',
          mainImage: null,
        },
      ],
      pagination: { total: 1 },
    });
    const detail = await owner.get(BROWSER_PATH.toLowerCase());
    expect(detail.statusCode).toBe(200);
    expect(detail.headers['cache-control']).toBe('no-store');
    expect(browserVmDetailSchema.parse(detail.json())).toMatchObject({
      description: BROWSER_FIXTURE_DESCRIPTION,
      gallery: [],
      actions: { execution: 'unavailable' },
    });
    expect(detail.body).not.toContain(ownerId);
    expect((await owner.get('/auth/session')).json()).toHaveProperty(
      'browserEmulationEnabled',
      true,
    );

    for (const client of [other, admin]) {
      const list = await client.get('/browser/vms?q=synthetic');
      expect(browserCatalogResponseSchema.parse(list.json())).toMatchObject({
        items: [],
        pagination: { total: 0 },
      });
      const denied = await client.get(BROWSER_PATH);
      const missing = await client.get('/browser/vms/pcjs/Does-not-exist');
      expect(denied.statusCode).toBe(404);
      expect(denied.headers['cache-control']).toBe('no-store');
      expect(denied.json().error).toMatchObject({
        code: missing.json().error.code,
        message: missing.json().error.message,
      });
      expect(denied.body).not.toContain(BROWSER_FIXTURE_NAME);
    }
    const invalid = new TestClient(context.app);
    invalid.cookie = 'invalid-session-token';
    for (const client of [anonymous, invalid]) {
      expect((await client.get('/browser/vms')).statusCode).toBe(401);
      expect((await client.get(BROWSER_PATH)).statusCode).toBe(401);
    }
    const expired = new TestClient(context.app);
    const cookie = other.cookie;
    await context.pool.execute(
      "UPDATE user_sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = (SELECT id FROM users WHERE username = 'b1-other')",
    );
    expired.cookie = cookie;
    expect((await expired.get(BROWSER_PATH)).statusCode).toBe(401);
  });

  it('keeps both public views private and preserves native response shapes and details', async () => {
    const old = publicCatalogResponseSchema.parse((await anonymous.get(PUBLIC_PATH)).json());
    const unified = unifiedCatalogResponseSchema.parse(
      (await owner.get(`${PUBLIC_PATH}?view=unified`)).json(),
    );
    expect(unified).toEqual({
      ...old,
      items: old.items.map((vm) => ({ ...vm, executionModel: 'native' })),
    });
    expect(
      unifiedCatalogResponseSchema.parse(
        (await owner.get(`${PUBLIC_PATH}?view=unified&emulatorType=pcjs&q=synthetic`)).json(),
      ),
    ).toMatchObject({ items: [], pagination: { total: 0 } });
    expect(
      (
        await owner.get(
          `${PUBLIC_PATH}/pcjs/${encodeURIComponent(BROWSER_FIXTURE_NAME)}?view=unified`,
        )
      ).statusCode,
    ).toBe(404);
    for (const engine of ENGINES) {
      const path = `${PUBLIC_PATH}/${engine}/Reference`;
      const legacy = publicVmDetailSchema.parse((await anonymous.get(path)).json());
      expect(
        catalogVmDetailSchema.parse((await anonymous.get(`${path}?view=unified`)).json()),
      ).toEqual({
        ...legacy,
        executionModel: 'native',
        actions: { execution: 'administrator' },
      });
    }
    const nativeAdmin = await admin.get('/admin/summary');
    expect(nativeAdmin.json().vms).toMatchObject({ total: 3, public: 3, private: 0 });
    expect((await admin.get('/admin/vms?q=synthetic')).json().pagination.total).toBe(0);
  });

  it('blocks crossed identities, private gallery lookup and unimplemented operations', async () => {
    const browserAdminPath = BROWSER_PATH.replace('/browser/', '/admin/');
    for (const suffix of ['', '/execution-options', '/versions', '/notes', '/media']) {
      expect((await admin.get(`${browserAdminPath}${suffix}`)).statusCode).toBe(400);
    }
    expect((await owner.get('/browser/vms/qemu/Reference')).statusCode).toBe(400);
    expect((await owner.get(`${BROWSER_PATH}/launch`)).statusCode).toBe(404);
    expect(
      (await owner.request({ method: 'POST', url: '/browser/vms', payload: {} })).statusCode,
    ).toBe(404);
    // An adversarial pre-existing association must not leak through the legacy media API or totals.
    // This is not the owner acceptance fixture, which has no screenshot.
    await context.pool.query(
      "INSERT INTO virtual_machines (emulator_type, vm_name, execution_model) VALUES ('pcjs', 'Gallery guard test', 'browser')",
    );
    await context.pool.query(
      "INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id) VALUES ('pcjs', 'Gallery guard test', ?)",
      [ownerId],
    );
    const media = await insertMedia(
      context,
      { emulatorType: 'pcjs', vmName: 'Gallery guard test' },
      { isMain: true },
    );
    expect((await owner.get(`/catalog/media/${media.id}/thumbnail`)).statusCode).toBe(404);
    expect((await admin.get('/admin/summary')).json().media.total).toBe(0);
  });
});
