import type { BrowserFloppyCapacity } from '@emucat/contracts';
import type { FloppyGeometry } from './adapter';
import type { PersonalFloppy } from './local-media';

export interface LibraryDisk {
  id: string;
  label: string;
  filename: string;
  format: string;
  size: number;
  sha256: string;
  geometry: string | null;
  chs?: FloppyGeometry;
  capacity: BrowserFloppyCapacity | null;
  availability: string;
  opticalMountable?: boolean;
}

export interface CollectionMember {
  id: string;
  disk: LibraryDisk;
  personal?: PersonalFloppy;
  collection: {
    titleId: string;
    title: string;
    releaseId: string;
    release: string;
    distributionId: string;
    distribution: string;
    setId: string;
    set: string;
    ordinal: number;
  } | null;
}

export interface WorkbenchLibrary {
  members: readonly CollectionMember[];
  nextOffset?: number | null;
  reference: CollectionMember | null;
  readDisk: (disk: LibraryDisk, signal: AbortSignal) => Promise<ArrayBuffer>;
  readOptical?: (
    disc: LibraryDisk,
    offset: number,
    length: number,
    signal: AbortSignal,
  ) => Promise<ArrayBuffer>;
  readPage?: (
    query: string,
    offset: number,
    signal: AbortSignal,
    format?: 'iso',
  ) => Promise<LibraryPage>;
  readSet?: (setId: string, signal: AbortSignal) => Promise<readonly CollectionMember[]>;
}

export interface LibraryPage {
  members: readonly CollectionMember[];
  nextOffset: number | null;
}

export function adjacentDisk(
  members: readonly CollectionMember[],
  current: CollectionMember | null,
  offset: -1 | 1,
) {
  const collection = current?.collection;
  if (!collection) return null;
  return (
    members.find(
      (member) =>
        member.collection?.setId === collection.setId &&
        member.collection.ordinal === collection.ordinal + offset &&
        member.disk.capacity !== null,
    ) ?? null
  );
}
