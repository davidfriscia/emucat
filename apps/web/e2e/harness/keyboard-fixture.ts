import { pcx86ConstructionSchema, type ConstructionBrowserLaunch } from '@emucat/contracts';
import reference from '../../../../packages/contracts/fixtures/pcx86-construction/ibm-at-5170.json';

export function keyboardFixture(model: string | null, another: boolean): ConstructionBrowserLaunch {
  const definition = pcx86ConstructionSchema.parse(reference);
  const selected = (['us83', 'us84', 'us101', 'iso102', 'us62'] as const).find(
    (id) => model === id,
  );
  const hash = 'a'.repeat(64);
  return {
    kind: 'pcx86-construction',
    vm: { emulatorType: 'pcjs', vmName: another ? 'Keyboard B' : 'Keyboard A' },
    storageIdentity: {
      deploymentId: '4c2b16ac-930a-458a-83e4-7cb5157fe8fb',
      vmId: another
        ? '38a82540-1bef-41f3-9384-d1da7d843514'
        : 'fde663e8-0a0a-4345-af70-a982f24fe9ef',
    },
    binding: {
      profileId: 'profile-fixture',
      revision: 1,
      tupleId: 'config-fixture',
      definitionDigest: definition.digest,
    },
    title: 'Keyboard visual fixture',
    qualification: 'experimental',
    engineVersion: '2.30',
    runtime: {
      url: `https://unused.invalid/${hash}/runtime.html`,
      origin: 'https://unused.invalid',
      protocol: 3,
      adapter: 3,
      release: 'visual-fixture',
      sourceRepository: 'davidfriscia/pcjs',
      sourceRevision: 'a'.repeat(40),
      engineBaseline: definition.engine.revision,
      archiveBytes: 1,
      archiveSha256: hash,
      manifestSha256: hash,
      profile: { id: 'pcx86-2.30-construction-abi3', version: 1, sha256: hash },
    },
    definition: {
      ...definition,
      components: definition.components.flatMap<(typeof definition.components)[number]>((part) =>
        part.type !== 'keyboard' ? [part] : selected ? [{ ...part, model: selected }] : [],
      ),
    },
    firmware: [],
    media: { hardDisk: null, floppy: { controller: 'fdc', slots: [] } },
    budgets: {
      ramBytes: 1,
      firmwareBytes: 1,
      floppyBytes: 1,
      hardDiskBytes: 1,
      selectedMediaBytes: 1,
      transferBytes: 1,
      captureBytes: 1,
      screenshotBytes: 1,
    },
  };
}
