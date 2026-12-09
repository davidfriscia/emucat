import { Buffer } from 'node:buffer';
import { canonicalPcx86Construction, canonicalPcx86Json, pcx86Compare } from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';
import { attachReviewedDefinition } from './attach.js';
import { reviewConstructionAssociation, verifyConstructionPackage } from './import-package.js';
import { SourceFailure } from './source.js';

interface StoredDefinition extends RowDataPacket {
  canonical_content: Buffer;
  schema_version: number;
  compiler_version: string;
  engine_revision: string;
  source_provenance: string;
  required_capabilities: string;
}

export async function importConstructionPackage(pool: Pool, raw: unknown, mediaRoot?: string) {
  const data = await verifyConstructionPackage(raw);
  const receipt = Buffer.from(data.packageSha256, 'hex');
  const definitions = [...data.definitions].sort((a, b) => pcx86Compare(a.digest, b.digest));
  const reviews = new Map(data.crosswalk?.map((review) => [review.definitionDigest, review]));
  for (const definition of definitions) {
    const review = reviews.get(definition.digest);
    if (
      review?.attach &&
      (!mediaRoot || !(await reviewConstructionAssociation(definition, review)).attachable)
    )
      throw new SourceFailure(
        'crosswalk_refused',
        'A requested attachment does not have a unique reviewed crosswalk and media root.',
        definition.source.root,
      );
  }
  return withTransaction(pool, async (db) => {
    // Serialize exact retries before looking up definitions or writing receipt membership.
    await db.execute(
      `INSERT INTO browser_machine_construction_imports
        (package_digest, source_revision, compiler_version) VALUES (?, ?, ?)
        ON DUPLICATE KEY UPDATE package_digest = package_digest`,
      [receipt, data.sourceRevision, data.compilerVersion],
    );
    const [receipts] = await db.execute<RowDataPacket[]>(
      `SELECT source_revision, compiler_version FROM browser_machine_construction_imports
       WHERE package_digest = ? FOR UPDATE`,
      [receipt],
    );
    if (
      receipts[0]?.source_revision !== data.sourceRevision ||
      receipts[0]?.compiler_version !== data.compilerVersion
    )
      throw new SourceFailure(
        'receipt_conflict',
        'Existing construction import receipt disagrees.',
      );
    const [prior] = await db.execute<(RowDataPacket & { definition_digest: Buffer })[]>(
      `SELECT definition_digest FROM browser_machine_construction_import_definitions
       WHERE package_digest = ? ORDER BY definition_digest`,
      [receipt],
    );
    if (
      prior.length &&
      (prior.length !== definitions.length ||
        prior.some((row, i) => row.definition_digest.toString('hex') !== definitions[i]?.digest))
    )
      throw new SourceFailure(
        'receipt_conflict',
        'Existing construction import membership disagrees.',
      );
    let inserted = 0;
    let recorded = 0;
    let attached = 0;
    for (const definition of definitions) {
      const digest = Buffer.from(definition.digest, 'hex');
      const content = Buffer.from(canonicalPcx86Construction(definition));
      const source = canonicalPcx86Json(definition.source);
      const capabilities = canonicalPcx86Json(definition.capabilities);
      const [existing] = await db.execute<StoredDefinition[]>(
        `SELECT canonical_content, schema_version, compiler_version, engine_revision,
           CAST(source_provenance AS CHAR CHARACTER SET ascii) AS source_provenance,
           CAST(required_capabilities AS CHAR CHARACTER SET ascii) AS required_capabilities
         FROM browser_machine_construction_definitions WHERE definition_digest = ? FOR UPDATE`,
        [digest],
      );
      const stored = existing[0];
      if (stored) {
        if (
          !stored.canonical_content.equals(content) ||
          stored.schema_version !== definition.version ||
          stored.compiler_version !== definition.source.compiler ||
          stored.engine_revision !== definition.engine.revision ||
          stored.source_provenance !== source ||
          stored.required_capabilities !== capabilities
        )
          throw new SourceFailure(
            'definition_conflict',
            'Stored construction bytes or metadata disagree with their digest.',
            definition.source.root,
          );
      } else {
        await db.execute(
          `INSERT INTO browser_machine_construction_definitions
            (definition_digest, schema_version, compiler_version, engine_revision,
              source_provenance, required_capabilities, canonical_content) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            digest,
            definition.version,
            definition.source.compiler,
            definition.engine.revision,
            source,
            capabilities,
            content,
          ],
        );
        await db.execute(
          'INSERT INTO browser_machine_construction_lifecycle (definition_digest) VALUES (?)',
          [digest],
        );
        inserted++;
      }
      if (!prior.length) {
        await db.execute(
          `INSERT INTO browser_machine_construction_import_definitions (package_digest, definition_digest)
           VALUES (?, ?)`,
          [receipt, digest],
        );
        recorded++;
      }
      const review = reviews.get(definition.digest);
      if (
        mediaRoot &&
        review?.attach &&
        (await attachReviewedDefinition(db, definition, review, receipt, mediaRoot))
      )
        attached++;
    }
    return {
      packageSha256: data.packageSha256,
      definitions: definitions.length,
      inserted,
      recorded,
      attached,
    };
  });
}
