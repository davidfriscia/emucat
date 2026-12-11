import { z } from 'zod';
import { PCJS_REFERENCE_BYTES, type BrowserWorkbenchLaunch } from './browser-workbench.js';
import { pcx86GeometrySchema } from './pcx86-construction.js';

// The verified COMPAQ type 5 envelope, not the PCx86 runtime's capacity.
export const BROWSER_PERSISTENT_IMAGE_BYTES = 49_090_560;

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const personalFloppySchema = z.strictObject({
  kind: z.literal('personal-floppy'),
  id: z.uuid(),
  chs: pcx86GeometrySchema,
  label: z.string().trim().min(1).max(120),
  provenance: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('blank') }),
    z.strictObject({ kind: z.literal('import'), filename: z.string().min(1).max(255) }),
    z.strictObject({
      kind: z.literal('library'),
      imageId: z.string().min(1).max(80),
      releaseId: z.string().min(1).max(80).nullable(),
      sha256: digest,
    }),
  ]),
});
export const persistentMediaSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('hard-disk'),
    vmId: z.uuid(),
    slot: z.literal(0),
    binding: digest,
    chs: pcx86GeometrySchema,
  }),
  personalFloppySchema,
]);
export const personalFloppyShapes = {
  360: [40, 2, 9, 512],
  1200: [80, 2, 15, 512],
  1440: [80, 2, 18, 512],
} satisfies Record<number, z.infer<typeof pcx86GeometrySchema>>;

export const persistentRevisionSchema = z.strictObject({
  media: persistentMediaSchema,
  format: z.literal('raw'),
  revision: z.uuid(),
  sha256: digest,
  size: z.number().int().positive().max(BROWSER_PERSISTENT_IMAGE_BYTES),
});
export const persistentSourceSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('absent'), revision: z.uuid().nullable() }),
  z.strictObject({ state: z.literal('available'), value: persistentRevisionSchema }),
]);
export const persistentSaveSchema = z.strictObject({
  media: persistentMediaSchema,
  sha256: digest,
  attempt: z.uuid(),
  expected: z.uuid().nullable(),
});
export const persistentSaveReceiptSchema = persistentRevisionSchema.extend({ attempt: z.uuid() });
export const recentPersistentReceiptsSchema = z.strictObject({
  items: z.array(persistentSaveReceiptSchema).max(8),
});
export const persistentReceiptSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('unresolved') }),
  z.strictObject({ state: z.literal('committed'), value: persistentSaveReceiptSchema }),
]);
export const personalServerListSchema = z.strictObject({
  items: z.array(persistentRevisionSchema.extend({ media: personalFloppySchema })),
  next: z.uuid().nullable(),
});

export type PersistentMedia = z.infer<typeof persistentMediaSchema>;
export type PersistentRevision = z.infer<typeof persistentRevisionSchema>;
export type PersistentSave = z.infer<typeof persistentSaveSchema>;
export type PersistentSaveReceipt = z.infer<typeof persistentSaveReceiptSchema>;

export function persistentHardDiskBinding(launch: BrowserWorkbenchLaunch) {
  if (!launch.storageIdentity) return null;
  const selection = 'kind' in launch ? launch.media.hardDisk?.slots[0]?.selected : null;
  const shape =
    'kind' in launch ? selection?.chs : 'machine' in launch ? launch.disk?.chs : [615, 4, 17, 512];
  if (!shape) return null;
  const chs = pcx86GeometrySchema.parse(shape);
  if (chs.reduce((size, value) => size * value, 1) > BROWSER_PERSISTENT_IMAGE_BYTES) return null;
  const binding =
    'kind' in launch
      ? { binding: launch.binding, disk: selection }
      : 'machine' in launch
        ? { machine: launch.machine, assets: launch.assets, disk: launch.disk }
        : { profile: launch.profile, assets: launch.assets, bytes: PCJS_REFERENCE_BYTES.disk };
  return { vmId: launch.storageIdentity.vmId, chs, binding };
}

export function validatePersistentRawHeader(
  boot: DataView,
  chs: z.infer<typeof pcx86GeometrySchema>,
  floppy: boolean,
): string | undefined {
  if (boot.byteLength < 512) return 'The RAW image does not match the selected geometry.';
  const magic = boot.getUint32(0);
  if (magic === 0x504b0304 || magic === 0x514649fb || magic >>> 8 === 0x1f8b08)
    return 'Select a RAW image, not a compressed image or disk container.';
  if (
    boot.getUint32(0x199, true) === 0x534a4350 &&
    boot.getUint16(0x19e, true) &&
    (boot.getUint16(0x19e, true) !== chs[0] ||
      boot.getUint8(0x1a0) !== chs[1] ||
      boot.getUint8(0x1ac) !== chs[2])
  )
    return 'The RAW image does not match the selected geometry.';
  if (
    floppy &&
    [0xe9, 0xeb].includes(boot.getUint8(0)) &&
    boot.getUint16(510) === 0x55aa &&
    boot.getUint8(21) >= 0xf0 &&
    boot.getUint8(16) > 0 &&
    (boot.getUint16(11, true) !== chs[3] ||
      boot.getUint16(24, true) !== chs[2] ||
      boot.getUint16(26, true) !== chs[1] ||
      (boot.getUint16(19, true) || boot.getUint32(32, true)) !== chs[0] * chs[1] * chs[2])
  )
    return 'The RAW image does not match the selected geometry.';
}
