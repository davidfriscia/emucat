import type {
  BrowserCreatorConfiguration,
  BrowserCreatorDisk,
  Pcx86FirmwareRole,
  Pcx86Machine,
} from '@emucat/contracts';
import {
  B2_FIRMWARE,
  B2_TUPLE,
  PC_5150_TUPLE,
  XT_5160_TUPLE,
  firmwareId,
} from '../browser-library/hardware/package.js';

interface Firmware {
  id: string;
  path: string;
  role: Pcx86FirmwareRole;
  sourceRole: string;
  label: string;
  size: number;
  sha256: string;
}

function firmware(
  role: Pcx86FirmwareRole,
  sourceRole: string,
  label: string,
  path: string,
  size: number,
  sha256: string,
): Firmware {
  return { role, sourceRole, label, path, id: firmwareId(path), size, sha256 };
}

const biosRole = 'system/expansion ROM (see mapping)';
const font = firmware(
  'font',
  'character-generator',
  'IBM CGA character ROM',
  B2_FIRMWARE.cga.path,
  8192,
  B2_FIRMWARE.cga.decodedSha256,
);

interface CuratedMachine {
  machine: Pcx86Machine;
  cpu: number;
  cpuHz: number;
  conventionalBytes: number;
  extendedBytes: number;
  video: 'CGA';
  floppyBays: BrowserCreatorConfiguration['floppyBays'];
  firmware: Firmware[];
  disk: BrowserCreatorDisk | null;
}

function bays(capacityKiB: number, mediaKiB: number[]): CuratedMachine['floppyBays'] {
  return [
    { id: 'A', capacityKiB, mediaKiB },
    { id: 'B', capacityKiB, mediaKiB },
  ];
}

const machines: ReadonlyMap<string, CuratedMachine> = new Map([
  [
    PC_5150_TUPLE,
    {
      machine: 'ibm-pc-5150-cga',
      cpu: 8088,
      cpuHz: 4_772_727,
      conventionalBytes: 262_144,
      extendedBytes: 0,
      video: 'CGA',
      floppyBays: bays(360, [360]),
      firmware: [
        firmware(
          'bios',
          biosRole,
          'IBM PC BIOS Rev 1',
          'machines/pcx86/ibm/5150/rom/bios/1981-04-24/PCBIOS-REV1.json5',
          8192,
          'a259306c47b43e14ef6378d7bdeff67331a2519d363bc36b3f354bc91a6874c8',
        ),
        firmware(
          'basic',
          'BASIC ROM',
          'IBM Cassette BASIC 1.00',
          'machines/pcx86/ibm/5150/rom/basic/BASIC100.json5',
          32768,
          '2452b03b4b724b5b81e8cc367809c521144f5fe4e0425caee42ac71240b9b102',
        ),
        font,
      ],
      disk: null,
    },
  ],
  [
    XT_5160_TUPLE,
    {
      machine: 'ibm-xt-5160-cga',
      cpu: 8088,
      cpuHz: 4_772_727,
      conventionalBytes: 655_360,
      extendedBytes: 0,
      video: 'CGA',
      floppyBays: bays(360, [360]),
      firmware: [
        firmware(
          'bios',
          biosRole,
          'IBM XT BIOS Rev 1',
          'machines/pcx86/ibm/5160/rom/bios/1982-11-08/XTBIOS-REV1.json5',
          8192,
          '2798f8a9a7dcab651ede40373d35269ad573b75acf811115c263e034ef80a1f2',
        ),
        firmware(
          'basic',
          'BASIC ROM',
          'IBM Cassette BASIC 1.10',
          'machines/pcx86/ibm/5160/rom/basic/BASIC110.json5',
          32768,
          '3033d1a54c99d7e2aa1fc7c8c2e51a56ae1b61bf4e70e8aa580f43c43e37a63e',
        ),
        firmware(
          'hdc',
          'fixed-disk option ROM',
          'IBM Xebec fixed-disk ROM',
          'machines/pcx86/ibm/5160/rom/hdc/IBM-XEBEC-1982.json5',
          8192,
          '63119ba238f27a602ef893f447fae96e138d3e59803a298ee678b7b4fbdfe2db',
        ),
        font,
      ],
      disk: {
        id: 'xt-type-3',
        controller: 'XT',
        driveType: 3,
        chs: [306, 4, 17, 512],
        logicalBytes: 10_653_696,
      },
    },
  ],
  [
    B2_TUPLE,
    {
      machine: 'ibm-at-5170-rev3-cga',
      cpu: 80286,
      cpuHz: 8_000_000,
      conventionalBytes: 655_360,
      extendedBytes: 393_216,
      video: 'CGA',
      floppyBays: bays(1200, [360, 1200]),
      firmware: [
        firmware(
          'bios',
          biosRole,
          'IBM AT BIOS Rev 3',
          B2_FIRMWARE.bios.path,
          65_536,
          B2_FIRMWARE.bios.decodedSha256,
        ),
        font,
      ],
      disk: {
        id: 'at-type-2',
        controller: 'AT',
        driveType: 2,
        chs: [615, 4, 17, 512],
        logicalBytes: 21_411_840,
      },
    },
  ],
]);

export function curatedMachine(tupleId: string) {
  return machines.get(tupleId);
}
