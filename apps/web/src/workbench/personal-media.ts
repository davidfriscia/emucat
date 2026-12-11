import {
  canonicalPcx86Json,
  persistentHardDiskBinding,
  personalFloppyShapes,
  validatePersistentRawHeader,
  type BrowserWorkbenchLaunch,
} from '@emucat/contracts';
import { geometryBytes, type DriveIndex, type FloppyGeometry } from './adapter';
import type { CollectionMember } from './library-media';
import { LocalMediaError, mediaDigest, type LocalMedia, type PersonalFloppy } from './local-media';

export const personalFormats = personalFloppyShapes;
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

export function personalMember(
  media: PersonalFloppy,
  sha256: string,
  availability = 'Available locally',
): CollectionMember {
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
      availability,
    },
  };
}

export function validateRawGeometry(bytes: ArrayBuffer, chs: FloppyGeometry, floppy = false) {
  const invalid =
    bytes.byteLength === geometryBytes(chs)
      ? validatePersistentRawHeader(new DataView(bytes), chs, floppy)
      : 'The RAW image does not match the selected geometry.';
  if (invalid) throw new LocalMediaError('invalid', invalid);
}

export async function hardDiskIdentity(
  launch: BrowserWorkbenchLaunch,
): Promise<Extract<LocalMedia, { kind: 'hard-disk' }> | null> {
  const selected = persistentHardDiskBinding(launch);
  if (!selected) return null;
  return {
    kind: 'hard-disk',
    vmId: selected.vmId,
    slot: 0,
    binding: await mediaDigest(
      new TextEncoder().encode(canonicalPcx86Json(selected.binding)).buffer,
    ),
    chs: selected.chs,
  };
}
