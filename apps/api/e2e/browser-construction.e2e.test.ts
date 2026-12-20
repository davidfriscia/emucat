import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import type { FastifyInstance } from 'fastify';
import {
  authenticatedSessionSchema,
  browserHardwareProfileDetailSchema,
  browserCreatorConfigurationsSchema,
  browserFloppyShapes,
  browserNvramSourceSchema,
  browserNvramTarget,
  browserVmDetailSchema,
  browserSoftwareRecordSchema,
  browserSoftwareOverviewSchema,
  canonicalPcx86Json,
  canonicalPcx86Construction,
  constructionBrowserLaunchSchema,
  constructionQualificationReportSchema,
  constructionQualificationBatchSchema,
  personalServerListSchema,
  pcx86FontRoutes,
  pcx86ConstructionSchema,
  pcx86RequiredCapabilities,
  PCX86_NVRAM_CODEC,
  verifyPcx86Construction,
  type ConstructionQualificationBatch,
  type BrowserSoftwareImport,
  type BrowserFloppyCapacity,
  type BrowserNvram,
  type Pcx86ConstructionDefinition,
  type SaveBrowserSoftwareRecord,
} from '@emucat/contracts';
import type { RowDataPacket } from 'mysql2/promise';
import { expect, it, vi } from 'vitest';
import preview from '../../../deploy/test/fixtures/pcx86-abi3/preview-pin.example.json' with { type: 'json' };
import { importConstructionPackage } from '../src/browser-construction/import-store.js';
import { verifyConstructionPackage } from '../src/browser-construction/import-package.js';
import { firmwareId, verifyHardwarePackage } from '../src/browser-library/hardware/package.js';
import { importHardwareLibrary } from '../src/browser-library/hardware/store.js';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import {
  ADMIN_PASSWORD,
  startBrowserApp,
  TestClient,
  type BrowserTestContext,
} from '../test/browser-app.js';
import { populateAndUpgradeB3, startB3App } from '../test/browser-b4-fixture.js';
import { iso9660Fixture } from '../test/iso9660-fixture.js';
import {
  decodeTextScreen,
  installAndBootReferenceDos,
  readLocalDosReference,
  resumeSetupPrompt,
} from './reference-dos.js';
import { displayGlyphs } from './firmware-observation.js';
import { restoreBrowserFixture } from './browser-persistence-restore.js';
import { readBuiltBrowserRelease, serveFixtureFrontend } from './b5a-release-fixture.js';
import { sampleBrowserStorage } from './browser-storage-measurements.js';
import {
  expectRunningDisplayContinuity,
  launchChromium,
  readLocalRuntimeTls,
  startRuntimeOrigin,
} from './runtime-origin.js';
import { writeAtSector } from './synthetic-pcx86.js';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const web = fileURLToPath(new URL('../../web/', import.meta.url));
const productionArchive = process.env.EMUCAT_ABI3_PRODUCTION_ARCHIVE;
const archive = productionArchive ?? process.env.EMUCAT_ABI3_PREVIEW_ARCHIVE;
const inventory = process.env.EMUCAT_CONSTRUCTION_TEST_PACKAGE;
const realDos = process.env.EMUCAT_B5_REAL_DOS_WORKBENCH === '1';
const personalE2e = process.env.EMUCAT_B5A_PERSONAL_E2E === '1';
const serverPersistenceE2e = process.env.EMUCAT_B5B_SERVER_E2E === '1';

it.skipIf(process.env.EMUCAT_B5F5_RANGE_E2E !== '1')(
  'serves verified optical ranges only for the owner and the exact qualified ATAPI VM',
  async () => {
    const pinPath = process.env.EMUCAT_ABI3_PRODUCTION_PIN;
    if (!pinPath || !productionArchive) throw new Error('Supply the exact combined runtime');
    const pin = JSON.parse(await readFile(pinPath, 'utf8'));
    const runtimeUrl = `https://runtime.example.test/${pin.archiveSha256}/runtime.html`;
    const runtime = await verifyConstructionRuntime(
      await readFile(productionArchive),
      pin,
      runtimeUrl,
      'https://app.example.test',
      'production',
    );
    const context = await startBrowserApp();
    try {
      const mediaRoot = join(context.storageRoot, 'browser-media');
      const softwareRoot = join(mediaRoot, 'software-library');
      await mkdir(softwareRoot, { recursive: true });
      await writeFile(
        join(softwareRoot, '.emucat-software-library'),
        'emucat-software-library-v1\n',
      );
      const routeApp = await context.buildAnother({
        browserEmulationEnabled: true,
        browserConstructionRuntime: runtime,
        browserWorkbench: { mediaRoot, runtimeUrl },
      });
      const admin = new TestClient(routeApp);
      expect((await admin.setup()).statusCode).toBe(201);
      const body = pcx86ConstructionSchema.parse(
        JSON.parse(
          await readFile(
            new URL(
              '../../../packages/contracts/fixtures/pcx86-construction/ibm-at-5170.json',
              import.meta.url,
            ),
            'utf8',
          ),
        ),
      );
      body.components.push({
        id: 'cdrom',
        type: 'atapi',
        sourcePath: body.source.root,
        interface: 'secondary-pio',
        drive: { index: 0, model: 'pcx86-cdrom', empty: 'no-medium' },
      });
      body.capabilities = pcx86RequiredCapabilities(body.components);
      const digest = sha256(canonicalPcx86Construction(body));
      const hardware = await attach(context, mediaRoot, { ...body, digest }, 'Optical API fixture');
      expect(
        (
          await admin.request({
            method: 'POST',
            url: `/admin/browser-library/hardware/profiles/${hardware.profileId}/revisions/1/tuples/${hardware.tupleId}/construction-qualification`,
            payload: {
              definitionDigest: digest,
              archiveSha256: pin.archiveSha256,
              profileSha256: pin.profile.sha256,
              qualification: 'experimental',
              evidenceKind: 'automated',
              evidence: 'Test-only synthetic firmware; not production qualification.',
            },
          })
        ).statusCode,
      ).toBe(204);
      const created = await admin.request({
        method: 'POST',
        url: '/browser/vms',
        payload: {
          emulatorType: 'pcjs',
          vmName: 'Optical range VM',
          displayName: null,
          description: null,
          hardware,
          constructionDigest: digest,
          diskTemplateId: null,
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const image = iso9660Fixture();
      const sha = sha256(image);
      const uploaded = await admin.request({
        method: 'POST',
        url: '/browser/software/import',
        payload: {
          mode: 'commit',
          images: [
            {
              name: 'Data CD',
              label: null,
              status: 'published',
              sha256: sha,
              base64: image.toString('base64'),
              metadata: {
                originalFilename: 'Data CD.iso',
                format: 'iso',
                mediaKind: 'optical',
                geometry: null,
              },
            },
          ],
        },
      });
      expect(uploaded.statusCode, uploaded.body).toBe(201);
      const id = uploaded.json<{ items: { imageId: string }[] }>().items[0]!.imageId;
      const base = '/browser/vms/pcjs/Optical%20range%20VM/library';
      expect((await admin.get(base)).json().items[0].image).toMatchObject({
        id,
        opticalMountable: true,
        capacity: null,
        availability: 'available',
      });
      const block = async (range: string, match = `"${sha}"`) =>
        admin.request({
          method: 'GET',
          url: `${base}/${id}/optical`,
          headers: { range, 'if-match': match },
        });
      const first = 17 * 2048;
      const end = first + 2048;
      const response = await block(`bytes=${first}-${end - 1}`);
      expect(response.statusCode, response.body).toBe(206);
      expect(response.headers).toMatchObject({
        'content-range': `bytes ${first}-${end - 1}/${image.length}`,
        'cache-control': 'no-store',
      });
      expect(response.rawPayload).toEqual(image.subarray(first, end));
      expect((await block('bytes=1-2048')).statusCode).toBe(416);
      expect((await block(`bytes=${first}-${end - 1}`, `"${'f'.repeat(64)}"`)).statusCode).toBe(
        412,
      );
      expect((await new TestClient(routeApp).get(`${base}/${id}/optical`)).statusCode).toBe(401);
      expect(
        (
          await admin.request({
            method: 'GET',
            url: `${base}/${id}/optical`,
            headers: { origin: runtime.identity.origin, 'sec-fetch-site': 'cross-site' },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await context.close();
    }
  },
  60_000,
);
const nvramFixture = process.env.EMUCAT_B5C1_IBM_DIAGNOSTICS_RAW;
const hybridHdd = process.env.EMUCAT_B5B_HYBRID_HDD_E2E === '1';
const keyboardEvidence = process.env.EMUCAT_B5F4_KEYBOARD_E2E === '1';
const keyboardOnly = keyboardEvidence && process.env.EMUCAT_B5F4_R1_FLOPPY_ONLY === '1';
const requalifying = process.env.EMUCAT_B5F4_RUNTIME_REQUALIFICATION === '1';
const crossVm = process.env.EMUCAT_B5B_CROSS_VM_E2E === '1';
const upgradeBaseline = process.env.EMUCAT_B5B_UPGRADE_B5A_ROOT;
const compaqMedia = process.env.EMUCAT_B5C2_COMPAQ_MEDIA;
const compaqPersonal = process.env.EMUCAT_B5C2_PERSONAL_720 === '1';
const deskproDisk = {
  dos: 'at',
  templateId: 'compaq-type-5',
  table: 'COMPAQ',
  type: 5,
  chs: [940, 6, 17, 512],
} as const;
const deskproVga4 = 'machines/pcx86/compaq/deskpro386/vga/4096kb';
const deviceFloppyName = 'Device diagnostics';
const opticalName = 'B5F5 data CD.iso';
const dosScenarios = {
  at: {
    root: 'machines/pcx86/ibm/5170/cga/640kb/rev3/machine.xml',
    name: 'IBM AT',
    dos: 'at',
    templateId: 'at-type-2',
    table: 'AT',
    type: 2,
    chs: [615, 4, 17, 512],
  },
  xt: {
    root: 'machines/pcx86/ibm/5160/cga/640kb/debugger/machine.xml',
    name: 'IBM XT',
    dos: 'xt',
    templateId: 'xt-type-3',
    table: 'XT',
    type: 3,
    chs: [306, 4, 17, 512],
  },
  'xt-256': {
    root: 'machines/pcx86/ibm/5160/cga/256kb/machine.xml',
    name: 'IBM XT 256 KiB',
    dos: 'xt',
    templateId: 'xt-type-3',
    table: 'XT',
    type: 3,
    chs: [306, 4, 17, 512],
  },
  deskpro: {
    ...deskproDisk,
    root: 'machines/pcx86/compaq/deskpro386/cga/640kb/machine.xml',
    name: 'COMPAQ DeskPro 386',
  },
  'deskpro-ega-2': {
    ...deskproDisk,
    root: 'machines/pcx86/compaq/deskpro386/ega/2048kb/machine.xml',
    name: 'COMPAQ DeskPro 386 EGA 2 MiB',
  },
  'deskpro-ega-4': {
    ...deskproDisk,
    root: 'machines/pcx86/compaq/deskpro386/ega/4096kb/machine.xml',
    name: 'COMPAQ DeskPro 386 EGA 4 MiB',
  },
  'deskpro-vga-2': {
    ...deskproDisk,
    root: 'machines/pcx86/compaq/deskpro386/vga/2048kb/machine.xml',
    name: 'COMPAQ DeskPro 386 VGA 2 MiB',
  },
  'deskpro-vga-4': {
    ...deskproDisk,
    root: `${deskproVga4}/machine.xml`,
    name: 'COMPAQ DeskPro 386 VGA 4 MiB',
  },
  'b5f3-a1200-b1440': {
    ...deskproDisk,
    root: `${deskproVga4}/fdc-a1200-b1440/machine.xml`,
    name: 'COMPAQ DeskPro 386 A1200 B1440',
    extension: true,
  },
  'b5f3-a1440-b1200': {
    ...deskproDisk,
    root: `${deskproVga4}/fdc-a1440-b1200/machine.xml`,
    name: 'COMPAQ DeskPro 386 A1440 B1200',
    extension: true,
  },
  'b5f3-hdd-type1': {
    ...deskproDisk,
    root: `${deskproVga4}/hdd-type1/machine.xml`,
    name: 'COMPAQ DeskPro 386 Type 1',
    templateId: 'compaq-type-1',
    type: 1,
    chs: [306, 4, 17, 512],
    extension: true,
  },
  'b5f3-hdd-type2': {
    ...deskproDisk,
    root: `${deskproVga4}/hdd-type2/machine.xml`,
    name: 'COMPAQ DeskPro 386 Type 2',
    templateId: 'compaq-type-2',
    type: 2,
    chs: [615, 4, 17, 512],
    extension: true,
  },
  'b5f3-keyboard-us101': {
    ...deskproDisk,
    root: `${deskproVga4}/keyboard-us101/machine.xml`,
    name: 'COMPAQ DeskPro 386 ANSI 101',
    extension: true,
  },
  'b5f3-keyboard-iso102': {
    ...deskproDisk,
    root: `${deskproVga4}/keyboard-iso102/machine.xml`,
    name: 'COMPAQ DeskPro 386 ISO 102',
    extension: true,
  },
  'b5f5-soundblaster': {
    ...deskproDisk,
    root: `${deskproVga4}/soundblaster/machine.xml`,
    name: 'COMPAQ DeskPro 386 Sound Blaster',
    extension: true,
  },
  'b5f5-atapi': {
    root: 'machines/pcx86/ibm/5170/vga/2048kb/cdrom/machine.xml',
    name: 'IBM AT VGA ATAPI',
    dos: 'at',
    templateId: 'at-type-2',
    table: 'AT',
    type: 2,
    chs: [615, 4, 17, 512],
    extension: true,
  },
} as const;
const dosMachine = process.env.EMUCAT_B5_DOS_MACHINE ?? 'at';
const parityRoots = [
  'cga/640kb',
  'ega/2048kb',
  'ega/4096kb',
  'vga/2048kb',
  'vga/4096kb/fdc-a1200-b1440',
  'vga/4096kb/fdc-a1440-b1200',
];
const parity = /^r1-(\d)-type([12])$/.exec(dosMachine);
const parityRoot = parity && parityRoots[Number(parity[1])];
const dosScenario =
  parityRoot && parity
    ? {
        ...deskproDisk,
        root: `machines/pcx86/compaq/deskpro386/${parityRoot}/hdd-type${parity[2]}/machine.xml`,
        name: `COMPAQ DeskPro 386 ${parityRoot.replaceAll('/', ' ')} Type ${parity[2]}`,
        templateId: `compaq-type-${parity[2]}`,
        type: Number(parity[2]),
        chs: [parity[2] === '1' ? 306 : 615, 4, 17, 512],
        extension: true,
      }
    : Object.entries(dosScenarios).find(([key]) => key === dosMachine)?.[1];
const isDeskpro = dosScenario?.table === 'COMPAQ';

it.skipIf(!productionArchive)(
  'publishes and recovers an exact administrative batch on real MariaDB',
  async () => {
    const pinPath = process.env.EMUCAT_ABI3_PRODUCTION_PIN;
    if (!productionArchive || !pinPath)
      throw new Error('Supply the pinned production archive and pin');
    const pin = JSON.parse(await readFile(pinPath, 'utf8')) as { archiveSha256: string };
    const runtime = await verifyConstructionRuntime(
      await readFile(productionArchive),
      pin,
      `https://fixture-runtime.example.test/${pin.archiveSha256}/runtime.html`,
      'http://emucat.test',
      'production',
    );
    const work = await mkdtemp(join(tmpdir(), 'emucat-b56-qualification-'));
    const context = await startBrowserApp({
      browserEmulationEnabled: true,
      browserLibraryMediaRoot: work,
      browserConstructionRuntime: runtime,
    });
    try {
      const seed = await verifyPcx86Construction(
        JSON.parse(
          await readFile(
            new URL(
              '../../../packages/contracts/fixtures/pcx86-construction/ibm-pc-5150.json',
              import.meta.url,
            ),
            'utf8',
          ),
        ),
      );
      if (!seed.ok) throw new Error('Expected the checked-in synthetic test definition');
      const sample = await attach(context, work, seed.definition, 'B5.6 firmware fixture');
      const definitionDigest = seed.definition.digest;
      const { pool } = context;
      type BatchEntry = ConstructionQualificationBatch['entries'][number];
      const [firmware] = await pool.execute<(RowDataPacket & BatchEntry['firmware'][number])[]>(
        `SELECT use_id AS \`use\`, firmware_id AS assetId, LOWER(HEX(original_sha256)) AS originalSha256,
         LOWER(HEX(decoded_sha256)) AS decodedSha256 FROM browser_hardware_construction_asset_uses`,
      );
      const families = [
        'att/6300',
        'cdp/mpc1600',
        'compaq/deskpro386',
        'compaq/portable',
        'ibm/5150',
        'ibm/5160',
        'ibm/5170',
      ];
      const scopeKey = (n: number) => n.toString(16).padStart(20, '0');
      const entries: BatchEntry[] = [];
      const excluded = new Set<number>();
      for (let group = 0; group < 11; group++) {
        const family = families[Math.min(group, families.length - 1)]!;
        const profileId = `profile-${scopeKey(group)}`;
        const n = 12;
        const title = `${family} fixture ${group}`;
        await pool.execute(
          'INSERT INTO browser_hardware_profiles (id, package_sha256, family, evidence) SELECT ?, package_sha256, ?, evidence FROM browser_hardware_profiles WHERE id = ?',
          [profileId, family, sample.profileId],
        );
        for (let i = 0; i < n; i++) {
          const tupleId = `config-${scopeKey(group * n + i)}`;
          const keys = [profileId, 1, tupleId];
          await pool.execute(
            "INSERT INTO browser_hardware_tuples (id, profile_id, qualification, evidence) VALUES (?, ?, 'inventoried', ?)",
            [tupleId, profileId, JSON.stringify({ display_name: `${title} variant ${i + 1}` })],
          );
          if (i === 0)
            await pool.execute(
              'INSERT INTO browser_hardware_revisions (profile_id, revision, default_tuple_id, title) VALUES (?, ?, ?, ?)',
              [...keys, title],
            );
          await pool.execute('INSERT INTO browser_hardware_revision_tuples VALUES (?, ?, ?)', keys);
          const approved = i === 0 || (i === 1 && group < 9);
          if (!approved && i !== 2) continue;
          await pool.execute(
            'INSERT INTO browser_hardware_tuple_firmware SELECT ?, firmware_id, ordinal FROM browser_hardware_tuple_firmware WHERE tuple_id = ?',
            [tupleId, sample.tupleId],
          );
          await pool.execute(
            `INSERT INTO browser_hardware_membership_construction
           SELECT ?, 1, ?, definition_digest, package_digest FROM browser_hardware_membership_construction
           WHERE profile_id = ? AND tuple_id = ?`,
            [profileId, tupleId, sample.profileId, sample.tupleId],
          );
          await pool.execute(
            `INSERT INTO browser_hardware_construction_asset_uses
           SELECT ?, 1, ?, definition_digest, use_id, firmware_id, original_sha256, decoded_sha256, decoded_bytes
           FROM browser_hardware_construction_asset_uses WHERE profile_id = ? AND tuple_id = ?`,
            [profileId, tupleId, sample.profileId, sample.tupleId],
          );
          if (!approved) continue;
          entries.push({
            profileId,
            revision: 1,
            tupleId,
            definitionDigest,
            firmware,
            level:
              group >= 7 && entries.filter(({ level }) => level === 'L3').length < 4 ? 'L3' : 'L2',
            result: 'passed',
            evidenceSha256: sha256(tupleId),
            evidenceReference: 'Synthetic B5.6 acceptance',
            expectedReview: null,
            diskTemplateId: null,
          });
        }
        excluded.add(group * n + 2);
      }
      const evidence = {
        format: 'emucat.pcx86.qualification-review',
        version: 1,
        archiveSha256: runtime.identity.archiveSha256,
        profileSha256: runtime.identity.profile.sha256,
        entries,
      } satisfies ConstructionQualificationBatch;
      const owner = new TestClient(context.app);
      expect((await owner.setup()).statusCode).toBe(201);
      const adminId = (await owner.get('/auth/session')).json<{
        session: { user: { id: string } };
      }>().session.user.id;
      const viewer = new TestClient(context.app);
      const password = 'fixture-other-account-password';
      await pool.execute(
        "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'viewer', 'Viewer', 'user', ?)",
        [randomUUID(), await context.dependencies.passwords.hash(password)],
      );
      expect((await viewer.login('viewer', password)).statusCode).toBe(200);
      const base = '/admin/browser-library/hardware/construction-qualification';
      const post = (path: string, payload: object, client = owner, csrf = true) =>
        client.request({ method: 'POST', url: `${base}/${path}`, payload, csrf });
      expect((await post('batch/dry-run', evidence, new TestClient(context.app))).statusCode).toBe(
        401,
      );
      expect((await post('batch/dry-run', evidence, viewer)).statusCode).toBe(403);
      expect((await post('batch/dry-run', evidence, owner, false)).statusCode).toBe(403);
      expect((await post('batch/dry-run', { ...evidence, entries: [] })).statusCode).toBe(400);

      const count = async () => {
        const [rows] = await pool.query(`SELECT
        (SELECT COUNT(*) FROM browser_construction_qualification_reviews) AS reviews,
        (SELECT COUNT(*) FROM browser_hardware_revisions WHERE state = 'published') AS published`);
        return rows;
      };
      const dryRun = async () => {
        const response = await post('batch/dry-run', evidence);
        expect(response.statusCode, response.body).toBe(200);
        return constructionQualificationReportSchema.parse(response.json());
      };
      const plan = await dryRun();
      expect(plan).toMatchObject({ canPublish: true, verified: false, conflicts: [] });
      expect(plan.entries).toHaveLength(20);
      expect(
        plan.entries.filter(({ qualification }) => qualification === 'validated'),
      ).toHaveLength(4);
      expect(plan.revisions).toHaveLength(11);
      expect(
        plan.revisions.every(
          ({ state, otherConfigurations }) => state === 'draft' && otherConfigurations >= 10,
        ),
      ).toBe(true);
      expect(await count()).toEqual([{ reviews: 0, published: 1 }]);

      const approval = {
        evidence,
        approveSha256: plan.packageSha256,
        revisionImpactSha256: plan.revisionImpactSha256,
      };
      const publish = () => post('batch/publish', approval);
      await context.app.listen({ host: '127.0.0.1', port: 0 });
      const cli = async (...args: string[]) => {
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', 'src/browser-workbench/qualification-cli.ts', ...args],
          {
            stdio: ['pipe', 'pipe', 'pipe'],
            env: {
              ...process.env,
              PUBLIC_ORIGIN: '',
              API_PORT: String((context.app.server.address() as AddressInfo).port),
            },
          },
        );
        let output = '';
        child.stdout.setEncoding('utf8').on('data', (text: string) => {
          output += text;
        });
        const closed = once(child, 'close');
        child.stdin.end(`${ADMIN_PASSWORD}\n${JSON.stringify(evidence)}`);
        const [code] = await closed;
        return { code, report: JSON.parse(output) as unknown };
      };
      expect(await cli('dry-run', 'admin')).toMatchObject({ code: 0, report: plan });
      expect((await post('batch/publish', approval, viewer)).statusCode).toBe(403);
      const different = {
        ...evidence,
        entries: entries.map((item) => ({ ...item, evidenceSha256: 'e'.repeat(64) })),
      };
      expect((await post('batch/publish', { ...approval, evidence: different })).statusCode).toBe(
        422,
      );
      const changedRevision = plan.revisions[0]!;
      const extraTuple = `config-${'e'.repeat(20)}`;
      await pool.execute(
        "INSERT INTO browser_hardware_tuples (id, profile_id, qualification, evidence) VALUES (?, ?, 'inventoried', ?)",
        [extraTuple, changedRevision.profileId, '{"display_name":"Extra unreviewed variant"}'],
      );
      await pool.execute('INSERT INTO browser_hardware_revision_tuples VALUES (?, ?, ?)', [
        changedRevision.profileId,
        1,
        extraTuple,
      ]);
      expect((await publish()).json()).toMatchObject({
        error: { code: 'construction_revision_impact_changed' },
      });
      await pool.execute(
        'DELETE FROM browser_hardware_revision_tuples WHERE profile_id = ? AND revision = ? AND tuple_id = ?',
        [changedRevision.profileId, 1, extraTuple],
      );
      const invalid = {
        ...evidence,
        entries: entries.map((item, index) =>
          index > 1
            ? item
            : {
                ...item,
                firmware: item.firmware.map((use) => ({ ...use, decodedSha256: 'f'.repeat(64) })),
              },
        ),
      };
      expect(
        constructionQualificationReportSchema.parse((await post('batch/dry-run', invalid)).json()),
      ).toMatchObject({
        canPublish: false,
        conflicts: [
          expect.objectContaining({ message: expect.stringContaining('Firmware') }),
          expect.objectContaining({ message: expect.stringContaining('Firmware') }),
        ],
      });

      await pool.execute(
        "INSERT INTO virtual_machines (emulator_type, vm_name, execution_model) VALUES (?, ?, 'browser')",
        ['pcjs', 'Already bound'],
      );
      await pool.execute(
        'INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id) VALUES (?, ?, ?)',
        ['pcjs', 'Already bound', adminId],
      );
      await pool.execute(
        'INSERT INTO browser_vm_hardware (emulator_type, vm_name, profile_id, revision, tuple_id, creation_sha256) VALUES (?, ?, ?, ?, ?, ?)',
        ['pcjs', 'Already bound', sample.profileId, 1, sample.tupleId, sha256('Already bound')],
      );
      await pool.execute(
        'INSERT INTO browser_vm_construction_binding VALUES (?, ?, ?, ?, ?, UNHEX(?))',
        ['pcjs', 'Already bound', sample.profileId, 1, sample.tupleId, definitionDigest],
      );
      const snapshot = () => pool.query('SELECT * FROM browser_vm_construction_binding');
      const before = (await snapshot())[0];

      const failRevision = plan.revisions.at(-1)!;
      await pool.query(`CREATE TRIGGER test_fail_qualification BEFORE UPDATE ON browser_hardware_revisions FOR EACH ROW
      BEGIN
        IF NEW.profile_id = '${failRevision.profileId}' AND NEW.state = 'published' THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Synthetic publication interruption';
        END IF;
      END`);
      expect((await publish()).statusCode).toBe(500);
      expect(await count()).toEqual([{ reviews: 0, published: 1 }]);
      await pool.query('DROP TRIGGER test_fail_qualification');

      const first = plan.revisions[0]!;
      expect(
        (await post('publish', { evidence, approveSha256: plan.packageSha256 })).statusCode,
      ).toBe(200);
      expect(
        (
          await owner.request({
            method: 'POST',
            url: `/admin/browser-library/hardware/profiles/${first.profileId}/revisions/1/publish`,
            payload: {},
          })
        ).statusCode,
      ).toBe(204);
      const partial = await dryRun();
      expect(partial.canPublish).toBe(true);
      expect(partial.entries.every(({ action }) => action === 'unchanged')).toBe(true);
      expect(partial.revisions.filter(({ action }) => action === 'publish')).toHaveLength(10);
      expect(partial.revisionImpactSha256).toBe(plan.revisionImpactSha256);
      const result = await cli(
        'publish',
        'admin',
        '--approve',
        plan.packageSha256,
        '--impact',
        plan.revisionImpactSha256,
      );
      expect(result.code, JSON.stringify(result.report)).toBe(0);
      expect(constructionQualificationReportSchema.parse(result.report)).toMatchObject({
        verified: true,
        canPublish: false,
      });
      expect((await dryRun()).verified).toBe(true);
      expect(
        constructionQualificationReportSchema
          .parse((await publish()).json())
          .revisions.every(({ action }) => action === 'unchanged'),
      ).toBe(true);
      expect(await count()).toEqual([{ reviews: 20, published: 12 }]);
      expect((await snapshot())[0]).toEqual(before);
      const all = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const response = await owner.get(`/browser/configurations?offset=${offset}`);
        expect(response.statusCode, response.body).toBe(200);
        const page = browserCreatorConfigurationsSchema.parse(response.json());
        all.push(...page.items);
        offset = page.nextOffset;
      }
      expect(all).toHaveLength(133);
      expect(
        all.slice(0, 50).some(({ family }) => family === 'ibm/5160' || family === 'ibm/5170'),
      ).toBe(false);
      const available = all.filter(({ reasons }) => !reasons.length);
      expect(new Set(available.map(({ family }) => family))).toEqual(new Set(families));
      expect(
        available.filter(({ qualification }) => qualification === 'experimental'),
      ).toHaveLength(16);
      expect(available.filter(({ qualification }) => qualification === 'validated')).toHaveLength(
        4,
      );
      for (const n of excluded)
        expect(all.find(({ tupleId }) => tupleId === `config-${scopeKey(n)}`)).toMatchObject({
          qualification: 'inventoried',
          reasons: ['qualification_pending'],
        });
    } finally {
      await context.close();
      await rm(work, { recursive: true, force: true });
    }
  },
  120_000,
);

type InputReply = { command: string; payload: unknown; ok: boolean; error?: string };

async function verifyDosWorkbenchKeyboard(
  page: Page,
  model: 'us83' | 'us84' | 'us101' | 'iso102',
  takeReplies: () => Promise<InputReply[]>,
) {
  const workspace = page.getByRole('application', { name: 'Guest display' });
  const keyboard = page.getByRole('region', { name: 'Virtual Keyboard', exact: true });
  const taskbar = page.locator('.wb-taskbar');
  // The guest controller drains scan bytes asynchronously, not at the browser event rate.
  const press = (code: string) => page.keyboard.press(code, { delay: 85 });
  const menu = page.getByRole('navigation', { name: 'Workbench menu' }).locator('summary', {
    hasText: /^Window$/,
  });
  const openKeyboard = async () => {
    await menu.press('Enter');
    await page
      .getByRole('navigation', { name: 'Workbench menu' })
      .getByRole('button', {
        name: 'Virtual Keyboard',
        exact: true,
      })
      .press('Enter');
  };
  const frame = page.locator('iframe[title="PCx86 guest display"]');
  await frame.evaluate((node) => (node.dataset.keyboardContinuity = 'same'));
  await openKeyboard();
  expect(await keyboard.locator('.wb-title strong').textContent()).toContain(
    model === 'us101' ? 'ANSI101' : model.toUpperCase(),
  );
  const cap = (id: string) => keyboard.locator(`[data-key="${id}"]`);
  const view = keyboard.locator('summary').filter({ hasText: /^View$/ });
  if (model === 'iso102') {
    await view.press('ArrowDown');
    await keyboard.getByText('Keyboard legends', { exact: true }).press('ArrowRight');
    await keyboard.getByRole('menuitemradio', { name: 'Italian' }).press('Enter');
    expect(await keyboard.getByText('ISO102 · 102 keys · Italian').count()).toBe(1);
  }
  await view.press('ArrowDown');
  await keyboard.getByText('Size', { exact: true }).press('ArrowRight');
  await keyboard.getByRole('menuitemradio', { name: 'Compact' }).press('Enter');
  await keyboard.locator('.wb-title summary').press('ArrowDown');
  await keyboard.getByRole('button', { name: 'Close', exact: true }).press('Enter');
  await openKeyboard();
  expect(await frame.getAttribute('data-keyboard-continuity')).toBe('same');
  expect(await page.getByLabel('Machine state').textContent()).toBe('Running');
  const directions = [
    ['ArrowUp', 'Numpad8', 0x48],
    ['ArrowDown', 'Numpad2', 0x50],
    ['ArrowLeft', 'Numpad4', 0x4b],
    ['ArrowRight', 'Numpad6', 0x4d],
  ] as const;
  const enhanced = model === 'us101' || model === 'iso102';
  async function expectScans(action: () => Promise<void>, scans: number[][]) {
    const observed: InputReply[] = [];
    await takeReplies();
    await action();
    await vi.waitFor(
      async () => {
        observed.push(...(await takeReplies()));
        expect(observed.filter(({ command }) => command === 'scan')).toEqual(
          scans.map((payload) => ({ command: 'scan', payload, ok: true })),
        );
      },
      { timeout: 12_000 },
    );
    return observed;
  }
  for (const toggle of [false, true]) {
    if (toggle) {
      await workspace.focus();
      await expectScans(() => press('NumLock'), [[0x45], [0xc5]]);
      if (model !== 'us83')
        expect(await keyboard.getByRole('img', { name: 'Num Lock: unknown' }).count()).toBe(1);
    }
    for (const [code, keypad, make] of directions) {
      if (model !== 'us83') {
        await workspace.focus();
        await expectScans(
          () => press(code),
          [
            [0xe0, make],
            [0xe0, make | 0x80],
          ],
        );
      }
      await openKeyboard();
      await expectScans(() => cap(keypad).click(), [[make], [make | 0x80]]);
      if (enhanced)
        await expectScans(
          () => cap(code).click(),
          [
            [0xe0, make],
            [0xe0, make | 0x80],
          ],
        );
      else expect(await cap(code).count()).toBe(0);
    }
  }
  if (model !== 'us83') {
    await workspace.focus();
    await expectScans(
      () => workspace.dispatchEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp', bubbles: true }),
      [[0xe0, 0x48]],
    );
    const up = cap(enhanced ? 'ArrowUp' : 'Numpad8');
    expect(await up.getAttribute('data-reflected')).toBe(String(enhanced));
    await expectScans(
      () =>
        workspace.dispatchEvent('keydown', {
          code: 'ArrowUp',
          key: 'ArrowUp',
          repeat: true,
          bubbles: true,
        }),
      [[0xe0, 0x48]],
    );
    await taskbar.getByRole('button', { name: 'Virtual Keyboard', exact: true }).focus();
    const released: InputReply[] = [];
    await vi.waitFor(async () => {
      released.push(...(await takeReplies()));
      expect(released).toContainEqual({ command: 'releaseAll', payload: null, ok: true });
    });
    expect(await up.getAttribute('data-reflected')).toBe('false');
    await workspace.focus();
    await expectScans(async () => {
      await workspace.dispatchEvent('keydown', { code: 'ArrowUp', repeat: true, bubbles: true });
      await workspace.dispatchEvent('keyup', { code: 'ArrowUp', bubbles: true });
      await press('Numpad8');
    }, [[0x48], [0xc8]]);
  }
  if (enhanced) {
    await workspace.focus();
    for (const [code, make] of [
      ['Insert', 0x52],
      ['Delete', 0x53],
      ['Home', 0x47],
      ['End', 0x4f],
      ['PageUp', 0x49],
      ['PageDown', 0x51],
      ['ControlRight', 0x1d],
      ['AltRight', 0x38],
      ['NumpadEnter', 0x1c],
      ['NumpadDivide', 0x35],
    ] as const) {
      await expectScans(
        () => press(code),
        [
          [0xe0, make],
          [0xe0, make | 0x80],
        ],
      );
    }
    for (const [code, make] of [
      ['F11', 0x57],
      ['F12', 0x58],
    ] as const)
      await expectScans(() => press(code), [[make], [make | 0x80]]);
  }
  if (model === 'iso102') {
    await expectScans(async () => {
      await workspace.dispatchEvent('keydown', { code: 'IntlBackslash', bubbles: true });
      await workspace.dispatchEvent('keyup', { code: 'IntlBackslash', bubbles: true });
    }, [[0x56], [0xd6]]);
    await openKeyboard();
    await expectScans(() => cap('IntlBackslash').click(), [[0x56], [0xd6]]);
    await expectScans(() => cap('IntlHash').click(), [[0x2b], [0xab]]);
  }
  await openKeyboard();
  await expectScans(
    () => keyboard.getByRole('button', { name: 'Ctrl + C', exact: true }).click(),
    [[0x1d], [0x2e], [0xae], [0x9d]],
  );
  await expectScans(
    () => keyboard.getByRole('button', { name: 'Ctrl + Break', exact: true }).click(),
    enhanced ? [[0x1d], [0xe0, 0x46, 0xe0, 0xc6], [0x9d]] : [[0x1d], [0x46], [0xc6], [0x9d]],
  );
  await expectScans(() => cap('ShiftLeft').click(), [[0x2a]]);
  await taskbar.getByRole('button', { name: 'Machine Control', exact: true }).press('Enter');
  await takeReplies();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const lifecycle: InputReply[] = [];
  await vi.waitFor(
    async () => {
      lifecycle.push(...(await takeReplies()));
      expect(lifecycle).toContainEqual({ command: 'releaseAll', payload: null, ok: true });
      expect(await page.getByLabel('Machine state').textContent()).toBe('Paused');
    },
    { timeout: 15_000 },
  );
  expect(await cap('ShiftLeft').getAttribute('aria-pressed')).toBe('false');
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await vi.waitFor(
    async () => expect(await page.getByLabel('Machine state').textContent()).toBe('Running'),
    { timeout: 15_000 },
  );
}

async function observeRuntime(page: Page) {
  await page.addInitScript(() => {
    if (globalThis !== Reflect.get(globalThis, 'top')) return;
    type ObservedPort = {
      addEventListener(
        type: 'message',
        listener: (event: { data: { id: number; ok: boolean; error?: { code?: string } } }) => void,
      ): void;
    };
    const replies: InputReply[] = [];
    const diskSignatures: string[] = [];
    Object.defineProperty(globalThis, 'abi3InputReplies', { value: replies });
    Object.defineProperty(globalThis, 'abi3DiskSignatures', { value: diskSignatures });
    const original = MessagePort.prototype.postMessage;
    const pending = new WeakMap<ObservedPort, Map<number, Omit<InputReply, 'ok'>>>();
    MessagePort.prototype.postMessage = function (
      this: ObservedPort,
      data: unknown,
      ...transfer: unknown[]
    ) {
      const request = data as {
        command?: string;
        id?: number;
        payload?: { media?: { hardDisks?: ({ bytes: ArrayBuffer } | null)[] } };
      } | null;
      if (request?.command === 'initialize') {
        const disk = request.payload?.media?.hardDisks?.[0]?.bytes;
        if (disk instanceof ArrayBuffer) {
          const marker = new Uint8Array(disk, 2 * 512, 512);
          diskSignatures.push(
            marker.every((byte) => byte === 0)
              ? 'blank'
              : marker.every((byte) => byte === 0x42)
                ? 'written'
                : 'unexpected',
          );
        }
      }
      if (
        request?.id !== undefined &&
        request.command &&
        ['scan', 'mouse', 'releaseAll'].includes(request.command)
      ) {
        let requests = pending.get(this);
        if (!requests) {
          const own = new Map<number, Omit<InputReply, 'ok'>>();
          this.addEventListener('message', ({ data }) => {
            const item = own.get(data.id);
            if (!item) return;
            own.delete(data.id);
            replies.push({
              ...item,
              ok: data.ok,
              ...(data.error?.code ? { error: data.error.code } : {}),
            });
          });
          pending.set(this, own);
          requests = own;
        }
        requests.set(request.id, { command: request.command, payload: request.payload });
      }
      Reflect.apply(original, this, [data, ...transfer]);
    };
  });
  return {
    takeInputReplies: () =>
      page.evaluate(() => {
        const replies = Reflect.get(globalThis, 'abi3InputReplies') as InputReply[];
        return replies.splice(0);
      }),
    diskSignatures: () => page.evaluate(() => Reflect.get(globalThis, 'abi3DiskSignatures')),
  };
}

async function attach(
  { pool }: BrowserTestContext,
  mediaRoot: string,
  definition: Pcx86ConstructionDefinition,
  label: string,
  writeDisk = false,
) {
  const profileId = `profile-${sha256(label).slice(0, 20)}`;
  const tupleId = `config-${sha256(`${label} tuple`).slice(0, 20)}`;
  const membership = { profileId, revision: 1, tupleId };
  const key = [profileId, 1, tupleId];
  const hardwareImport = sha256(`${definition.source.revision} fixture`);
  const evidence = JSON.stringify({
    display_name: label,
    source: definition.source.root,
    cpu: null,
    cpu_hz: null,
    conventional_bytes: null,
    extended_bytes: null,
    runtime_versions: ['2.30'],
  });
  await pool.execute(
    'INSERT IGNORE INTO browser_hardware_imports (package_sha256, source_commit, preview) VALUES (?, ?, ?)',
    [hardwareImport, definition.source.revision, '{}'],
  );
  await pool.execute(
    'INSERT INTO browser_hardware_profiles (id, package_sha256, family, evidence) VALUES (?, ?, ?, ?)',
    [profileId, hardwareImport, 'fixture/construction', '{"classification":"fixture"}'],
  );
  await pool.execute(
    `INSERT INTO browser_hardware_tuples (id, profile_id, qualification, evidence)
     VALUES (?, ?, 'inventoried', ?)`,
    [tupleId, profileId, evidence],
  );
  await pool.execute(
    'INSERT INTO browser_hardware_revisions (profile_id, revision, default_tuple_id, title) VALUES (?, ?, ?, ?)',
    [...key, label],
  );
  await pool.execute('INSERT INTO browser_hardware_revision_tuples VALUES (?, ?, ?)', key);
  await pool.execute(
    "UPDATE browser_hardware_revisions SET state = 'published' WHERE profile_id = ?",
    [profileId],
  );

  const originals = join(mediaRoot, 'firmware', 'originals');
  await mkdir(originals, { recursive: true });
  const assets = [];
  for (const [index, use] of definition.firmware.entries()) {
    const part = definition.components.find(({ id }) => id === use.consumer);
    const size =
      part?.type === 'rom'
        ? part.length
        : part?.type === 'video' && part.font.kind === 'asset'
          ? pcx86FontRoutes[part.font.layout].bytes
          : 0;
    if (!size || use.format !== 'json5')
      throw new Error('Expected an applicable synthetic ROM or font');
    const raw = Buffer.alloc(size);
    if (use.role === 'bios') {
      // Assert DTR+RTS at COM2's MCR before idling. All fixtures sharing this
      // XT ROM source use identical bytes, including those without a mouse.
      raw.set(
        use.sourcePath.endsWith('/XTBIOS-REV1.json5')
          ? [0xba, 0xfc, 0x02, 0xb0, 0x03, 0xee, 0xeb, 0xfe]
          : [0xeb, 0xfe],
        size - 16,
      );
      if (writeDisk) {
        raw.set(writeAtSector, size - 128);
        raw.set([0xe9, 0x8d, 0xff], size - 16);
      }
    }
    const original = JSON.stringify({ bytes: [...raw] });
    const originalSha256 = sha256(original);
    const decoded = { bytes: size, sha256: sha256(raw) };
    const assetId = firmwareId(use.sourcePath);
    await writeFile(join(originals, originalSha256), original);
    await pool.execute(
      `INSERT IGNORE INTO browser_firmware_assets
      (id, package_sha256, source_path, original_sha256, original_bytes, decoded_sha256, decoded_bytes, evidence)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        assetId,
        hardwareImport,
        use.sourcePath,
        originalSha256,
        Buffer.byteLength(original),
        decoded.sha256,
        decoded.bytes,
        JSON.stringify({ format: use.format }),
      ],
    );
    await pool.execute('INSERT INTO browser_hardware_tuple_firmware VALUES (?, ?, ?)', [
      tupleId,
      assetId,
      index,
    ]);
    assets.push({
      binding: use.id,
      assetId,
      repository: definition.source.repository,
      revision: definition.source.revision,
      sourcePath: use.sourcePath,
      originalSha256,
      decoded,
    });
  }
  const disks = [];
  const hdc = definition.components.find((part) => part.type === 'hdc');
  for (const { constraint, index } of hdc?.slots ?? []) {
    if (!constraint || !hdc || index !== 0) continue;
    const templateId = `${hdc.table.toLowerCase()}-type-${constraint.type}`;
    const { chs, type } = constraint;
    await pool.execute(
      `INSERT IGNORE INTO browser_disk_templates
      (id, package_sha256, controller, drive_type, cylinders, heads, sectors_per_track,
       bytes_per_sector, logical_bytes, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        templateId,
        hardwareImport,
        hdc.table,
        type,
        ...chs,
        chs.reduce((size, n) => size * n, 1),
        '{}',
      ],
    );
    await pool.execute('INSERT INTO browser_hardware_tuple_disks VALUES (?, 0, 0, ?)', [
      tupleId,
      templateId,
    ]);
    disks.push({ slot: 0, table: hdc.table, type, chs, templateId });
  }
  const body = {
    format: 'emucat.pcx86.construction-inventory',
    version: 1,
    sourceRepository: definition.source.repository,
    sourceRevision: definition.source.revision,
    compilerVersion: definition.source.compiler,
    inventory: [
      { root: definition.source.root, status: 'fully-projected', digest: definition.digest },
    ],
    definitions: [definition],
    crosswalk: [
      {
        definitionDigest: definition.digest,
        assets,
        disks,
        attach: membership,
        inventory: [
          {
            membership,
            definition,
            assets,
            disks,
            attachedDigest: null,
            tupleEvidenceSha256: sha256(evidence),
          },
        ],
      },
    ],
  };
  expect(
    await importConstructionPackage(
      pool,
      {
        ...body,
        packageSha256: sha256(canonicalPcx86Json(body)),
      },
      mediaRoot,
    ),
  ).toMatchObject({ attached: 1 });
  return membership;
}

async function seedSoftware(
  admin: TestClient,
  dos?: Buffer,
  floppyName = 'B5 reference DOS floppy',
  extra: readonly { name: string; bytes: Buffer; capacity: BrowserFloppyCapacity }[] = [],
  softwareRoot?: string,
  opticalIso?: string,
) {
  async function record(
    kind: SaveBrowserSoftwareRecord['kind'],
    name: string,
    parentId: string | null,
  ) {
    const response = await admin.request({
      method: 'POST',
      url: '/browser/software/records',
      payload: { kind, name, parentId, status: 'published', metadata: {} },
    });
    expect(response.statusCode, response.body).toBe(201);
    return browserSoftwareRecordSchema.parse(response.json());
  }
  const title = await record('title', 'Synthetic title', null);
  const release = await record('release', 'Synthetic release', title.id);
  const distribution = await record('distribution', 'Synthetic edition', release.id);
  const set = await record('set', 'Synthetic media set', distribution.id);
  const images: BrowserSoftwareImport['images'] = [
    { name: 'Compatible test floppy', cylinders: 40, heads: 2, fill: 29 },
    { name: 'Equal length, wrong geometry', cylinders: 80, heads: 1, fill: 30 },
  ].map(({ name, cylinders, heads, fill }) => {
    const bytes = Buffer.alloc(368_640, fill);
    if (heads === 1) {
      bytes[0] = 0xeb;
      bytes[2] = 0x90;
      bytes.writeUInt16LE(512, 11);
      bytes.writeUInt16LE(1, 14);
      bytes.writeUInt16LE(720, 19);
      bytes[21] = 0xf9;
      bytes.writeUInt16LE(9, 24);
      bytes.writeUInt16LE(heads, 26);
    }
    return {
      name,
      label: null,
      status: 'published',
      sha256: sha256(bytes),
      base64: bytes.toString('base64'),
      metadata: {
        originalFilename: `${name}.img`,
        mediaKind: 'floppy',
        format: 'raw',
        geometry: { cylinders, heads, sectorsPerTrack: 9, bytesPerSector: 512 },
      },
    };
  });
  if (dos && !softwareRoot) {
    extra = [...extra, { name: floppyName, bytes: dos, capacity: 360 }];
  }
  for (const { name, bytes, capacity } of extra) {
    const [cylinders, heads, sectorsPerTrack, bytesPerSector] = browserFloppyShapes[capacity];
    images.push({
      name,
      label: null,
      status: 'published',
      sha256: sha256(bytes),
      base64: bytes.toString('base64'),
      metadata: {
        originalFilename: `${name}.img`,
        mediaKind: 'floppy',
        format: 'raw',
        geometry: { cylinders, heads, sectorsPerTrack, bytesPerSector },
      },
    });
  }
  const imported = await admin.request({
    method: 'POST',
    url: '/browser/software/import',
    payload: { mode: 'commit', setId: set.id, revision: set.revision, images },
  });
  expect(imported.statusCode, imported.body).toBe(201);
  if (dos && softwareRoot) {
    const destination = join(
      softwareRoot,
      title.name,
      release.name,
      distribution.name,
      set.name,
      floppyName,
    );
    await writeFile(destination, dos);
    if (opticalIso)
      await copyFile(
        opticalIso,
        join(softwareRoot, title.name, release.name, distribution.name, set.name, opticalName),
      );
    vi.setSystemTime(Date.now() + 65_000);
    try {
      const started = await admin.request({
        method: 'POST',
        url: '/browser/software/scans',
        payload: { verify: false },
      });
      expect(started.statusCode, started.body).toBe(202);
      const { id } = started.json<{ id: string }>();
      await vi.waitFor(
        async () => {
          const current = browserSoftwareOverviewSchema.parse(
            (await admin.get('/browser/software/overview')).json(),
          );
          expect(current.scans.find((entry) => entry.id === id)).toMatchObject({
            status: 'completed',
            counts: { newItems: opticalIso ? 2 : 1 },
          });
        },
        { timeout: 10_000 },
      );
    } finally {
      vi.useRealTimers();
    }
    expect(await readFile(destination)).toEqual(dos);
  }
}

async function readCompaqMedia(root: string) {
  return Promise.all(
    (
      [
        [
          'COMPAQ Diagnostics 5.08',
          'diagnostics-508-360.img',
          360,
          '8b5be3d0f2c9b0d4cf6dbd88f41a3dbf19c71896e7ec9ccf65ba8cab41224b5d',
        ],
        [
          'COMPAQ MS-DOS 3.31D Disk 1',
          'fastart-331d-720.img',
          720,
          'b3312ae42cd0cb2deef81a235dbe7a26044f3bbbc02c3f801c3964d4d60cdbab',
        ],
        [
          'COMPAQ MS-DOS 3.31D Disk 2',
          'disk2-331d-720.img',
          720,
          '8e486ee196d0d4ee7c0035e46083fe77ea39c9b77099abfebcc9391884388972',
        ],
      ] as const
    ).map(async ([name, path, capacity, digest]) => {
      const bytes = await readFile(join(root, path));
      expect(bytes.length).toBe(capacity * 1024);
      expect(sha256(bytes)).toBe(digest);
      return { name, bytes, capacity };
    }),
  );
}

async function verifyCompaqMedia(
  page: Page,
  insert: (name: string, index?: string) => Promise<void>,
  glyphs: NonNullable<ReturnType<typeof displayGlyphs>>,
  [diagnostics, fastart, disk2]: Awaited<ReturnType<typeof readCompaqMedia>>,
  machine: string,
) {
  if (!diagnostics || !fastart || !disk2) throw new Error('Expected all three COMPAQ media');
  const task = (name: string) =>
    page.locator('.wb-taskbar').getByRole('button', { name, exact: true });
  const controls = page.getByRole('region', { name: 'Machine Control', exact: true });
  const display = page.getByRole('application', { name: 'Guest display' });
  const screen = page.frameLocator('iframe').locator('#guest canvas');
  async function start() {
    await task('Machine Control').click();
    await controls.getByRole('button', { name: 'Start', exact: true }).click();
    await vi.waitFor(
      async () => {
        const state = await page.getByLabel('Machine state').textContent();
        if (state === 'Faulted')
          throw new Error((await page.getByRole('alert').allTextContents()).join(' '));
        expect(state).toBe('Running');
      },
      { timeout: 45_000 },
    );
  }
  async function discardProbe() {
    const discard = (dialog: import('playwright-core').Dialog) => dialog.accept();
    page.on('dialog', discard);
    try {
      await task('Close Session').click();
      await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
    } finally {
      page.off('dialog', discard);
    }
  }
  async function press(key: string) {
    await display.focus();
    await page.keyboard.press(key, { delay: 100 });
  }
  async function observe(label: string, pattern: RegExp, save = false) {
    let last: Buffer | undefined;
    let best = '';
    const output = process.env.EMUCAT_B5_DOS_EVIDENCE;
    async function evidence(suffix: string) {
      if (output && last)
        await writeFile(join(output, `${machine}-${label}-${suffix}.png`), last, { flag: 'wx' });
    }
    try {
      const text = await vi.waitFor(
        async () => {
          const data = await screen.evaluate(
            (node) => {
              const png: unknown = Reflect.apply(Reflect.get(node, 'toDataURL'), node, [
                'image/png',
              ]);
              return typeof png === 'string' ? png.split(',')[1] : undefined;
            },
            undefined,
            { timeout: 3_000 },
          );
          if (!data) throw new Error('Missing guest screen');
          last = Buffer.from(data, 'base64');
          for (const layout of glyphs.layouts) {
            const text = await decodeTextScreen(last, glyphs.font, 80, layout);
            if (pattern.test(text)) return text;
            if (text.replace(/\W/g, '').length > best.replace(/\W/g, '').length) best = text;
          }
          throw new Error(`Guest did not reach ${label}`);
        },
        { timeout: 45_000, interval: 500 },
      );
      if (save) await evidence('observed');
      return text;
    } catch (cause) {
      await evidence('timeout');
      throw new Error(`COMPAQ guest milestone ${label} was not observed:\n${best}`, { cause });
    }
  }
  async function boot(target: string, prompt: RegExp) {
    await start();
    const text = await observe(
      `${target}-post`,
      new RegExp(`${prompt.source}|${resumeSetupPrompt.source}`, 'im'),
      true,
    );
    if (resumeSetupPrompt.test(text) && !prompt.test(text)) await press('F1');
    await observe(target, prompt, true);
  }
  await insert(diagnostics.name);
  await boot('diagnostics', /(?:^|\n)A>\s*$/im);
  for (const key of 'setup') await press(key);
  await press('Enter');
  await observe('setup', /^\s*SE.?UP\s+.?ersion\s+5[.,]\s*[0o]?\s*5/i, true);
  await discardProbe();

  await insert(fastart.name);
  await insert(disk2.name, '1');
  await boot(
    'fastart',
    /FA.?TART[\s\S]{0,100}Version\s+1[.,]\s*[0o]?\s*[0o]?[\s\S]*Enter to continue or Esc to Cancel/i,
  );
  await discardProbe();
}

async function verifyWorkbenchNvram(
  browser: Awaited<ReturnType<typeof launchChromium>>,
  page: Page,
  appOrigin: string,
  vmPath: string,
  apiPath: string,
  vmId: string,
  admin: TestClient,
) {
  const nvramPath = `${apiPath}/nvram/${vmId}`;
  const diskPath = `${apiPath}/server-media/${vmId}`;
  async function current() {
    const reply = await admin.get(nvramPath);
    expect(reply.statusCode, reply.body).toBe(200);
    return browserNvramSourceSchema.parse(reply.json()).current;
  }
  const diskBefore = (await admin.get(diskPath)).json();
  const state = (p: Page) => p.getByLabel('Machine state');
  const control = (p: Page, name: string) =>
    p.getByRole('region', { name: 'Machine Control' }).getByRole('button', { name, exact: true });
  const storage = (p: Page) => p.getByRole('group', { name: 'NVRAM settings' });
  const nvramButton = (p: Page, name: string) =>
    storage(p).getByRole('button', { name, exact: true });
  const waitForState = (p: Page, expected: string) =>
    vi.waitFor(async () => expect(await state(p).textContent()).toBe(expected), {
      timeout: 45_000,
    });
  async function stop(p: Page) {
    await p
      .locator('.wb-taskbar')
      .getByRole('button', { name: 'Machine Control', exact: true })
      .click();
    await control(p, 'Stop').click();
    await waitForState(p, 'Stopped');
    await control(p, 'Storage Manager').click();
  }
  async function inspectColdStart(p: Page, record: BrowserNvram | null) {
    await p.goto(`${appOrigin}${vmPath}`);
    await p.getByRole('link', { name: 'Open Workbench', exact: true }).click();
    const response = p.waitForResponse(
      (reply) =>
        reply.url() === `${appOrigin}/api/v1${nvramPath}` && reply.request().method() === 'GET',
    );
    await control(p, 'Start').click();
    const read = await response;
    expect(read.status()).toBe(200);
    expect(browserNvramSourceSchema.parse(await read.json()).current?.record ?? null).toEqual(
      record,
    );
    await waitForState(p, 'Running');
    await stop(p);
  }
  expect(await current()).toBeNull();
  // The IBM Diagnostics floppy completes Setup during its initial boot.
  await page.waitForTimeout(19_000);
  await page
    .locator('.wb-taskbar')
    .getByRole('button', { name: 'Machine Control', exact: true })
    .click();
  await control(page, 'Capture Screenshot').click();
  const screenshot = page.waitForResponse(
    (reply) =>
      reply.url().startsWith(`${appOrigin}/api/v1${apiPath}/screenshots?`) &&
      reply.request().method() === 'POST',
  );
  await control(page, 'Save to Gallery').click();
  const capture = await screenshot;
  expect(capture.status(), await capture.text()).toBe(201);
  expect((await admin.get(apiPath)).json()).toMatchObject({
    nvramCapability: 'supported',
    gallery: [expect.objectContaining({ id: (await capture.json()).mediaId })],
  });
  await stop(page);
  await nvramButton(page, 'Save NVRAM Local').click();
  await storage(page)
    .getByText(/^Local: Available/)
    .waitFor();
  expect(await current()).toBeNull();
  await inspectColdStart(page, null);
  await nvramButton(page, 'Save NVRAM Server').click();
  let saved: BrowserNvram | undefined;
  await vi.waitFor(async () => {
    const revision = await current();
    expect(revision?.record).toMatchObject({ codec: PCX86_NVRAM_CODEC, value: 1 });
    saved = revision?.record ?? undefined;
  });
  if (!saved) throw new Error('Expected the record captured from IBM Diagnostics');
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const fresh = await other.newPage();
    expect(
      (
        await fresh.request.post(`${appOrigin}/api/v1/auth/login`, {
          data: { username: 'admin', password: ADMIN_PASSWORD },
        })
      ).status(),
    ).toBe(200);
    await inspectColdStart(fresh, saved);
    await storage(fresh).getByText('Local: No saved copy', { exact: true }).waitFor();
    await expect.poll(() => nvramButton(fresh, 'Reset NVRAM').isEnabled()).toBe(true);
  } finally {
    await other.close();
  }
  page.once('dialog', (dialog) => dialog.accept());
  await nvramButton(page, 'Reset NVRAM').click();
  await nvramButton(page, 'Save NVRAM Both').click();
  await storage(page)
    .getByText(/^Local: Initial/)
    .waitFor();
  await storage(page)
    .getByText(/^Server: Initial/)
    .waitFor();
  expect(await current()).toMatchObject({ target: { vmId }, record: null });
  expect((await admin.get(diskPath)).json()).toEqual(diskBefore);
}

it.skipIf(!realDos && (!archive || !inventory))(
  nvramFixture
    ? 'persists guest CMOS through authenticated Local, Server, and Both Workbench actions'
    : keyboardOnly
      ? `validates real DOS keyboard input on the exact ${dosScenario?.name ?? 'selected'} Workbench`
      : realDos
        ? `installs real DOS on the exact production ${dosScenario?.name ?? 'selected'} Workbench and reads it after cold capture`
        : `uses the authenticated Creator and Workbench with exact ${productionArchive ? 'production' : 'preview'} runtime bytes and synthetic fixtures`,
  async () => {
    if (realDos && !productionArchive)
      throw new Error('Real DOS requires the production candidate');
    if (
      nvramFixture &&
      (!realDos || !serverPersistenceE2e || dosMachine !== 'at' || upgradeBaseline)
    )
      throw new Error('Use the exact IBM AT production fixture with Server persistence enabled');
    const baseline = upgradeBaseline ? await readBuiltBrowserRelease(upgradeBaseline) : undefined;
    const builtCandidate = baseline
      ? await readBuiltBrowserRelease(fileURLToPath(new URL('../../../', import.meta.url)))
      : undefined;
    if (baseline && (!realDos || dosMachine !== 'at' || !process.env.EMUCAT_B5B_BACKUP_CONTAINER))
      throw new Error(
        'The upgrade scenario requires the IBM AT baseline and a disposable backup container.',
      );
    const work = await mkdtemp(join(tmpdir(), 'emucat-abi3-app-'));
    let frontend = baseline?.web ?? (realDos ? process.env.EMUCAT_B5_DOS_WEB_ROOT : undefined);
    const gateway = createServer((request, response) => {
      if (frontend && !request.url?.startsWith('/api/')) {
        void serveFixtureFrontend(frontend, request, response).catch((error: unknown) => {
          console.error(error);
          if (!response.headersSent) response.writeHead(500).end();
          else response.destroy();
        });
      } else if (served) served.routing(request, response);
      else response.writeHead(503).end();
    });
    let served: FastifyInstance | undefined;
    let context: BrowserTestContext | undefined;
    let server: ChildProcess | undefined;
    let runtime: Awaited<ReturnType<typeof startRuntimeOrigin>> | undefined;
    let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
    try {
      const ready = once(gateway, 'listening');
      gateway.listen(0, '127.0.0.1');
      await ready;
      const address = gateway.address();
      if (!address || typeof address === 'string') throw new Error('Expected the API TCP listener');
      if (!frontend)
        server = spawn(
          process.execPath,
          [join(web, 'node_modules/vite/bin/vite.js'), '--host', 'localhost', '--port', '0'],
          {
            cwd: web,
            env: {
              ...process.env,
              NO_COLOR: '1',
              VITE_API_PROXY_TARGET: `http://127.0.0.1:${address.port}`,
            },
          },
        );
      let output = '';
      server?.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk;
      });
      server?.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk;
      });
      const appOrigin = frontend
        ? `http://localhost:${address.port}`
        : await vi.waitFor(
            () => {
              const origin = output.match(/Local:\s+(http:\/\/localhost:\d+)/)?.[1];
              if (!origin) throw new Error(`Vite did not report its loopback port:\n${output}`);
              return origin;
            },
            { timeout: 20_000 },
          );
      const staticDir = join(work, 'static');
      const mediaRoot = join(work, 'media');
      await Promise.all([mkdir(staticDir), mkdir(mediaRoot)]);
      await mkdir(join(mediaRoot, 'software-library'));
      await writeFile(
        join(mediaRoot, 'software-library', '.emucat-software-library'),
        'emucat-software-library-v1\n',
      );
      await chmod(staticDir, 0o755);
      const { archive: asset, manifest, runtimeOrigin, ...previewPin } = preview;
      expect(manifest).toBe('./manifest.example.json');
      expect(runtimeOrigin).toBe('https://runtime.example.invalid');
      const previewOuter = { ...previewPin, asset, engine: 'pcx86' };
      const productionPinPath = process.env.EMUCAT_ABI3_PRODUCTION_PIN;
      if (productionArchive && !productionPinPath)
        throw new Error('Supply the independently pinned production artifact');
      const outer: unknown =
        productionPinPath && productionArchive
          ? JSON.parse(await readFile(productionPinPath, 'utf8'))
          : previewOuter;
      const build = await readFile(archive!);
      const verifier = new URL('../../../deploy/bin/browser-runtime.mjs', import.meta.url);
      const {
        validatePin,
        verifyBundle,
        verifyPreviewBundle,
      }: {
        validatePin: (data: unknown) => { archiveSha256: string };
        verifyBundle: (bytes: Buffer, pin: unknown) => Map<string, Buffer>;
        verifyPreviewBundle: (bytes: Buffer, pin: unknown) => Map<string, Buffer>;
      } = await import(verifier.href);
      const bundle = productionArchive
        ? verifyBundle(build, outer)
        : verifyPreviewBundle(build, outer);
      for (const [file, bytes] of bundle)
        await writeFile(join(staticDir, file), bytes, { mode: 0o644 });
      const digest = productionArchive
        ? validatePin(outer).archiveSha256
        : previewPin.archiveSha256;
      const tls = productionArchive ? await readLocalRuntimeTls() : undefined;
      runtime = await startRuntimeOrigin(staticDir, appOrigin, digest, 3, tls);
      const verified = await verifyConstructionRuntime(
        build,
        outer,
        runtime.url,
        appOrigin,
        productionArchive ? 'production' : 'integration-test',
      );
      const pin = verified.identity;
      if (!productionArchive)
        await expect(
          verifyConstructionRuntime(
            build,
            outer,
            `https://runtime.example.test/${pin.archiveSha256}/runtime.html`,
            appOrigin,
            'production',
          ),
        ).rejects.toThrow(/unsupported.*pin/i);
      context = await (realDos ? startB3App : startBrowserApp)({
        browserEmulationEnabled: true,
        browserLibraryMediaRoot: mediaRoot,
        browserServerPersistenceEnabled: serverPersistenceE2e,
        browserConstructionRuntime: verified,
        publicOrigin: appOrigin,
      });
      if (realDos) await populateAndUpgradeB3(context, mediaRoot, baseline?.migrations);
      await context.app.ready();
      served = context.app;
      const admin = new TestClient(context.app);
      expect((await admin.setup()).statusCode).toBe(201);
      if (realDos) {
        if (!dosScenario) throw new Error(`Unknown real DOS scenario: ${dosMachine}`);
        const extension = 'extension' in dosScenario;
        const path = extension
          ? process.env.EMUCAT_CONSTRUCTION_EXTENSION_REVIEWED
          : process.env.EMUCAT_B5_QUALIFICATION_PACKAGE;
        if (!path) throw new Error('Supply the verified construction review proposal');
        if (extension) {
          const hardware = process.env.EMUCAT_CONSTRUCTION_EXTENSION_HARDWARE;
          if (!hardware) throw new Error('Supply the verified extension hardware package');
          const priorHardware = process.env.EMUCAT_CONSTRUCTION_PRIOR_HARDWARE;
          for (const prior of priorHardware?.split(';') ?? [])
            await importHardwareLibrary(
              context.pool,
              mediaRoot,
              verifyHardwarePackage(await readFile(prior)),
            );
          await importHardwareLibrary(
            context.pool,
            mediaRoot,
            verifyHardwarePackage(await readFile(hardware)),
          );
        }
        const proposal = await verifyConstructionPackage(JSON.parse(await readFile(path, 'utf8')));
        const imported = await importConstructionPackage(context.pool, proposal, mediaRoot);
        expect(imported.attached).toBe(extension ? proposal.crosswalk?.length : 85);
        const definition = proposal.definitions.find(
          ({ source }) => source.root === dosScenario.root,
        );
        const review = proposal.crosswalk?.find(
          ({ definitionDigest }) => definitionDigest === definition?.digest,
        );
        if (!definition || !review?.attach)
          throw new Error('Expected an exact qualification scope');
        const { profileId, revision } = review.attach;
        const revisionPath = `/admin/browser-library/hardware/profiles/${profileId}/revisions/${revision}`;
        const publication = await admin.request({ method: 'POST', url: `${revisionPath}/publish` });
        expect(publication.statusCode, publication.body).toBe(204);
        const disk = review.disks.find(({ slot }) => slot === 0);
        expect(disk).toMatchObject({
          templateId: dosScenario.templateId,
          table: dosScenario.table,
          type: dosScenario.type,
          chs: dosScenario.chs,
        });
        const batchPath = '/admin/browser-library/hardware/construction-qualification';
        const existingReviewPath = process.env.EMUCAT_B5B_APPROVED_REVIEW;
        if (
          hybridHdd &&
          (!serverPersistenceE2e || (!existingReviewPath && !parityRoot && !requalifying))
        )
          throw new Error(
            'Supply the existing approved qualification package for the hybrid HDD campaign',
          );
        const approved = existingReviewPath
          ? constructionQualificationBatchSchema.parse(
              JSON.parse(await readFile(existingReviewPath, 'utf8')),
            )
          : undefined;
        const existing = approved?.entries.find(
          (entry) =>
            entry.profileId === profileId &&
            entry.revision === revision &&
            entry.tupleId === review.attach?.tupleId &&
            entry.definitionDigest === definition.digest &&
            entry.diskTemplateId === disk?.templateId,
        );
        if (
          approved &&
          (!existing ||
            existing.level !== 'L3' ||
            existing.result !== 'passed' ||
            approved.archiveSha256 !== pin.archiveSha256 ||
            approved.profileSha256 !== pin.profile.sha256)
        )
          throw new Error('The exact scope was not approved with this immutable runtime and disk');
        const evidence = {
          format: 'emucat.pcx86.qualification-review',
          version: 1,
          archiveSha256: pin.archiveSha256,
          profileSha256: pin.profile.sha256,
          entries: existing
            ? [existing]
            : [
                {
                  ...review.attach,
                  definitionDigest: definition.digest,
                  firmware: review.assets.map(({ binding, assetId, originalSha256, decoded }) => ({
                    use: binding,
                    assetId,
                    originalSha256,
                    decodedSha256: decoded.sha256,
                  })),
                  level: 'L2',
                  result: 'passed',
                  evidenceSha256: sha256('Disposable integration fixture, not a production review'),
                  evidenceReference:
                    'Disposable integration fixture; authorizes no production launch.',
                  expectedReview: null,
                  diskTemplateId: disk!.templateId,
                },
              ],
        };
        const post = (path: string, payload: object, client = admin) =>
          client.request({ method: 'POST', url: `${batchPath}/${path}`, payload });
        expect((await post('dry-run', evidence, new TestClient(context.app))).statusCode).toBe(401);
        const viewer = new TestClient(context.app);
        await context.pool.execute(
          "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'review-viewer', 'Review viewer', 'user', ?)",
          [randomUUID(), await context.dependencies.passwords.hash('review-viewer-password')],
        );
        expect((await viewer.login('review-viewer', 'review-viewer-password')).statusCode).toBe(
          200,
        );
        expect((await post('dry-run', evidence, viewer)).statusCode).toBe(403);
        const crossOrigin = await admin.request({
          method: 'POST',
          url: `${batchPath}/dry-run`,
          payload: evidence,
          headers: { origin: runtime.origin, 'sec-fetch-site': 'cross-site' },
        });
        expect(crossOrigin.statusCode).toBe(403);
        const changed = { ...evidence, entries: [{ ...evidence.entries[0], firmware: [] }] };
        expect((await post('dry-run', changed)).statusCode).toBe(400);
        const wrongFirmware = {
          ...evidence,
          entries: evidence.entries.map((item) => ({
            ...item,
            firmware: item.firmware.map((use) => ({ ...use, decodedSha256: '0'.repeat(64) })),
          })),
        };
        expect((await post('dry-run', wrongFirmware)).statusCode).toBe(409);
        const dryRun = await post('dry-run', evidence);
        expect(dryRun.statusCode, dryRun.body).toBe(200);
        const approveSha256 = sha256(canonicalPcx86Json(evidence));
        expect(dryRun.json()).toMatchObject({
          packageSha256: approveSha256,
          entries: [{ action: 'ready-for-approval' }],
        });
        expect(
          (await post('publish', { evidence, approveSha256: '0'.repeat(64) })).statusCode,
        ).toBe(422);
        const mixed = {
          ...evidence,
          entries: [
            ...evidence.entries,
            { ...evidence.entries[0], profileId: `profile-${'f'.repeat(20)}` },
          ],
        };
        expect(
          (
            await post('publish', {
              evidence: mixed,
              approveSha256: sha256(canonicalPcx86Json(mixed)),
            })
          ).statusCode,
        ).toBe(409);
        expect((await post('dry-run', evidence)).json()).toMatchObject({
          entries: [{ action: 'ready-for-approval' }],
        });
        const published = await post('publish', { evidence, approveSha256 });
        expect(published.statusCode, published.body).toBe(200);
        expect(published.json()).toMatchObject({ entries: [{ action: 'published-review' }] });
        const retry = await post('publish', { evidence, approveSha256 });
        expect(retry.statusCode, retry.body).toBe(200);
        expect(retry.json()).toMatchObject({ entries: [{ action: 'unchanged' }] });
        const stale = {
          ...evidence,
          entries: evidence.entries.map((item) => ({ ...item, evidenceSha256: '1'.repeat(64) })),
        };
        expect(
          (
            await post('publish', {
              evidence: stale,
              approveSha256: sha256(canonicalPcx86Json(stale)),
            })
          ).statusCode,
        ).toBe(409);
        const vmName = parityRoot
          ? `Real DOS ${dosMachine} ABI 3`
          : `Real DOS ${dosScenario.name} ABI 3`;
        const vmPath = `/vms/pcjs/${encodeURIComponent(vmName)}`;
        const apiPath = `/browser${vmPath}`;
        const created = await admin.request({
          method: 'POST',
          url: '/browser/vms',
          payload: {
            emulatorType: 'pcjs',
            vmName,
            displayName: null,
            description: null,
            hardware: review.attach,
            constructionDigest: definition.digest,
            diskTemplateId: disk!.templateId,
          },
        });
        expect(created.statusCode, created.body).toBe(201);
        if (parityRoot) {
          const wrongDisk = await admin.request({
            method: 'POST',
            url: '/browser/vms',
            payload: {
              emulatorType: 'pcjs',
              vmName: `${vmName} wrong disk`,
              displayName: null,
              description: null,
              hardware: review.attach,
              constructionDigest: definition.digest,
              diskTemplateId: 'compaq-type-5',
            },
          });
          expect(wrongDisk.statusCode, wrongDisk.body).toBe(422);
        }
        const launch = constructionBrowserLaunchSchema.parse(
          (await admin.get(`${apiPath}/launch`)).json(),
        );
        expect(launch.media.hardDisk?.slots[0]?.selected).toMatchObject({ chs: dosScenario.chs });
        if (parityRoot && parityRoot.includes('/fdc-')) {
          const high = parityRoot.endsWith('a1440-b1200') ? 0 : 1;
          expect(
            launch.media.floppy.slots.map(({ capacityKiB, supportedGeometries }) => ({
              capacityKiB,
              accepts1440: supportedGeometries.some((geometry) => geometry[2] === 18),
            })),
          ).toEqual(
            [0, 1].map((index) => ({
              capacityKiB: index === high ? 1440 : 1200,
              accepts1440: index === high,
            })),
          );
        }
        if (serverPersistenceE2e && !baseline) {
          expect(launch.serverPersistence).toBe(true);
          const initial = await admin.get(
            `${apiPath}/server-media/${launch.storageIdentity!.vmId}`,
          );
          expect(initial.statusCode, initial.body).toBe(200);
          expect(initial.json()).toEqual({ state: 'absent', revision: null });
        }
        const display = definition.components.find((part) => part.type === 'video');
        if (!display) throw new Error('Expected the exact guest display');
        const route = display.font;
        const video = launch.firmware.find(({ consumer, use }) =>
          route.kind === 'asset' ? use === route.firmware : consumer === route.rom,
        );
        if (!video) throw new Error('Expected the exact guest glyph ROM');
        const font = await admin.get(`${apiPath}/construction-assets/firmware/${video.use}`);
        expect(font.statusCode).toBe(200);
        expect(sha256(font.rawPayload)).toBe(video.decoded.sha256);
        const glyphs = displayGlyphs(display, [
          { ...video, data: font.rawPayload.toString('base64') },
        ]);
        if (!glyphs) throw new Error('No glyph observer for the exact video firmware');
        const fontLayouts = display.model === 'cga' ? undefined : glyphs.layouts;
        const label = nvramFixture ? 'IBM Diagnostics 2.00' : 'B5 reference DOS floppy';
        const floppyName = baseline ? label : `${label}.img`;
        const floppy = nvramFixture
          ? await readFile(nvramFixture)
          : (await readLocalDosReference()).assets.install;
        if (
          nvramFixture &&
          (floppy.length !== 368_640 ||
            sha256(floppy) !== '5c23cd414fffaa4cf35e79c5c7d2edd90c7f8c3af4a8528936746888f419fe6b')
        )
          throw new Error('Expected the exact private IBM Diagnostics image');
        const extras = compaqMedia && isDeskpro ? await readCompaqMedia(compaqMedia) : [];
        const deviceScenario =
          dosMachine === 'b5f5-atapi'
            ? 'optical'
            : dosMachine === 'b5f5-soundblaster'
              ? 'audio'
              : null;
        const deviceFloppy = process.env.EMUCAT_B5F5_GUEST_FLOPPY;
        const opticalIso =
          deviceScenario === 'optical' ? process.env.EMUCAT_B5F5_GUEST_ISO : undefined;
        if ((deviceScenario && !deviceFloppy) || (deviceScenario === 'optical' && !opticalIso))
          throw new Error(
            'Supply the private device floppy and optical marker fixture for this scenario',
          );
        await seedSoftware(
          admin,
          floppy,
          floppyName,
          deviceScenario && deviceFloppy
            ? [
                ...extras,
                { name: deviceFloppyName, bytes: await readFile(deviceFloppy), capacity: 360 },
              ]
            : extras,
          baseline ? undefined : join(mediaRoot, 'software-library'),
          opticalIso,
        );
        if (baseline && builtCandidate) {
          expect(await baseline.migrate(context.database.options)).toMatchObject({ applied: [] });
          const original = await baseline.build({
            readiness: async () => ({ database: 'ok', migrations: 'ok' }),
            authenticateAgent: async () => null,
            browser: context.dependencies,
          });
          await original.ready();
          served = original;
        }
        browser = await launchChromium(tls);
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        if (deviceScenario === 'audio') {
          await page.addInitScript((origin) => {
            const Audio = Reflect.get(globalThis, 'AudioContext');
            if (Reflect.get(globalThis, 'location')?.origin !== origin || !Audio) return;
            const create = Audio.prototype.createGain;
            const peaks: (() => number)[] = [];
            Reflect.set(globalThis, 'b5f5ReadAudioPeak', () =>
              Math.max(0, ...peaks.map((read) => read())),
            );
            Audio.prototype.createGain = function (this: {
              destination: unknown;
              createAnalyser(): {
                fftSize: number;
                connect(target: unknown): void;
                getFloatTimeDomainData(samples: Float32Array): void;
              };
            }) {
              const gain = create.call(this);
              const original = gain.connect.bind(gain);
              Reflect.set(gain, 'connect', (target: unknown) => {
                if (target !== this.destination) return original(target);
                const analyser = this.createAnalyser();
                analyser.fftSize = 1024;
                analyser.connect(target);
                peaks.push(() => {
                  const samples = new Float32Array(analyser.fftSize);
                  analyser.getFloatTimeDomainData(samples);
                  return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
                });
                return original(analyser);
              });
              return gain;
            };
          }, runtime.origin);
        }
        const opticalReads: number[] = [];
        if (opticalIso)
          page.on('response', (response) => {
            if (
              response.status() === 206 &&
              new URL(response.url()).pathname.endsWith('/optical')
            ) {
              const match = /^bytes (\d+)-/.exec(response.headers()['content-range'] ?? '');
              if (match) opticalReads.push(Number(match[1]));
            }
          });
        const keyboardObserver = keyboardEvidence ? await observeRuntime(page) : undefined;
        const login = await page.request.post(`${appOrigin}/api/v1/auth/login`, {
          data: { username: 'admin', password: ADMIN_PASSWORD },
        });
        expect(login.status()).toBe(200);
        const sessionId = authenticatedSessionSchema.parse(await login.json()).sessionId;
        await page.goto(`${appOrigin}${vmPath}`);
        await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
        const bay = page.getByRole('region', { name: 'Media Bay', exact: true });
        const mediaBrowser = page.getByRole('region', { name: 'Media Browser', exact: true });
        const taskbar = page.locator('.wb-taskbar');
        const activate = (name: string) =>
          taskbar.getByRole('button', { name, exact: true }).click();
        async function insert(name: string, index = '0') {
          await activate('Media Bay');
          await bay.getByRole('button', { name: 'Browse Media', exact: true }).click();
          await mediaBrowser
            .getByRole('combobox', { name: 'View', exact: true })
            .selectOption('images');
          const drive = mediaBrowser.getByRole('combobox', { name: /^Target drive/ });
          await drive.selectOption(index, { timeout: 5_000 });
          await mediaBrowser.getByRole(baseline ? 'button' : 'row', { name, exact: true }).click();
          await mediaBrowser.getByRole('button', { name: 'Insert', exact: true }).click();
          await page.getByText(`${name} · write protected`).waitFor();
        }
        if (deviceScenario) {
          await insert(deviceFloppyName, '1');
          if (deviceScenario === 'optical') await insert(opticalName, 'optical');
          await activate(deviceScenario === 'optical' ? 'Media Bay' : 'Display');
          if (deviceScenario === 'audio')
            await page
              .getByRole('region', { name: 'Display', exact: true })
              .locator('summary', { hasText: /^Audio$/ })
              .press('Enter');
          const output = process.env.EMUCAT_B5_DOS_EVIDENCE;
          if (output)
            await page.screenshot({ path: join(output, `${deviceScenario}-workbench.png`) });
        }
        if (isDeskpro && dosMachine !== 'deskpro') {
          expect(browserNvramTarget(launch)).toBeNull();
          expect(
            (await admin.get(`${apiPath}/nvram/${launch.storageIdentity!.vmId}`)).statusCode,
          ).toBe(404);
        }
        if (extras.length) {
          expect(
            launch.media.floppy.slots.map(({ supportedGeometries }) => supportedGeometries),
          ).toEqual([
            expect.arrayContaining([browserFloppyShapes[720]]),
            expect.arrayContaining([browserFloppyShapes[720]]),
          ]);
          await verifyCompaqMedia(page, insert, glyphs, extras, dosMachine);
        }
        if (compaqPersonal) {
          const disk2 = extras[2];
          if (!disk2 || !serverPersistenceE2e)
            throw new Error(
              'Supply COMPAQ media and enable Server persistence for the 720 KiB rail.',
            );
          const label = 'Private 720 KiB companion';
          const personal = page.getByRole('region', {
            name: 'Personal Floppy Library',
            exact: true,
          });
          const button = (name: string) => personal.getByRole('button', { name, exact: true });
          await activate('Media Bay');
          await bay.getByRole('button', { name: 'Personal Floppy Library', exact: true }).click();
          await button('Import RAW').click();
          await personal.getByLabel('Name', { exact: true }).fill(label);
          await personal.getByLabel('Format', { exact: true }).selectOption('720');
          await personal.getByLabel('RAW floppy image', { exact: true }).setInputFiles({
            name: 'disk2.img',
            mimeType: 'application/octet-stream',
            buffer: disk2.bytes,
          });
          await personal.getByLabel('Destination', { exact: true }).selectOption('both');
          await button('Create Copy').click();
          await personal.getByText('Local saved · Server saved', { exact: true }).waitFor();
          const downloads = ['Export Local Image', 'Export Server Image'];
          for (const action of downloads) {
            const pending = page.waitForEvent('download');
            await button(action).click();
            expect(await readFile(await (await pending).path())).toEqual(disk2.bytes);
          }
          await personal.getByLabel('Drive', { exact: true }).selectOption('1');
          await button('Insert').click();
          await bay.getByText(`${label} · personal`, { exact: true }).waitFor();
        }
        await insert(floppyName);
        await activate('Machine Control');
        const initializing = performance.now();
        await page.getByRole('button', { name: 'Start', exact: true }).click();
        await vi.waitFor(
          async () => expect(await page.getByLabel('Machine state').textContent()).toBe('Running'),
          { timeout: 60_000 },
        );
        const startedAt = new Date().toISOString();
        const marker = randomUUID().replaceAll('-', '').slice(0, 12);
        const metrics: Record<string, number> = {
          startToRunningMs: Math.round(performance.now() - initializing),
        };
        if (!baseline) {
          const runtimeFrame = page.locator('.wb-desktop iframe');
          await runtimeFrame.evaluate((frame) =>
            frame.setAttribute('data-session-probe', 'running'),
          );
          await activate('Media Browser');
          await mediaBrowser.getByLabel('Search').fill(floppyName);
          await mediaBrowser.getByRole('row', { name: floppyName, exact: true }).waitFor();
          await mediaBrowser.getByText('Media Properties', { exact: true }).click();
          await mediaBrowser.getByLabel('Search').fill('');
          expect(await runtimeFrame.getAttribute('data-session-probe')).toBe('running');
          expect(await page.getByLabel('Machine state').textContent()).toBe('Running');
          await activate('Machine Control');
        }
        if (nvramFixture) {
          expect(launch.runtime.nvramCodec).toBe(PCX86_NVRAM_CODEC);
          await verifyWorkbenchNvram(
            browser,
            page,
            appOrigin,
            vmPath,
            apiPath,
            launch.storageIdentity!.vmId,
            admin,
          );
          await page.goto(`${appOrigin}${vmPath}`);
          await page.getByRole('button', { name: 'Publish VM', exact: true }).click();
          await page.getByRole('link', { name: 'View public page', exact: true }).waitFor();
          const anonymous = new TestClient(context.app);
          const publicDetail = await anonymous.get(`/catalog${vmPath}?view=unified`);
          expect(publicDetail.statusCode, publicDetail.body).toBe(200);
          expect(publicDetail.json()).toMatchObject({
            hardware: { cpu: 80286, video: 'CGA' },
            mainImage: { id: expect.any(String) },
          });
          expect(publicDetail.json()).not.toHaveProperty('nvramCapability');
          expect(
            (await anonymous.get(`${apiPath}/nvram/${launch.storageIdentity!.vmId}`)).statusCode,
          ).toBe(401);
          await page.getByRole('button', { name: 'Make private', exact: true }).click();
          await page.getByRole('button', { name: 'Publish VM', exact: true }).waitFor();
          return;
        }
        await installAndBootReferenceDos(page, font.rawPayload, dosScenario.dos, {
          abi3: true,
          marker,
          resumeSetup: isDeskpro,
          bootFloppyOnly: keyboardOnly,
          fontLayouts,
          companion720: compaqPersonal,
          saveLocal: !!baseline || (!serverPersistenceE2e && dosMachine !== 'deskpro'),
          saveServer: serverPersistenceE2e && !baseline,
          hybridHdd,
          personalMedia: personalE2e && dosMachine === 'at',
          crossVm,
          metrics,
          ...(deviceScenario === 'optical' && { device: { kind: 'optical' as const } }),
          ...(deviceScenario === 'audio' && {
            device: {
              kind: 'audio' as const,
              waitForSignal: async (mode) => {
                await activate('Display');
                const display = page.getByRole('region', { name: 'Display', exact: true });
                await display.locator('summary', { hasText: /^Audio$/ }).press('Enter');
                const requestGesture = display.getByRole('button', {
                  name: 'Enable Audio',
                  exact: true,
                });
                const frame = page
                  .frames()
                  .find((frame) => frame.url().startsWith(`${runtime?.origin}/`));
                if (!frame) throw new Error('The isolated audio frame is missing');
                if (await requestGesture.isVisible()) {
                  await requestGesture.click();
                  const enable = frame.getByRole('button', {
                    name: 'Enable guest audio',
                    exact: true,
                  });
                  if (await enable.isVisible()) await enable.click();
                }
                await frame.waitForFunction(
                  () => Number(Reflect.get(globalThis, 'b5f5ReadAudioPeak')?.()) > 0.02,
                  undefined,
                  { timeout: 12_000 },
                );
                const peak = await frame.evaluate(() =>
                  Number(Reflect.get(globalThis, 'b5f5ReadAudioPeak')?.()),
                );
                expect(peak).toBeGreaterThan(0.02);
                metrics[`${mode}Peak`] = peak;
              },
            },
          }),
        });
        if (opticalIso) {
          expect(Math.max(...opticalReads)).toBeGreaterThan(500 * 1024 ** 2);
          async function hashFile(path: string) {
            const hash = createHash('sha256');
            for await (const chunk of createReadStream(path)) hash.update(chunk);
            return hash.digest('hex');
          }
          expect(
            await hashFile(
              join(
                mediaRoot,
                'software-library',
                'Synthetic title',
                'Synthetic release',
                'Synthetic edition',
                'Synthetic media set',
                opticalName,
              ),
            ),
          ).toBe(await hashFile(opticalIso));
        }
        if (deviceScenario && process.env.EMUCAT_B5_DOS_EVIDENCE) {
          await activate('Display');
          await page.screenshot({
            path: join(process.env.EMUCAT_B5_DOS_EVIDENCE, `${deviceScenario}-cold-boot.png`),
          });
        }
        if (keyboardObserver) {
          const model = definition.components.find((part) => part.type === 'keyboard')?.model;
          if (model !== 'us83' && model !== 'us84' && model !== 'us101' && model !== 'iso102')
            throw new Error('Expected a supported input model for the DOS keyboard check');
          await verifyDosWorkbenchKeyboard(page, model, keyboardObserver.takeInputReplies);
        }
        if (keyboardOnly) {
          expect(keyboardObserver).toBeDefined();
          page.once('dialog', (dialog) => dialog.accept());
          await page.getByRole('button', { name: 'Close Session' }).click();
          await page.waitForURL(`${appOrigin}${vmPath}`);
          return;
        }
        if (baseline && builtCandidate) {
          async function readLocalMarker() {
            await page.goto(`${appOrigin}${vmPath}`);
            await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
            await page.getByRole('button', { name: 'Start', exact: true }).click();
            await installAndBootReferenceDos(page, font.rawPayload, 'at', {
              abi3: true,
              marker,
              readExisting: { personalFloppy: false },
            });
            page.once('dialog', (dialog) => dialog.accept());
            await page.getByRole('button', { name: 'Close Session' }).click();
            await page.waitForURL(`${appOrigin}${vmPath}`);
          }
          const original = served!;
          page.once('dialog', (dialog) => dialog.accept());
          await page.getByRole('button', { name: 'Close Session' }).click();
          await page.waitForURL(`${appOrigin}${vmPath}`);
          served = undefined;
          await original.close();
          const checkpoint = await restoreBrowserFixture(
            process.env.EMUCAT_B5B_BACKUP_CONTAINER!,
            context,
            work,
            mediaRoot,
            true,
          );
          try {
            const migration = await builtCandidate.migrate(context.database.options);
            expect(migration.applied).toEqual(['0032_browser_server_media']);
            await expect(baseline.migrate(context.database.options)).rejects.toThrow(
              'Database has unknown migration 0032_browser_server_media',
            );
            const next = await builtCandidate.build({
              readiness: async () => ({ database: 'ok', migrations: 'ok' }),
              authenticateAgent: async () => null,
              browser: context.dependencies,
            });
            served = next;
            await next.ready();
            const upgradedAdmin = new TestClient(next);
            expect((await upgradedAdmin.login('admin', ADMIN_PASSWORD)).statusCode).toBe(200);
            const upgraded = constructionBrowserLaunchSchema.parse(
              (await upgradedAdmin.get(`${apiPath}/launch`)).json(),
            );
            expect(upgraded.storageIdentity).toEqual(launch.storageIdentity);
            expect(upgraded.serverPersistence).toBe(true);
            expect(
              (
                await upgradedAdmin.get(`${apiPath}/server-media/${upgraded.storageIdentity!.vmId}`)
              ).json(),
            ).toEqual({ state: 'absent', revision: null });
            frontend = builtCandidate.web;
            await readLocalMarker();
            await next.close();
            expect(await baseline.migrate(checkpoint.database.options)).toMatchObject({
              applied: [],
            });
            const recovered = await baseline.build({
              readiness: async () => ({ database: 'ok', migrations: 'ok' }),
              authenticateAgent: async () => null,
              browser: {
                ...context.dependencies,
                pool: checkpoint.pool,
                browserLibraryMediaRoot: checkpoint.root,
              },
            });
            served = recovered;
            frontend = baseline.web;
            await recovered.ready();
            const recoveredAdmin = new TestClient(recovered);
            expect((await recoveredAdmin.login('admin', ADMIN_PASSWORD)).statusCode).toBe(200);
            const recoveredLaunch = constructionBrowserLaunchSchema.parse(
              (await recoveredAdmin.get(`${apiPath}/launch`)).json(),
            );
            expect(recoveredLaunch.storageIdentity).toEqual(launch.storageIdentity);
            expect(recoveredLaunch.serverPersistence).toBeUndefined();
            await readLocalMarker();
          } finally {
            await served?.close();
            served = undefined;
            await checkpoint.close();
          }
          return;
        }
        if (serverPersistenceE2e) {
          const diskPath = `${apiPath}/server-media/${launch.storageIdentity!.vmId}`;
          const stored = await admin.get(diskPath);
          expect(stored.statusCode, stored.body).toBe(200);
          expect(stored.json()).toMatchObject({
            state: 'available',
            value: { size: dosScenario.chs.reduce<number>((size, value) => size * value, 1) },
          });
          Object.assign(metrics, await sampleBrowserStorage(browser, page));
        }
        await page.getByRole('button', { name: 'Capture Screenshot' }).click();
        const screenshotUpload = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === `/api/v1${apiPath}/screenshots`,
          { timeout: 15_000 },
        );
        await page.getByRole('button', { name: 'Save to Gallery' }).click();
        const screenshotResponse = await screenshotUpload;
        expect(screenshotResponse.ok(), await screenshotResponse.text()).toBe(true);
        await vi.waitFor(async () => {
          expect(
            browserVmDetailSchema.parse((await admin.get(apiPath)).json()).gallery,
          ).toHaveLength(1);
        });
        const assetUrl = `${appOrigin}/api/v1${apiPath}/construction-assets/firmware/${video.use}`;
        expect((await page.request.get(assetUrl)).status()).toBe(200);
        await context.pool.execute(
          'UPDATE user_sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?',
          [sessionId],
        );
        expect(await page.getByLabel('Machine state').textContent()).toBe('Running');
        expect((await page.request.get(assetUrl)).status()).toBe(401);
        const relogin = await page.request.post(`${appOrigin}/api/v1/auth/login`, {
          data: { username: 'admin', password: ADMIN_PASSWORD },
        });
        expect(relogin.status()).toBe(200);
        await page.getByRole('button', { name: 'Stop', exact: true }).click();
        await vi.waitFor(async () =>
          expect(await page.getByLabel('Machine state').textContent()).toBe('Stopped'),
        );
        page.once('dialog', (dialog) => dialog.accept());
        await page.getByRole('button', { name: 'Close Session' }).click();
        await page.waitForURL(`${appOrigin}${vmPath}`);
        expect(await page.locator('iframe[title="PCx86 guest display"]').count()).toBe(0);
        if (crossVm) {
          if (!serverPersistenceE2e || !personalE2e || hybridHdd || dosMachine !== 'at')
            throw new Error(
              'Cross-VM floppy verification requires the IBM AT personal-media scenario.',
            );
          async function floppyRevision() {
            const list = await admin.get('/browser/personal-media');
            expect(list.statusCode, list.body).toBe(200);
            const row = personalServerListSchema
              .parse(list.json())
              .items.find(({ media }) => media.label === 'Ejected marker');
            if (!row) throw new Error('The saved Server floppy was not found');
            return row;
          }
          const before = await floppyRevision();
          const secondVm = `${vmName} Second`;
          const secondPath = `/vms/pcjs/${encodeURIComponent(secondVm)}`;
          const target = await admin.request({
            method: 'POST',
            url: '/browser/vms',
            payload: {
              emulatorType: 'pcjs',
              vmName: secondVm,
              displayName: null,
              description: null,
              hardware: review.attach,
              constructionDigest: definition.digest,
              diskTemplateId: disk!.templateId,
            },
          });
          expect(target.statusCode, target.body).toBe(201);
          const secondLaunch = constructionBrowserLaunchSchema.parse(
            (await admin.get(`/browser${secondPath}/launch`)).json(),
          );
          expect(secondLaunch.storageIdentity?.vmId).not.toBe(launch.storageIdentity!.vmId);
          await page.goto(`${appOrigin}${secondPath}`);
          await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
          await page
            .getByRole('region', { name: 'Media Bay', exact: true })
            .getByRole('button', { name: 'Browse Media', exact: true })
            .click();
          const browserTool = page.getByRole('region', { name: 'Media Browser', exact: true });
          await browserTool
            .getByRole('combobox', { name: 'View', exact: true })
            .selectOption('images');
          await browserTool.getByRole('row', { name: floppyName, exact: true }).click();
          await browserTool.getByRole('button', { name: 'Insert', exact: true }).click();
          await page.getByText(`${floppyName} · write protected`).waitFor();
          await page
            .locator('.wb-taskbar')
            .getByRole('button', { name: 'Machine Control', exact: true })
            .click();
          await page.getByRole('button', { name: 'Start', exact: true }).click();
          await installAndBootReferenceDos(page, font.rawPayload, dosScenario.dos, {
            abi3: true,
            reuseFloppy: { original: `${marker}a`, updated: `${marker}x` },
          });
          const after = await floppyRevision();
          expect(after.media).toEqual(before.media);
          expect(after.revision).not.toBe(before.revision);
          expect(after.sha256).not.toBe(before.sha256);
          expect(
            (
              await viewer.get(
                `/browser/personal-media/${after.media.id}/revision/${after.revision}`,
              )
            ).statusCode,
          ).toBe(404);
          await page.getByRole('button', { name: 'Close Session' }).click();
          await page.waitForURL(`${appOrigin}${secondPath}`);
          await page.goto(`${appOrigin}${vmPath}`);
          await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
          await page.getByRole('button', { name: 'Start', exact: true }).click();
          await installAndBootReferenceDos(page, font.rawPayload, dosScenario.dos, {
            abi3: true,
            readExisting: { personalFloppy: false },
            reuseFloppy: { original: `${marker}x` },
          });
          metrics.crossVmFloppyRoundTrip = 1;
        }
        const backupContainer = process.env.EMUCAT_B5B_BACKUP_CONTAINER;
        if (hybridHdd) {
          const otherProfile = await browser.newContext({ viewport: { width: 1440, height: 900 } });
          try {
            const another = await otherProfile.newPage();
            expect(
              (
                await another.request.post(`${appOrigin}/api/v1/auth/login`, {
                  data: { username: 'admin', password: ADMIN_PASSWORD },
                })
              ).status(),
            ).toBe(200);
            await another.goto(`${appOrigin}${vmPath}`);
            await another.getByRole('link', { name: 'Open Workbench', exact: true }).click();
            const started = performance.now();
            await another.getByRole('button', { name: 'Start', exact: true }).click();
            await installAndBootReferenceDos(another, font.rawPayload, dosScenario.dos, {
              abi3: true,
              marker,
              resumeSetup: isDeskpro,
              fontLayouts,
              readExisting: { personalFloppy: false },
            });
            metrics.freshProfileReadbackMs = Math.round(performance.now() - started);
          } finally {
            await otherProfile.close();
          }
        }
        if (serverPersistenceE2e && backupContainer) {
          await page.context().close();
          served = undefined;
          await context.app.close();
          const backupAt = performance.now();
          const restored = await restoreBrowserFixture(backupContainer, context, work, mediaRoot);
          Object.assign(metrics, restored.metrics);
          metrics.backupAndRestoreMs = Math.round(performance.now() - backupAt);
          let fresh: Awaited<ReturnType<typeof browser.newContext>> | undefined;
          try {
            served = await context.buildAnother({
              pool: restored.pool,
              browserEmulationEnabled: true,
              browserServerPersistenceEnabled: true,
              browserLibraryMediaRoot: restored.root,
              browserConstructionRuntime: verified,
              publicOrigin: appOrigin,
            });
            await served.ready();
            if (!baseline) {
              const restoredAdmin = new TestClient(served);
              restoredAdmin.cookie = admin.cookie;
              restoredAdmin.csrfToken = admin.csrfToken;
              vi.setSystemTime(Date.now() + 65_000);
              try {
                const started = await restoredAdmin.request({
                  method: 'POST',
                  url: '/browser/software/scans',
                  payload: { verify: true },
                });
                expect(started.statusCode, started.body).toBe(202);
                const { id } = started.json<{ id: string }>();
                await vi.waitFor(
                  async () => {
                    const view = browserSoftwareOverviewSchema.parse(
                      (await restoredAdmin.get('/browser/software/overview')).json(),
                    );
                    expect(view.scans.find((entry) => entry.id === id)).toMatchObject({
                      status: 'completed',
                      counts: { newItems: 0, modified: 0, orphaned: 0 },
                    });
                  },
                  { timeout: 10_000 },
                );
              } finally {
                vi.useRealTimers();
              }
            }
            fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            const second = await fresh.newPage();
            expect(
              (
                await second.request.post(`${appOrigin}/api/v1/auth/login`, {
                  data: { username: 'admin', password: ADMIN_PASSWORD },
                })
              ).status(),
            ).toBe(200);
            await second.goto(`${appOrigin}${vmPath}`);
            await second.getByRole('link', { name: 'Open Workbench', exact: true }).click();
            await second.getByRole('button', { name: 'Start', exact: true }).click();
            await installAndBootReferenceDos(second, font.rawPayload, dosScenario.dos, {
              abi3: true,
              marker,
              resumeSetup: isDeskpro,
              fontLayouts,
              metrics,
              readExisting: {
                personalFloppy: personalE2e && dosMachine === 'at',
                ...(crossVm ? { floppyMarker: `${marker}x` } : {}),
              },
            });
          } finally {
            await fresh?.close();
            await served?.close();
            served = undefined;
            await restored.close();
          }
        }
        if (serverPersistenceE2e) console.info('Real ABI 3 server media measurements', metrics);
        const output = process.env.EMUCAT_B5_DOS_EVIDENCE;
        if (output)
          await writeFile(
            join(output, `l3-workbench-${dosMachine}-${marker}.json`),
            JSON.stringify({
              version: 1,
              procedure: 'pcx86-abi3-pc-dos-workbench-v1',
              environment: {
                platform: process.platform,
                arch: process.arch,
                node: process.version,
                browser: browser.version(),
              },
              runtime: {
                archiveSha256: pin.archiveSha256,
                profileSha256: pin.profile.sha256,
                sourceRevision: pin.sourceRevision,
              },
              startedAt,
              finishedAt: new Date().toISOString(),
              metrics,
              attempt: {
                level: 'L3',
                result: 'passed',
                sourceRoot: definition.source.root,
                definitionDigest: definition.digest,
                membership: review.attach,
                firmware: evidence.entries[0]!.firmware,
                primaryDisk: disk,
                floppySha256: sha256(floppy),
                media: extras.map(({ name, capacity, bytes }) => ({
                  name,
                  chs: browserFloppyShapes[capacity],
                  sha256: sha256(bytes),
                })),
                observation:
                  'read-only floppy, FDISK, FORMAT, marker readback after cold capture, gallery and disposal',
              },
            }),
            { flag: 'wx', mode: 0o600 },
          );
        return;
      }
      await seedSoftware(admin);
      const compiled = await verifyConstructionPackage(
        JSON.parse(await readFile(inventory!, 'utf8')),
      );
      const dual = compiled.definitions.find(
        ({ source }) => source.root === 'machines/pcx86/ibm/5150/dual/64kb/machine.xml',
      );
      if (!dual) throw new Error('The historical inventory is missing the dual-display definition');
      const hardware = await attach(context, mediaRoot, dual, 'Historical dual display');
      const vmName = 'Dual display test VM';
      const data = {
        emulatorType: 'pcjs',
        vmName,
        displayName: null,
        description: null,
        hardware,
        constructionDigest: dual.digest,
        diskTemplateId: null,
      };
      const denied = await admin.request({ method: 'POST', url: '/browser/vms', payload: data });
      expect(denied.statusCode, denied.body).toBe(409);
      expect(denied.body).toContain('qualification_pending');
      const approve = (
        membership: typeof hardware,
        definitionDigest: string,
        archiveSha256: string,
        qualification = 'experimental',
      ) =>
        admin.request({
          method: 'POST',
          url: `/admin/browser-library/hardware/profiles/${membership.profileId}/revisions/${membership.revision}/tuples/${membership.tupleId}/construction-qualification`,
          payload: {
            definitionDigest,
            archiveSha256,
            profileSha256: pin.profile.sha256,
            qualification,
            evidenceKind: 'automated',
            evidence: 'Test-only synthetic ROM. Not production qualification evidence.',
          },
        });
      const approveDual = (archiveSha256: string, qualification?: string) =>
        approve(hardware, dual.digest, archiveSha256, qualification);
      expect((await approveDual('0'.repeat(64))).statusCode).toBe(204);
      expect(
        (await admin.request({ method: 'POST', url: '/browser/vms', payload: data })).statusCode,
      ).toBe(409);
      expect((await approveDual(pin.archiveSha256)).statusCode).toBe(204);
      const profile = await admin.get(
        `/admin/browser-library/hardware/profiles/${hardware.profileId}`,
      );
      expect(profile.statusCode, profile.body).toBe(200);
      expect(browserHardwareProfileDetailSchema.parse(profile.json()).tuples[0]).toMatchObject({
        qualification: 'inventoried',
        constructions: [
          {
            digest: dual.digest,
            qualificationReview: { qualification: 'experimental' },
            qualificationScope: {
              archiveSha256: pin.archiveSha256,
              profileSha256: pin.profile.sha256,
            },
          },
        ],
      });

      browser = await launchChromium(tls);
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { takeInputReplies, diskSignatures } = await observeRuntime(page);
      const login = await page.request.post(`${appOrigin}/api/v1/auth/login`, {
        data: { username: 'admin', password: ADMIN_PASSWORD },
      });
      expect(login.status()).toBe(200);
      async function createInCreator(name: string, membership: typeof hardware) {
        await page.goto(`${appOrigin}/browser-vms/new`);
        await page.getByLabel('VM name').fill(name);
        await page.getByLabel('Hardware family').selectOption('fixture/construction');
        await page
          .getByLabel('Configuration', { exact: true })
          .selectOption(
            `${membership.profileId}/${membership.revision}/${membership.tupleId}/abi3`,
          );
        await page.getByRole('button', { name: 'Create private VM' }).click();
        const path = `/vms/pcjs/${encodeURIComponent(name)}`;
        await page.waitForURL(`${appOrigin}${path}`);
        return path;
      }
      const identity = await createInCreator(vmName, hardware);
      const retry = await admin.request({ method: 'POST', url: '/browser/vms', payload: data });
      expect(retry.statusCode, retry.body).toBe(200);
      const vmApi = `/browser${identity}`;
      const launchResponse = await admin.get(`${vmApi}/launch`);
      expect(launchResponse.statusCode, launchResponse.body).toBe(200);
      const launch = constructionBrowserLaunchSchema.parse(launchResponse.json());
      expect(launch.binding).toEqual({ ...hardware, definitionDigest: dual.digest });
      const use = launch.firmware[0]!;
      const firmwareUrl = `${vmApi}/construction-assets/firmware/${use.use}`;
      const privateBytes = await admin.get(firmwareUrl);
      expect(privateBytes.statusCode).toBe(200);
      expect(privateBytes.headers['cache-control']).toBe('no-store');
      expect(sha256(privateBytes.rawPayload)).toBe(use.decoded.sha256);
      expect(
        (
          await admin.request({
            method: 'GET',
            url: firmwareUrl,
            headers: { origin: runtime.origin, 'sec-fetch-site': 'cross-site' },
          })
        ).statusCode,
      ).toBe(403);
      expect((await new TestClient(context.app).get(firmwareUrl)).statusCode).toBe(401);
      await context.pool.execute(
        "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, 'other', 'Other', 'user', ?)",
        [randomUUID(), await context.dependencies.passwords.hash('other-fixture-password')],
      );
      const other = new TestClient(context.app);
      expect((await other.login('other', 'other-fixture-password')).statusCode).toBe(200);
      expect((await other.get(firmwareUrl)).statusCode).toBe(404);
      expect((await other.get(`${vmApi}/launch`)).statusCode).toBe(404);

      await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
      const machine = page.getByLabel('Machine state');
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 20_000,
      });
      const frame = page.locator('iframe[title="PCx86 guest display"]');
      const canvas = frame.contentFrame().locator('#guest canvas');
      async function expectCanvas(width: number, height: number) {
        await vi.waitFor(async () => {
          expect(await canvas.getAttribute('width', { timeout: 1_000 })).toBe(String(width));
          expect(await canvas.getAttribute('height', { timeout: 1_000 })).toBe(String(height));
        });
      }
      const src = await frame.getAttribute('src');
      expect(src).toMatch(/session=[a-f0-9]{32}$/);
      const displaySelect = page.getByRole('combobox', { name: 'Display', exact: true });
      expect(
        await displaySelect
          .locator('option')
          .evaluateAll((options) => options.map((option) => option.getAttribute('value'))),
      ).toEqual(['videoMDA', 'videoCGA']);
      await displaySelect.selectOption('videoMDA');
      await expectCanvas(1440, 900);
      await displaySelect.selectOption('videoCGA');
      await expectCanvas(1280, 800);
      expect(await frame.getAttribute('src')).toBe(src);

      await expectRunningDisplayContinuity(page);

      await page.getByRole('button', { name: 'Capture Screenshot' }).click();
      await page.getByRole('button', { name: 'Save to Gallery' }).click();
      await page
        .getByLabel('Machine Control')
        .getByText('Screenshot saved to the VM gallery.')
        .waitFor();

      const mounts = await admin.get(`${vmApi}/library`);
      expect(mounts.statusCode, mounts.body).toBe(200);
      expect(mounts.json()).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            image: expect.objectContaining({
              name: 'Compatible test floppy',
              capacity: 360,
              compatibleDrives: [0, 1],
            }),
          }),
          expect.objectContaining({
            image: expect.objectContaining({
              name: 'Equal length, wrong geometry',
              capacity: null,
              compatibleDrives: [],
            }),
          }),
        ]),
      });
      const incompatible = mounts
        .json<{ items: { image: { name: string; id: string } }[] }>()
        .items.find(({ image }) => image.name.startsWith('Equal'));
      expect((await admin.get(`${vmApi}/library/${incompatible?.image.id}`)).statusCode).toBe(422);
      const task = (name: string) =>
        page.locator('.wb-taskbar').getByRole('button', { name, exact: true });
      await task('Media Bay').click();
      await page.getByRole('button', { name: 'Browse Media' }).click();
      await page.getByRole('combobox', { name: 'View', exact: true }).selectOption('images');
      await page.getByRole('row', { name: 'Compatible test floppy', exact: true }).click();
      await page.getByRole('button', { name: 'Insert', exact: true }).click();
      await page
        .getByLabel('Media Bay')
        .getByText('Compatible test floppy · write protected')
        .waitFor();
      await task('Machine Control').click();
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
        timeout: 15_000,
      });
      expect(await frame.count()).toBe(0);
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 15_000,
      });
      expect(await frame.getAttribute('src')).not.toBe(src);
      await page
        .getByLabel('Media Bay')
        .getByText('Compatible test floppy · write protected')
        .waitFor();
      await task('Media Bay').click();
      await page.getByRole('button', { name: /^Eject A/ }).click();
      await page
        .getByLabel('Media Bay')
        .getByText('Compatible test floppy · write protected')
        .waitFor({ state: 'hidden' });
      await task('Machine Control').click();
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
        timeout: 15_000,
      });
      expect((await approveDual(pin.archiveSha256, 'unsupported')).statusCode).toBe(204);
      expect((await admin.get(`${vmApi}/launch`)).statusCode).toBe(503);

      const deskpro = compiled.definitions.find(
        ({ source }) => source.root === 'machines/pcx86/compaq/deskpro386/cga/640kb/machine.xml',
      );
      if (!deskpro) throw new Error('The historical inventory is missing the COMPAQ definition');
      const deskproHardware = await attach(
        context,
        mediaRoot,
        deskpro,
        'Historical COMPAQ Deskpro 386',
        true,
      );
      expect((await approve(deskproHardware, deskpro.digest, pin.archiveSha256)).statusCode).toBe(
        204,
      );
      const deskproName = 'COMPAQ disk test VM';
      const created = await admin.request({
        method: 'POST',
        url: '/browser/vms',
        payload: {
          ...data,
          vmName: deskproName,
          hardware: deskproHardware,
          constructionDigest: deskpro.digest,
          diskTemplateId: 'compaq-type-5',
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const deskproIdentity = `/vms/pcjs/${encodeURIComponent(deskproName)}`;
      const deskproLaunch = constructionBrowserLaunchSchema.parse(
        (await admin.get(`/browser${deskproIdentity}/launch`)).json(),
      );
      expect(deskproLaunch.media.hardDisk).toMatchObject({
        table: 'COMPAQ',
        slots: [
          { index: 0, selectable: true, selected: { id: 'compaq-type-5', chs: [940, 6, 17, 512] } },
          { index: 1, selectable: false, selected: null },
        ],
      });
      await page.goto(`${appOrigin}${deskproIdentity}`);
      await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
      let diskRequests = 0;
      page.on('request', (request) => {
        if (new URL(request.url()).pathname.endsWith('/construction-assets/disk')) diskRequests++;
      });
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 20_000,
      });
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Paused'));
      await page.getByRole('button', { name: 'Resume', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'));
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
        timeout: 20_000,
      });
      expect(await frame.count()).toBe(0);
      expect(diskRequests).toBe(1);
      expect(await diskSignatures()).toEqual(['blank']);
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 20_000,
      });
      expect(diskRequests).toBe(1);
      expect(await diskSignatures()).toEqual(['blank', 'written']);
      page.once('dialog', (dialog) => dialog.accept());
      await page.getByRole('button', { name: 'Close Session', exact: true }).click();
      await page.waitForURL(`${appOrigin}${deskproIdentity}`);
      expect(await frame.count()).toBe(0);
      await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
        timeout: 20_000,
      });
      expect(diskRequests).toBe(2);
      expect(await diskSignatures()).toEqual(['blank', 'written', 'blank']);
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
        timeout: 20_000,
      });

      const representatives = [
        ['ibm/5150/cga/256kb', 'IBM PC 5150 CGA', 'cga', 1280, 800],
        ['ibm/5160/cga/640kb', 'IBM XT 5160 CGA', 'cga', 1280, 800],
        ['ibm/5170/cga/1024kb/rev3', 'IBM AT 5170 CGA', 'cga', 1280, 800],
        ['ibm/5160/ega/640kb', 'IBM XT 5160 EGA', 'ega', 1280, 700],
        ['compaq/deskpro386/vga/2048kb', 'COMPAQ DeskPro 386 VGA', 'vga', 1280, 960],
        ['ibm/5150/mda/256kb', 'IBM PC 5150 MDA', 'mda', 1440, 900],
        ['ibm/5160/cga/640kb/mouse', 'IBM XT 5160 serial mouse', 'cga', 1280, 800],
      ] as const;
      for (const [root, name, model, width, height] of representatives) {
        const definition = compiled.definitions.find(
          ({ source }) => source.root === `machines/pcx86/${root}/machine.xml`,
        );
        if (!definition) throw new Error(`Missing historical definition: ${root}`);
        const membership = await attach(context, mediaRoot, definition, name);
        expect((await approve(membership, definition.digest, pin.archiveSha256)).statusCode).toBe(
          204,
        );
        const path = await createInCreator(name, membership);
        const response = await admin.get(`/browser${path}/launch`);
        expect(response.statusCode, response.body).toBe(200);
        const descriptor = constructionBrowserLaunchSchema.parse(response.json());
        expect(descriptor.binding).toEqual({ ...membership, definitionDigest: definition.digest });
        const displays = descriptor.definition.components.filter(({ type }) => type === 'video');
        expect(displays).toMatchObject([{ model, screenWidth: width, screenHeight: height }]);
        await page.getByRole('link', { name: 'Open Workbench', exact: true }).click();
        await page.getByRole('button', { name: 'Start', exact: true }).click();
        await vi.waitFor(async () => expect(await machine.textContent()).toBe('Running'), {
          timeout: 20_000,
        });
        await expectCanvas(width, height);
        expect(await displaySelect.count()).toBe(0);
        if (root === 'ibm/5160/cga/640kb/mouse' || root === 'ibm/5170/cga/1024kb/rev3') {
          const mouseActive = root.endsWith('/mouse');
          const display = page.getByRole('application', { name: 'Guest display' });
          await display.focus();
          await page
            .getByText(
              `${mouseActive ? 'Keyboard and mouse' : 'Keyboard'} captured; Shift+Esc releases`,
              { exact: false },
            )
            .waitFor();
          const input: InputReply[] = [];
          const bounds = await display.boundingBox();
          if (!bounds) throw new Error('Expected a visible guest display');
          const x = Math.floor(bounds.x + bounds.width / 2);
          const y = Math.floor(bounds.y + bounds.height / 2);
          await page.mouse.click(x, y);
          await page.mouse.move(x + 8, y + 5);
          await page.keyboard.press('KeyA');
          await page.keyboard.press('ControlRight');
          await page.keyboard.press('Shift+Escape');
          await vi.waitFor(async () => {
            input.push(...(await takeInputReplies()));
            expect(input).toEqual(
              expect.arrayContaining([
                { command: 'scan', payload: [0x1e], ok: true },
                { command: 'scan', payload: [0x9e], ok: true },
              ]),
            );
            expect(input.at(-1)).toMatchObject({ command: 'releaseAll', ok: true });
          });
          const mouse = input.filter(({ command }) => command === 'mouse');
          if (mouseActive) {
            expect(mouse).toEqual(
              expect.arrayContaining([
                { command: 'mouse', payload: { dx: 0, dy: 0, buttons: 1 }, ok: true },
                { command: 'mouse', payload: { dx: 0, dy: 0, buttons: 0 }, ok: true },
                { command: 'mouse', payload: { dx: 8, dy: 5, buttons: 0 }, ok: true },
              ]),
            );
          } else expect(mouse).toEqual([]);
          expect(input.map(({ payload }) => payload)).not.toContainEqual([0xe0, 0x1d]);
          await page
            .getByText('Focus the display to send keyboard input', { exact: false })
            .waitFor();
        }
        await page.getByRole('button', { name: 'Stop', exact: true }).click();
        await vi.waitFor(async () => expect(await machine.textContent()).toBe('Stopped'), {
          timeout: 20_000,
        });
        expect(await frame.count()).toBe(0);
      }
    } finally {
      try {
        await browser?.close();
        await runtime?.close();
        await context?.close();
      } finally {
        if (server?.exitCode === null && server.signalCode === null) {
          const exited = once(server, 'exit');
          server.kill();
          await exited;
        }
        gateway.close();
        await rm(work, { recursive: true, force: true });
      }
    }
  },
  personalE2e || hybridHdd || upgradeBaseline || parityRoot || requalifying || keyboardEvidence
    ? 420_000
    : 240_000,
);
