import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { z } from 'zod';
import { decodeRom, readBoundedFile, sha256 } from '../../browser-workbench/reference-package.js';

export const SOURCE_COMMIT = '7461b71afee6af4ff997d65602ef33b9d9ad28f4';
export const SOURCE_REPOSITORY = 'davidfriscia/pcjs';
export const B2_RUNTIME_DIGEST = '55b2b662433ea7493ebee490b235663c4a657c04eaa5129414b1dd809b3d1bac';
export const MAX_PACKAGE_BYTES = 24 * 1024 * 1024;
export const MAX_ORIGINAL_BYTES = 512 * 1024;
export const B2_PROFILE = 'profile-4d5f82a107deaefa1a1a';
export const B2_TUPLE = 'config-f8611ecfdd546471bc08';
export const PC_5150_TUPLE = 'config-9fbbe8a61850c1a18cd8';
export const XT_5160_TUPLE = 'config-82fd7b5061557fcf79ef';
export const B2_FIRMWARE = {
  bios: {
    path: 'machines/pcx86/ibm/5170/rom/bios/1985-11-15/ATBIOS-REV3.json5',
    decodedSha256: '872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d',
  },
  cga: {
    path: 'machines/pcx86/ibm/video/cga/IBM-CGA.json5',
    decodedSha256: '37527f661580e5a09710051cec67422abfadf31c61b841537a91e7f27be19304',
  },
} as const;

const inventoryPins = {
  'hardware-configurations': '524894de81ec30615ce25f9c33b2488b8e7a13d3ad7e9d523f8ec81f36a92bb3',
  'normalized-hardware-profiles':
    'd357e56178a020bed64381d583e891cdb590cb4af1c5d342d3ea05c87f4eed9b',
  'firmware-assets': '33118e5581a9f5c9a6bbf9f17e2a390d6b3a2a4a9fa23dc8d47985fb40324a93',
  'firmware-storage-summary': 'fed9feca13c07c2022bf584b651192e7d5ebd1ad10cc9b6420bbb618141dfe66',
  'hard-disk-geometries': '9b83215b352de645b6cd14b3c0c78129ec7da0be5ced61776c887aab3714dcf4',
  'inventory-summary': '23e0cfc842828eb7238d460353b224155c733c9ccdac1f15bb39bdc017bc6d47',
  'source-evidence': '0d3cbaf300d1d6de80f245160fbb25e81e8657724ad6e550b00dfe0d088db775',
  'unresolved-references': '44937f1c341e7c03786dd9118b5c966976481e94e4ce47b60e3de77f00efe837',
  'discovery-log': '687c442f886f7b6d6e71e9e780fcfe4b79e3b1de6162ddccf656d556159e3144',
  'firmware-dependencies': 'fdaa50de068650a7041349092267f46aaecd0fd2350dcf6bddb05a61fc9409bf',
  'hardware-disk-compatibility': 'f891bb6726f5eeb042fa0dc0e992209bb09f530d1c1762863b329669880a44f2',
  'b0-2-compatibility-matrix': '718cee490c6c34dc46977830eb03cc47462484e4856a1f2efc93e8c928957346',
} as const;
type InventoryName = keyof typeof inventoryPins;
export const inventoryNames = Object.keys(inventoryPins) as InventoryName[];
const supplementalCsv = new Set<InventoryName>([
  'firmware-dependencies',
  'hardware-disk-compatibility',
  'b0-2-compatibility-matrix',
]);
export const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const sourceCommitSchema = z.string().regex(/^[0-9a-f]{40}$/);
export const tupleIdSchema = z.string().regex(/^config-[a-f0-9]{20}$/);
export const profileIdSchema = z.string().regex(/^profile-[a-f0-9]{20}$/);
export const diskIdSchema = z.string().regex(/^(xt|at|compaq)-type-[0-9]{1,2}$/);
const positive = z.number().int().positive();
const geometry = z.tuple([
  positive.max(65535),
  positive.max(255),
  positive.max(255),
  positive.max(4096),
]);
const controller = z.enum(['AT', 'XT', 'COMPAQ']);
const diskSchema = z.looseObject({
  id: diskIdSchema,
  controller,
  drive_type: z.number().int().nonnegative(),
  chs: geometry,
  bytes: positive,
});
const profileSchema = z.looseObject({
  id: profileIdSchema,
  family: z
    .string()
    .max(64)
    .regex(/^[a-z0-9-]+\/[a-z0-9-]+$/),
  default: tupleIdSchema,
  members: z.array(tupleIdSchema).min(1),
  classification: z.enum([
    'CANDIDATE',
    'EXTENSION REQUIRED',
    'OUT OF SCOPE',
    'VALIDATED',
    'INVESTIGATION REQUIRED',
  ]),
});
const tupleSchema = z.looseObject({
  id: tupleIdSchema,
  family: z.string(),
  display_name: z.string().trim().min(1).max(160),
  manufacturer: z.string().nullable(),
  model: z.string().nullable(),
  runtime_versions: z.array(z.string()),
  normalized_profile: profileIdSchema,
  firmware: z.array(z.string()),
  hdc: z.array(
    z.looseObject({
      table: controller.nullable().optional(),
      drives: z.array(z.looseObject({ type: z.number().int().nullable().optional() })),
    }),
  ),
});
export const romFormat = z.enum(['bin', 'rom', 'hex', 'sdf', 'txt', 'json', 'json5']);
const firmwareSchema = z.looseObject({
  path: z.string().max(512),
  format: romFormat,
  referenced: z.boolean(),
  configurations: z.array(tupleIdSchema),
  availability: z.enum(['pinned Git blob', 'missing']),
  original_bytes: positive.max(MAX_ORIGINAL_BYTES).nullable(),
  original_sha256: digestSchema.nullable(),
  decoded_bytes: positive.max(MAX_ORIGINAL_BYTES).nullable(),
  decoded_sha256: digestSchema.nullable(),
});
export type Disk = z.infer<typeof diskSchema>;
export type Profile = z.infer<typeof profileSchema>;
export type Tuple = z.infer<typeof tupleSchema>;
export type Firmware = z.infer<typeof firmwareSchema>;

export function logicalDiskBytes(chs: unknown): number {
  const [c, h, s, b] = geometry.parse(chs);
  const bytes = c * h * s * b;
  if (!Number.isSafeInteger(bytes) || bytes > 512 * 1024 * 1024) {
    throw new Error('Disk geometry exceeds the browser disk template limit');
  }
  return bytes;
}

export function allowedFirmwarePath(path: string): boolean {
  return (
    path === 'software/pcx86/test/cpu/bin/test386.json' ||
    (path.startsWith('machines/pcx86/') &&
      path
        .split('/')
        .every((segment) => /^[a-z0-9_(),+. -]+$/i.test(segment) && !segment.startsWith('.')) &&
      romFormat.safeParse(path.split('.').at(-1)?.toLowerCase()).success)
  );
}

function inventoryFirmwarePath(path: string): boolean {
  return (
    allowedFirmwarePath(path) ||
    (path.startsWith('devices/pcx86/') &&
      allowedFirmwarePath(`machines/${path.slice('devices/'.length)}`))
  );
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected an object in hardware package');
  }
  return value as Record<string, unknown>;
}

function inventoryOf(input: unknown, pinned: boolean) {
  const candidate = object(input);
  if (Object.keys(candidate).length !== inventoryNames.length) {
    throw new Error('Unexpected hardware inventory documents');
  }
  const inventory = Object.fromEntries(
    inventoryNames.map((name) => {
      const value = candidate[name];
      if (
        value === undefined ||
        (pinned && sha256(Buffer.from(JSON.stringify(value))) !== inventoryPins[name])
      ) {
        throw new Error(`Unexpected pinned inventory digest: ${name}`);
      }
      return [name, value];
    }),
  ) as Record<InventoryName, unknown>;
  const profiles = z
    .array(profileSchema)
    .min(1)
    .max(512)
    .parse(inventory['normalized-hardware-profiles']);
  const tuples = z.array(tupleSchema).min(1).max(1024).parse(inventory['hardware-configurations']);
  const firmware = z.array(firmwareSchema).max(512).parse(inventory['firmware-assets']);
  const disks = z.array(diskSchema).max(256).parse(inventory['hard-disk-geometries']);
  const byId = <T extends { id: string }>(entries: T[]) =>
    new Map(entries.map((entry) => [entry.id, entry]));
  const profilesById = byId(profiles);
  const tuplesById = byId(tuples);
  const disksById = byId(disks);
  const firmwareByPath = new Map(firmware.map((entry) => [entry.path, entry]));
  if (
    profilesById.size !== profiles.length ||
    tuplesById.size !== tuples.length ||
    disksById.size !== disks.length ||
    firmwareByPath.size !== firmware.length
  )
    throw new Error('Duplicate hardware inventory identifier');
  for (const disk of disks) {
    if (
      logicalDiskBytes(disk.chs) !== disk.bytes ||
      disk.id !== `${disk.controller.toLowerCase()}-type-${disk.drive_type}`
    ) {
      throw new Error(`Inconsistent disk geometry: ${disk.id}`);
    }
  }
  for (const profile of profiles) {
    if (
      profile.members.length > 130 ||
      !profile.members.includes(profile.default) ||
      new Set(profile.members).size !== profile.members.length ||
      profile.members.some((id) => tuplesById.get(id)?.normalized_profile !== profile.id)
    )
      throw new Error(`Invalid observed tuples for profile: ${profile.id}`);
  }
  let firmwareBindings = 0;
  const diskBindings: {
    tupleId: string;
    controllerIndex: number;
    driveIndex: number;
    diskId: string;
  }[] = [];
  const unlinkedDriveSlots: typeof diskBindings = [];
  for (const tuple of tuples) {
    const profile = profilesById.get(tuple.normalized_profile);
    if (!profile?.members.includes(tuple.id) || profile.family !== tuple.family) {
      throw new Error(`Invalid profile for observed tuple: ${tuple.id}`);
    }
    if (
      tuple.firmware.length > 64 ||
      tuple.hdc.length > 16 ||
      tuple.hdc.some(({ drives }) => drives.length > 16) ||
      new Set(tuple.firmware).size !== tuple.firmware.length ||
      tuple.firmware.some((path) => !firmwareByPath.get(path)?.configurations.includes(tuple.id))
    )
      throw new Error(`Invalid firmware binding for observed tuple: ${tuple.id}`);
    firmwareBindings += tuple.firmware.length;
    for (const [controllerIndex, hdc] of tuple.hdc.entries()) {
      for (const [driveIndex, drive] of hdc.drives.entries()) {
        const diskId = `${hdc.table?.toLowerCase()}-type-${drive.type}`;
        (disksById.has(diskId) ? diskBindings : unlinkedDriveSlots).push({
          tupleId: tuple.id,
          controllerIndex,
          driveIndex,
          diskId,
        });
      }
    }
  }
  const b2 = tuplesById.get(B2_TUPLE);
  if (
    pinned &&
    (b2?.normalized_profile !== B2_PROFILE ||
      b2.runtime_versions.length !== 1 ||
      b2.runtime_versions[0] !== '2.30' ||
      b2.cpu !== 80286 ||
      b2.cpu_hz !== 8_000_000 ||
      b2.conventional_bytes !== 655_360 ||
      b2.extended_bytes !== 393_216 ||
      diskBindings
        .filter((binding) => binding.tupleId === B2_TUPLE)
        .map(({ diskId }) => diskId)
        .join() !== 'at-type-2' ||
      b2.firmware.length !== 2 ||
      Object.values(B2_FIRMWARE).some(
        ({ path, decodedSha256 }) =>
          !b2.firmware.includes(path) || firmwareByPath.get(path)?.decoded_sha256 !== decodedSha256,
      ))
  )
    throw new Error('Pinned inventory does not match the qualified B2 tuple');
  return {
    inventory,
    profiles,
    tuples,
    firmware,
    disks,
    firmwareBindings,
    diskBindings,
    unlinkedDriveSlots,
  };
}

export function firmwareId(path: string): string {
  return `firmware-${sha256(Buffer.from(path)).slice(0, 32)}`;
}

export function catalogFirmwareId(revision: string, path: string): string {
  return firmwareId(revision === SOURCE_COMMIT ? path : `${revision}:${path}`);
}

export function catalogTupleId(revision: string, id: string): string {
  return revision === SOURCE_COMMIT
    ? id
    : `config-${sha256(Buffer.from(`${revision}:${id}`)).slice(0, 20)}`;
}

function manifestFor(commit: string, inventory: Record<InventoryName, unknown>) {
  const pinned = commit === SOURCE_COMMIT;
  return {
    version: pinned ? 1 : 2,
    kind: 'emucat-pcjs-hardware-library',
    source: { repository: SOURCE_REPOSITORY, commit },
    inventoryDigests: pinned
      ? inventoryPins
      : Object.fromEntries(
          inventoryNames.map((name) => [
            name,
            sha256(Buffer.from(JSON.stringify(inventory[name]))),
          ]),
        ),
  };
}

function encoding(
  commit: string,
  inventory: Record<InventoryName, unknown>,
  payloads: Record<string, string>,
): Buffer {
  return Buffer.from(
    `${JSON.stringify({ ...manifestFor(commit, inventory), inventory, payloads })}\n`,
  );
}

export function verifyHardwarePackage(bytes: Buffer) {
  if (bytes.length === 0 || bytes.length > MAX_PACKAGE_BYTES)
    throw new Error('Hardware package size is invalid');
  const input = object(JSON.parse(bytes.toString('utf8')) as unknown);
  const commit = sourceCommitSchema.parse(object(input.source).commit);
  const pinned = commit === SOURCE_COMMIT;
  const data = inventoryOf(input.inventory, pinned);
  const encoded = object(input.payloads);
  const canonical = Object.create(null) as Record<string, string>;
  const originals = new Map<string, Buffer>();
  let originalBytes = 0;
  let referencedDecoded = 0;
  for (const entry of data.firmware) {
    if (!inventoryFirmwarePath(entry.path))
      throw new Error(`Unsafe firmware inventory path: ${entry.path}`);
    if (entry.availability === 'missing') {
      if (
        entry.original_sha256 !== null ||
        entry.original_bytes !== null ||
        entry.decoded_sha256 !== null ||
        entry.decoded_bytes !== null
      )
        throw new Error(`Missing firmware cannot declare available bytes: ${entry.path}`);
      continue;
    }
    const digest = digestSchema.parse(entry.original_sha256);
    const size = positive.max(MAX_ORIGINAL_BYTES).parse(entry.original_bytes);
    const text = encoded[digest];
    if (
      !allowedFirmwarePath(entry.path) ||
      !entry.path.toLowerCase().endsWith(`.${entry.format}`) ||
      typeof text !== 'string' ||
      text.length !== 4 * Math.ceil(size / 3)
    ) {
      throw new Error(`Invalid original firmware entry: ${entry.path}`);
    }
    const payload = originals.get(digest) ?? Buffer.from(text, 'base64');
    if (
      payload.length !== size ||
      payload.toString('base64') !== text ||
      sha256(payload) !== digest
    ) {
      throw new Error(`Original firmware failed integrity verification: ${entry.path}`);
    }
    if (
      entry.referenced &&
      (pinned ||
        ((entry.format === 'json' || entry.format === 'json5') && entry.decoded_sha256 !== null))
    ) {
      const decoded = decodeRom(
        payload,
        positive.max(MAX_ORIGINAL_BYTES).parse(entry.decoded_bytes),
      );
      if (sha256(decoded) !== entry.decoded_sha256) {
        throw new Error(`Decoded firmware failed integrity verification: ${entry.path}`);
      }
      referencedDecoded++;
    }
    originals.set(digest, payload);
    canonical[digest] = text;
    originalBytes += size;
  }
  if (!encoding(commit, data.inventory, canonical).equals(bytes)) {
    throw new Error('Package is not the canonical hardware manifest');
  }
  const readiness = { complete: 0, incomplete: 0, unsupported: 0, ambiguous: 0 };
  const classifications = new Map(
    data.profiles.map(({ id, classification }) => [id, classification]),
  );
  const unresolved = new Set(data.unlinkedDriveSlots.map(({ tupleId }) => tupleId));
  const firmwareByPath = new Map(data.firmware.map((entry) => [entry.path, entry]));
  for (const tuple of data.tuples) {
    const classification = classifications.get(tuple.normalized_profile);
    if (!tuple.runtime_versions.includes('2.30') || classification === 'OUT OF SCOPE')
      readiness.unsupported++;
    else if (classification === 'INVESTIGATION REQUIRED') readiness.ambiguous++;
    else if (
      unresolved.has(tuple.id) ||
      tuple.firmware.some((path) => {
        const asset = firmwareByPath.get(path);
        return asset?.availability !== 'pinned Git blob' || asset.decoded_sha256 === null;
      })
    )
      readiness.incomplete++;
    else readiness.complete++;
  }
  return {
    ...data,
    originals,
    preview: {
      source: { repository: SOURCE_REPOSITORY, commit },
      packageSha256: sha256(bytes),
      packageBytes: bytes.length,
      packageVersion: pinned ? 1 : 2,
      inventoryDocuments: inventoryNames,
      profiles: data.profiles.length,
      tuples: data.tuples.length,
      v2Tuples: data.tuples.filter((tuple) => tuple.runtime_versions.includes('2.30')).length,
      diskTemplates: data.disks.length,
      distinctGeometries: new Set(data.disks.map((disk) => disk.chs.join('/'))).size,
      diskBindings: data.diskBindings.length,
      unlinkedDriveSlots: data.unlinkedDriveSlots,
      firmwareBindings: data.firmwareBindings,
      localOriginals: data.firmware.filter((entry) => entry.availability === 'pinned Git blob')
        .length,
      originalBytes,
      distinctOriginals: originals.size,
      storedOriginalBytes: Array.from(originals.values()).reduce(
        (sum, original) => sum + original.length,
        0,
      ),
      referencedDecoded,
      readiness,
      missingFirmware: data.firmware
        .filter((entry) => entry.availability === 'missing')
        .map(({ path }) => path),
      validatedTuple: pinned ? B2_TUPLE : null,
    },
  };
}

export type VerifiedHardwarePackage = ReturnType<typeof verifyHardwarePackage>;

function selectHardwareInventory(data: ReturnType<typeof inventoryOf>, roots: readonly string[]) {
  const wanted = new Set(roots);
  const tuples = data.tuples.filter(
    ({ source }) => typeof source === 'string' && wanted.has(source),
  );
  if (
    !wanted.size ||
    wanted.size !== roots.length ||
    wanted.size !== tuples.length ||
    new Set(tuples.map(({ source }) => source)).size !== wanted.size ||
    tuples.some(({ runtime_versions }) => !runtime_versions.includes('2.30'))
  )
    throw new Error('Each selected root must identify exactly one PCx86 2.30 catalog tuple');
  const ids = new Set(tuples.map(({ id }) => id));
  const paths = new Set(tuples.flatMap(({ firmware }) => firmware));
  const disks = new Set(
    data.diskBindings.filter(({ tupleId }) => ids.has(tupleId)).map(({ diskId }) => diskId),
  );
  const profiles = data.profiles.flatMap((profile) => {
    const members = profile.members.filter((id) => ids.has(id));
    const first = members[0];
    return first
      ? [
          {
            ...profile,
            members,
            default: members.includes(profile.default) ? profile.default : first,
          },
        ]
      : [];
  });
  return inventoryOf(
    {
      ...data.inventory,
      'hardware-configurations': tuples,
      'normalized-hardware-profiles': profiles,
      'firmware-assets': data.firmware
        .filter(({ path }) => paths.has(path))
        .map((entry) => ({
          ...entry,
          configurations: entry.configurations.filter((id) => ids.has(id)),
        })),
      'hard-disk-geometries': data.disks.filter(({ id }) => disks.has(id)),
      'inventory-summary': {
        selectedRoots: [...wanted].sort(),
        tuples: tuples.length,
        profiles: profiles.length,
      },
    },
    false,
  );
}

export async function buildHardwarePackage(
  repository: string,
  directory: string,
  commit = SOURCE_COMMIT,
  roots?: readonly string[],
): Promise<Buffer> {
  sourceCommitSchema.parse(commit);
  if (roots && commit === SOURCE_COMMIT) throw new Error('The B3 baseline cannot be subsetted');
  const documents: Record<string, unknown> = {};
  for (const name of inventoryNames) {
    const isCsv = supplementalCsv.has(name);
    const bytes = await readBoundedFile(
      join(directory, `${name}.${isCsv ? 'csv' : 'json'}`),
      3 * 1024 * 1024,
    );
    const text = bytes.toString('utf8');
    documents[name] = isCsv
      ? { format: 'csv', text: text.replaceAll('\r\n', '\n') }
      : (JSON.parse(text) as unknown);
  }
  const full = inventoryOf(documents, commit === SOURCE_COMMIT);
  const { inventory, firmware } = roots ? selectHardwareInventory(full, roots) : full;
  const payloads = Object.create(null) as Record<string, string>;
  const git = (...args: string[]) =>
    execFileSync('git', ['--no-optional-locks', '-C', repository, ...args], {
      maxBuffer: MAX_ORIGINAL_BYTES,
      windowsHide: true,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
    });
  if (git('rev-parse', '--verify', `${commit}^{commit}`).toString().trim() !== commit) {
    throw new Error('Pinned PCjs commit is not available locally');
  }
  for (const entry of firmware) {
    if (entry.availability === 'missing') continue;
    if (!allowedFirmwarePath(entry.path))
      throw new Error(`Disallowed firmware path: ${entry.path}`);
    const tree = git('ls-tree', '-z', commit, '--', entry.path).toString('utf8');
    const match = /^(?:100644|100755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(tree);
    if (!match?.[1] || match[2] !== entry.path)
      throw new Error(`Not a regular pinned Git blob: ${entry.path}`);
    const contents = git('cat-file', 'blob', match[1]);
    if (contents.length !== entry.original_bytes || sha256(contents) !== entry.original_sha256) {
      throw new Error(`Pinned Git blob differs from inventory: ${entry.path}`);
    }
    payloads[entry.original_sha256] = contents.toString('base64');
  }
  const bytes = encoding(commit, inventory, payloads);
  verifyHardwarePackage(bytes);
  return bytes;
}
