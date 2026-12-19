import {
  firmwareDigest,
  firmwareMetadata,
  firmwareSource,
  firmwareStoredFormat,
  MAX_FIRMWARE_FILE_BYTES,
} from '@emucat/contracts';
import { z } from 'zod';
import { prepareFirmware } from './library.js';
import { sha256 } from './originals.js';

export const MAX_FIRMWARE_BUNDLE_BYTES = 24 * 1024 * 1024;
const firmwareEntry = z.strictObject({
  source: firmwareSource.extend({
    kind: z.literal('repository'),
    repository: z.string().regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/),
    revision: z.string().regex(/^[a-f0-9]{40}$/),
  }),
  metadata: firmwareMetadata,
  representation: z
    .strictObject({
      format: firmwareStoredFormat,
      original: firmwareDigest,
      normalized: firmwareDigest.nullable(),
      base64: z
        .base64()
        .min(4)
        .max(4 * Math.ceil(MAX_FIRMWARE_FILE_BYTES / 3)),
    })
    .nullable(),
});
const firmwareEntries = z.array(firmwareEntry).max(256);
const legacyBundle = z.strictObject({
  format: z.literal('emucat.firmware-library'),
  version: z.literal(1),
  target: z.literal('MARS'),
  entries: firmwareEntries.min(1),
});
const cumulativeBundle = z.strictObject({
  format: z.literal('emucat.firmware-library'),
  version: z.literal(2),
  target: z.strictObject({
    environment: z.enum(['test', 'production']),
    hostname: z.string().regex(/^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/),
    baselineCommit: z.string().regex(/^[a-f0-9]{40}$/),
    baselineSchema: z.string().regex(/^[0-9]{4}_[a-z0-9_]+$/),
    release: z.string().regex(/^[A-Za-z0-9./-]{1,40}$/),
  }),
  entries: firmwareEntries,
});
const bundle = z.discriminatedUnion('version', [legacyBundle, cumulativeBundle]);

export type FirmwareBundleTarget = z.infer<typeof cumulativeBundle>['target'];
export function parseFirmwareBundleTarget(value: unknown): FirmwareBundleTarget {
  return cumulativeBundle.shape.target.parse(value);
}

export function verifyFirmwareBundle(
  contents: Buffer,
  expected: string,
  expectedTarget?: FirmwareBundleTarget,
) {
  if (contents.length > MAX_FIRMWARE_BUNDLE_BYTES || sha256(contents) !== expected)
    throw new Error(
      'Firmware bundle does not match the reviewed SHA-256 or exceeds the size limit',
    );
  const parsed = bundle.parse(JSON.parse(contents.toString('utf8')));
  if (parsed.version === 1 && expectedTarget)
    throw new Error('Legacy MARS firmware bundles cannot be used for a cumulative deployment');
  if (parsed.version === 2) {
    if (
      !expectedTarget ||
      parsed.target.environment !== expectedTarget.environment ||
      parsed.target.hostname !== expectedTarget.hostname ||
      parsed.target.baselineCommit !== expectedTarget.baselineCommit ||
      parsed.target.baselineSchema !== expectedTarget.baselineSchema ||
      parsed.target.release !== expectedTarget.release
    )
      throw new Error('Firmware bundle target does not match the approved cumulative deployment');
  }
  const entries = parsed.entries.map(({ source, metadata, representation: row }) => {
    const bytes = row && Buffer.from(row.base64, 'base64');
    if (row && bytes?.toString('base64') !== row.base64)
      throw new Error('Noncanonical firmware bundle bytes');
    const prepared = prepareFirmware({
      source,
      metadata,
      original: bytes,
      format: row?.format ?? null,
    });
    if (
      prepared.representation?.sha256 !== row?.original.sha256 ||
      prepared.representation?.bytes !== row?.original.bytes ||
      prepared.normalized?.sha256 !== row?.normalized?.sha256 ||
      prepared.normalized?.bytes !== row?.normalized?.bytes
    ) {
      throw new Error(`Firmware bundle integrity mismatch: ${source.label}`);
    }
    return prepared;
  });
  if (new Set(entries.map(({ sourceId }) => sourceId)).size !== entries.length)
    throw new Error('Firmware bundle contains duplicate provenance');
  return entries;
}
