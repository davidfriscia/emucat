import type {
  BrowserCreatorConfiguration,
  ConstructionQualificationBatch,
  ConstructionQualificationReport,
} from '@emucat/contracts';

const digest = 'a'.repeat(64);
const key = (n: number) => n.toString(16).padStart(20, '0');
const families = [
  ['att/6300', 'AT&T 6300'],
  ['cdp/mpc1600', 'Columbia MPC 1600'],
  ['compaq/deskpro386', 'COMPAQ DeskPro 386'],
  ['compaq/portable', 'COMPAQ Portable'],
  ['ibm/5150', 'IBM PC 5150'],
  ['ibm/5160', 'IBM PC XT 5160'],
  ['ibm/5170', 'IBM PC AT 5170'],
] as const;
const available = new Set([
  0, 1, 7, 8, 15, 16, 22, 23, 31, 32, 33, 45, 50, 65, 68, 84, 98, 101, 110, 125,
]);
const validated = new Set([16, 68, 84, 125]);
export const creatorInventory = Array.from(
  { length: 133 },
  (_, index): BrowserCreatorConfiguration => {
    const [family, name] =
      families[
        index < 7
          ? 0
          : index < 15
            ? 1
            : index < 22
              ? 2
              : index < 31
                ? 3
                : index < 50
                  ? 4
                  : index < 100
                    ? 5
                    : 6
      ]!;
    const variant = index % 2 ? 'CGA · 640 KiB' : 'EGA · 256 KiB';
    const at = family === 'ibm/5170';
    const chs = at ? ([615, 4, 17, 512] as const) : ([306, 4, 17, 512] as const);
    return {
      family,
      familyTitle: name,
      profileId: `profile-${key(Math.floor(index / 3))}`,
      profileTitle: `${name} · ${Math.floor(index / 3) + 1}`,
      revision: 1,
      tupleId: `config-${key(index)}`,
      title: `${name} · ${variant} · Variant ${index + 1}`,
      cpu: at ? 80286 : 8088,
      cpuHz: at ? 8_000_000 : 4_772_727,
      video: index % 2 ? 'CGA' : 'EGA',
      conventionalBytes: index % 2 ? 655_360 : 262_144,
      extendedBytes: at ? 393_216 : 0,
      bridgeProtocol: 3,
      construction: {
        definitionDigest: digest,
        busAddressBits: at ? 24 : 20,
        chipset: at ? '5170' : '5160',
        keyboard: at ? 'us84' : 'us83',
        diskController: at ? 'AT' : 'XT',
        diskTable: at ? 'AT' : 'XT',
        peripherals: [],
        firmwareUses: ['bios', 'video-option'],
      },
      qualification: validated.has(index)
        ? 'validated'
        : available.has(index)
          ? 'experimental'
          : 'inventoried',
      reasons: available.has(index) ? [] : ['qualification_pending'],
      firmware: [],
      floppyBays: [{ id: 'A', capacityKiB: at ? 1200 : 360, mediaKiB: [360] }],
      diskSlots: [
        {
          id: 'C',
          controller: at ? 'AT' : 'XT',
          templates: [
            {
              id: at ? 'at-type-2' : 'xt-type-3',
              controller: at ? 'AT' : 'XT',
              driveType: at ? 2 : 3,
              logicalBytes: chs.reduce((bytes, size) => bytes * size, 1),
              chs: [...chs],
            },
          ],
        },
      ],
    };
  },
);

export function inventoryPage(offset: number) {
  return {
    items: creatorInventory.slice(offset, offset + 50),
    nextOffset: offset + 50 < creatorInventory.length ? offset + 50 : null,
  };
}

const scope = creatorInventory[125]!;
export const evidencePackage: ConstructionQualificationBatch = {
  format: 'emucat.pcx86.qualification-review',
  version: 1,
  archiveSha256: digest,
  profileSha256: digest,
  entries: [
    {
      profileId: scope.profileId,
      revision: scope.revision,
      tupleId: scope.tupleId,
      definitionDigest: digest,
      firmware: [
        {
          use: 'bios',
          assetId: `firmware-${'a'.repeat(32)}`,
          originalSha256: digest,
          decodedSha256: digest,
        },
      ],
      level: 'L3',
      result: 'passed',
      evidenceSha256: digest,
      evidenceReference: 'Synthetic UI acceptance',
      expectedReview: null,
      diskTemplateId: null,
    },
  ],
};

export const qualificationPlan: ConstructionQualificationReport = {
  packageSha256: digest,
  revisionImpactSha256: 'b'.repeat(64),
  verified: false,
  canPublish: true,
  conflicts: [],
  entries: [
    {
      scope: `${scope.profileId}/1/${scope.tupleId}`,
      profileId: scope.profileId,
      revision: 1,
      tupleId: scope.tupleId,
      family: scope.family,
      profileTitle: scope.profileTitle,
      title: scope.title,
      definitionDigest: digest,
      revisionState: 'draft',
      previousReview: null,
      qualification: 'validated',
      evidenceSha256: digest,
      action: 'ready-for-approval',
    },
  ],
  revisions: [
    {
      profileId: scope.profileId,
      revision: 1,
      title: scope.profileTitle,
      family: scope.family,
      state: 'draft',
      action: 'publish',
      approvedConfigurations: 1,
      otherConfigurations: 2,
    },
  ],
};

export const verifiedPlan: ConstructionQualificationReport = {
  ...qualificationPlan,
  verified: true,
  canPublish: false,
  entries: qualificationPlan.entries.map((entry) => ({
    ...entry,
    action: 'unchanged',
    revisionState: 'published',
  })),
  revisions: qualificationPlan.revisions.map((revision) => ({
    ...revision,
    action: 'unchanged',
    state: 'published',
  })),
};
