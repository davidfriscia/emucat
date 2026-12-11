import {
  canonicalPcx86Json,
  pcx86GeometrySchema,
  PCJS_REFERENCE_BYTES,
  type BrowserWorkbenchLaunch,
} from '@emucat/contracts';
import { geometryBytes, type DriveIndex, type FloppyGeometry } from './adapter';
import type { CollectionMember } from './library-media';
import {
  LocalMediaError,
  MAX_LOCAL_IMAGE_BYTES,
  mediaDigest,
  type LocalMedia,
  type PersonalFloppy,
} from './local-media';

export const personalFormats = {
  360: [40, 2, 9, 512],
  1200: [80, 2, 15, 512],
  1440: [80, 2, 18, 512],
} satisfies Record<number, FloppyGeometry>;
export type PersonalCapacity = keyof typeof personalFormats;
const formats: readonly PersonalCapacity[] = [360, 1200, 1440];
const same = (a: unknown, b: unknown) => canonicalPcx86Json(a) === canonicalPcx86Json(b);

export const floppyCapacity = (chs: FloppyGeometry) =>
  formats.find((capacity) => same(personalFormats[capacity], chs));

export function compatibleFloppy(
  launch: BrowserWorkbenchLaunch,
  index: DriveIndex,
  capacity: PersonalCapacity,
  chs?: FloppyGeometry,
  personal = false,
) {
  if ('kind' in launch)
    return (
      !!chs &&
      !!launch.media.floppy.slots[index]?.supportedGeometries.some((shape) => same(shape, chs))
    );
  if (
    (index !== 0 && index !== 1) ||
    capacity === 1440 ||
    (personal && launch.runtime.protocol === 1)
  )
    return false;
  return !('machine' in launch) || launch.floppyBays[index].some((value) => value === capacity);
}

export function personalMember(media: PersonalFloppy, sha256: string): CollectionMember {
  return {
    id: media.id,
    collection: null,
    personal: media,
    disk: {
      id: media.id,
      label: media.label,
      filename: `${media.label}.img`,
      format: 'raw',
      size: geometryBytes(media.chs),
      sha256,
      geometry: media.chs.join(' × '),
      chs: media.chs,
      capacity: floppyCapacity(media.chs) ?? null,
      availability: 'Available locally',
    },
  };
}

export function validateRawGeometry(bytes: ArrayBuffer, chs: FloppyGeometry, floppy = false) {
  const invalid = () =>
    new LocalMediaError('invalid', 'The RAW image does not match the selected geometry.');
  if (bytes.byteLength !== geometryBytes(chs)) throw invalid();
  const boot = new DataView(bytes);
  if (boot.byteLength < 512) throw invalid();
  if (floppy) {
    const magic = boot.getUint32(0);
    if (magic === 0x504b0304 || magic === 0x514649fb || magic >>> 8 === 0x1f8b08)
      throw new LocalMediaError(
        'invalid',
        'Select a RAW image, not a compressed image or disk container.',
      );
  }
  if (
    boot.getUint32(0x199, true) === 0x534a4350 &&
    boot.getUint16(0x19e, true) &&
    !same(chs, [boot.getUint16(0x19e, true), boot.getUint8(0x1a0), boot.getUint8(0x1ac), 512])
  )
    throw invalid();
  // A RAW image need not contain FAT. If it has an identifiable FAT boot record, check its BPB.
  if (
    floppy &&
    [0xe9, 0xeb].includes(boot.getUint8(0)) &&
    boot.getUint16(510) === 0x55aa &&
    boot.getUint8(21) >= 0xf0 &&
    boot.getUint8(16) > 0
  ) {
    const sectors = boot.getUint16(19, true) || boot.getUint32(32, true);
    if (
      boot.getUint16(11, true) !== chs[3] ||
      boot.getUint16(24, true) !== chs[2] ||
      boot.getUint16(26, true) !== chs[1] ||
      sectors !== chs[0] * chs[1] * chs[2]
    )
      throw invalid();
  }
}

export async function hardDiskIdentity(
  launch: BrowserWorkbenchLaunch,
): Promise<Extract<LocalMedia, { kind: 'hard-disk' }> | null> {
  if (!launch.storageIdentity) return null;
  const selection = 'kind' in launch ? launch.media.hardDisk?.slots[0]?.selected : null;
  const shape =
    'kind' in launch
      ? selection?.chs
      : 'machine' in launch
        ? launch.disk?.chs
        : ([615, 4, 17, 512] satisfies FloppyGeometry);
  if (!shape) return null;
  const chs = pcx86GeometrySchema.parse(shape);
  if (geometryBytes(chs) > MAX_LOCAL_IMAGE_BYTES) return null;
  const binding =
    'kind' in launch
      ? { binding: launch.binding, disk: selection }
      : 'machine' in launch
        ? { machine: launch.machine, assets: launch.assets, disk: launch.disk }
        : { profile: launch.profile, assets: launch.assets, bytes: PCJS_REFERENCE_BYTES.disk };
  return {
    kind: 'hard-disk',
    vmId: launch.storageIdentity.vmId,
    slot: 0,
    binding: await mediaDigest(new TextEncoder().encode(canonicalPcx86Json(binding)).buffer),
    chs,
  };
}
