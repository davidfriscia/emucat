import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pcx86ConstructionSchema } from '@emucat/contracts';
import { expect, it } from 'vitest';
import pc from '../../../packages/contracts/fixtures/pcx86-construction/ibm-pc-5150.json' with { type: 'json' };
import xt from '../../../packages/contracts/fixtures/pcx86-construction/ibm-xt-5160.json' with { type: 'json' };
import type { ConstructionPackage } from '../src/browser-construction/import-package.js';
import { prepareQualificationPackage } from '../src/browser-construction/qualification-package.js';
import { sha256 } from '../src/browser-construction/source.js';

it.each([pc, xt])(
  'checks explicit, exact read-only diagnostic scope for $source.root',
  (fixture) => {
    const definition = pcx86ConstructionSchema.parse(fixture);
    const scope = {
      profileId: `profile-${'a'.repeat(20)}`,
      revision: 1,
      tupleId: `config-${'b'.repeat(20)}`,
    };
    const archiveSha256 = '1'.repeat(64);
    const profileSha256 = '2'.repeat(64);
    const originalSha256 = '3'.repeat(64);
    const decodedSha256 = '4'.repeat(64);
    const firmware = definition.firmware.map(({ id, sourcePath }, index) => ({
      use: id,
      assetId: `firmware-${index.toString(16).padStart(32, '0')}`,
      sourcePath,
      originalSha256,
      decodedSha256,
    }));
    const proposal: ConstructionPackage = {
      format: 'emucat.pcx86.construction-inventory',
      version: 1,
      sourceRepository: definition.source.repository,
      sourceRevision: '7461b71afee6af4ff997d65602ef33b9d9ad28f4',
      compilerVersion: '1.0.0',
      inventory: [
        { root: definition.source.root, status: 'fully-projected', digest: definition.digest },
      ],
      definitions: [definition],
      crosswalk: [
        {
          definitionDigest: definition.digest,
          attach: scope,
          assets: firmware.map(({ use, assetId, sourcePath }) => ({
            binding: use,
            assetId,
            sourcePath,
            repository: definition.source.repository,
            revision: definition.source.revision,
            originalSha256,
            decoded: { bytes: 1, sha256: decodedSha256 },
          })),
          disks: [],
          inventory: [],
        },
      ],
      packageSha256: '5'.repeat(64),
    };
    const directory = mkdtempSync(join(tmpdir(), 'emucat-bootstrap-review-'));
    try {
      const recordPath = join(directory, `${definition.digest}.json`);
      const reviewPath = join(directory, 'review.json');
      const screenshot = `${definition.digest}.png`;
      const pngPath = join(directory, screenshot);
      const proof = Buffer.from('placeholder for the offline digest check');
      writeFileSync(pngPath, proof);
      const record = {
        version: 1,
        procedure: 'pcx86-abi3-diagnostic-bootstrap-v1',
        runtime: { archiveSha256, profileSha256, sourceRevision: definition.source.revision },
        attempt: {
          level: 'bootstrap',
          result: 'passed',
          sourceRoot: definition.source.root,
          definitionDigest: definition.digest,
          membership: scope,
          firmware,
          screenshot,
          screenshotSha256: sha256(proof),
          stage: 'observed',
          reason: 'boot-sector-and-enter-challenge',
          observedMilestone: 'boot-sector-and-bios-keyboard',
          display: definition.components.find(({ type }) => type === 'video')?.id,
          media: [
            { id: 'b5-boot-probe', chs: [40, 2, 9, 512], sha256: '6'.repeat(64), readOnly: true },
          ],
        },
      };
      const raw = JSON.stringify(record);
      writeFileSync(recordPath, raw);
      expect(() => prepareQualificationPackage(proposal, [recordPath])).toThrow(
        /explicitly reviewed/,
      );
      writeFileSync(
        reviewPath,
        JSON.stringify({
          format: 'emucat.pcx86.reviewed-bootstrap',
          version: 1,
          archiveSha256,
          profileSha256,
          records: [sha256(raw)],
        }),
      );
      if (definition.components.some(({ type }) => type === 'hdc')) {
        expect(() => prepareQualificationPackage(proposal, [recordPath], reviewPath)).toThrow(
          /floppy-only scope/,
        );
        return;
      }
      expect(prepareQualificationPackage(proposal, [recordPath], reviewPath).entries).toMatchObject(
        [{ ...scope, level: 'L2', diskTemplateId: null, evidenceSha256: sha256(raw) }],
      );
      writeFileSync(recordPath, `${raw}\n`);
      expect(() => prepareQualificationPackage(proposal, [recordPath], reviewPath)).toThrow(
        /explicitly reviewed/,
      );
      writeFileSync(recordPath, raw);
      writeFileSync(pngPath, 'modified');
      expect(() => prepareQualificationPackage(proposal, [recordPath], reviewPath)).toThrow(
        /floppy-only scope/,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
