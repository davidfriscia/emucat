import { browserFloppyShapes } from '@emucat/contracts';
import type { CollectionMember } from '../../src/workbench/library-media';

export function mediaBrowserFixture(sha256: string, largeDigest: string): CollectionMember[] {
  const member = (
    id: string,
    label: string,
    filename: string,
    ordinal: number,
    capacity: 360 | 720 | 1200,
    collection: NonNullable<CollectionMember['collection']>,
    missing = false,
  ): CollectionMember => ({
    id,
    disk: {
      id,
      label,
      filename,
      format: 'raw',
      capacity: missing ? null : capacity,
      chs: browserFloppyShapes[capacity],
      geometry: browserFloppyShapes[capacity].join(' × '),
      size: capacity * 1024,
      sha256: capacity === 1200 ? largeDigest : sha256,
      availability: missing ? 'The repository file is missing' : 'Available',
    },
    collection: { ...collection, ordinal },
  });
  const diagnostics = {
    titleId: 'diagnostics',
    title: 'COMPAQ Diagnostics',
    releaseId: '508',
    release: '5.08 Rev K',
    distributionId: 'english',
    distribution: 'English',
    setId: 'diagnostic-disks',
    set: 'Diagnostics Disks',
    ordinal: 1,
  };
  const dos = {
    titleId: 'dos',
    title: 'COMPAQ MS-DOS',
    releaseId: '331d',
    release: '3.31D',
    distributionId: 'oem',
    distribution: 'OEM',
    setId: 'dos-setup',
    set: 'System Disks',
    ordinal: 1,
  };
  const companion = { ...dos, setId: 'companion', set: 'Companion Disks' };
  return [
    member('diag1', 'Diagnostics Disk 1', 'COMPAQ-DIAGS-508-012968-REVK.img', 1, 360, diagnostics),
    member('diag2', 'Diagnostics Disk 2', 'COMPAQ-DIAGS-508-012968-REVK2.img', 2, 360, diagnostics),
    member('diag3', 'Diagnostics Disk 3', 'COMPAQ-DIAGS-508-012968-REVK3.img', 3, 360, diagnostics),
    member('dos1', 'System Disk 1', 'COMPAQ-MS-DOS-3.31D-System-Disk-01.img', 1, 360, dos),
    member('dos2', 'System Disk 2', 'COMPAQ-MS-DOS-3.31D-System-Disk-02.img', 2, 360, dos),
    member(
      'extra1',
      'Companion Disk 1',
      'COMPAQ-MS-DOS-3.31D-OEM-Companion-Disk-01-Extended-Utilities-and-Reference-Material.img',
      1,
      1200,
      companion,
    ),
    member(
      'extra2',
      'Companion Disk 2',
      'COMPAQ-MS-DOS-3.31D-Companion-Disk-02.img',
      2,
      720,
      companion,
      true,
    ),
    {
      id: 'optical-fixture',
      disk: {
        id: 'optical-fixture',
        label: 'Example data CD',
        filename: 'example-data.iso',
        format: 'iso',
        capacity: null,
        geometry: null,
        size: 650 * 1024 ** 2,
        sha256: 'b'.repeat(64),
        availability: 'The runtime or selected machine does not support CD-ROM mounting',
      },
      collection: {
        titleId: 'optical',
        title: 'Optical example',
        releaseId: 'optical-release',
        release: '1.0',
        distributionId: 'optical-distribution',
        distribution: 'CD-ROM edition',
        setId: 'optical-set',
        set: 'Installation',
        ordinal: 1,
      },
    },
  ];
}
