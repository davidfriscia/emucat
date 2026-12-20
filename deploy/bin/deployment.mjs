import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import {
  closeSync,
  constants,
  createReadStream,
  existsSync,
  fstatSync,
  openSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL, URL } from 'node:url';

const MiB = 1024 * 1024;
const catalogBundleLimit = 12 * MiB;
const integrationBundleLimit = 34 * MiB;
const cumulativeBundleLimit = 44 * MiB;
const hardwarePackageSetLimit = 16 * MiB;
const constructionPackageSetLimit = 8 * MiB;
const cumulativePackageCountLimit = 32;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = (value) => /^[a-f0-9]{64}$/.test(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const scope = ({ profileId, revision, tupleId }) => `${profileId}/${revision}/${tupleId}`;
const baselineHardwareCommit = '7461b71afee6af4ff997d65602ef33b9d9ad28f4';
const validScope = (value) =>
  /^profile-[a-f0-9]{20}\/[1-9][0-9]*\/config-[a-f0-9]{20}$/.test(value);
const requireCheck = (condition, message) => {
  if (!condition) throw new Error(message);
};
class PrivateInputError extends Error {}

function readBounded(path, limit = MiB) {
  // Open without blocking on a FIFO; reject links before trusting a caller-supplied path.
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    requireCheck(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid file size or type');
    const buffer = Buffer.alloc(stat.size + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes);
      if (count === 0) break;
      bytes += count;
    }
    if (bytes !== stat.size)
      throw new PrivateInputError('Private input file changed while being read');
    return buffer.subarray(0, bytes);
  } finally {
    closeSync(fd);
  }
}

async function readInput(limit = MiB) {
  // Owner forwarding may supply a nonblocking pipe. Let libuv wait for readable bytes.
  const buffer = Buffer.alloc(limit);
  let length = 0;
  for await (const chunk of process.stdin) {
    requireCheck(length + chunk.length <= limit, 'Private release package exceeds the input limit');
    chunk.copy(buffer, length);
    length += chunk.length;
  }
  if (!length) throw new PrivateInputError('Private input stream ended without a package');
  return buffer.subarray(0, length);
}

const json = (path, limit) => JSON.parse(readBounded(path, limit));

export function releaseDescriptor(value) {
  const {
    version,
    release,
    packageSha256,
    revisionImpactSha256,
    experimental,
    validated,
    additions,
    catalogImports,
    integrationBundle,
    cumulativeBundle,
  } = value;
  requireCheck(
    Object.keys(value).length ===
      7 +
        Number(catalogImports !== undefined) +
        Number(integrationBundle !== undefined) +
        Number(cumulativeBundle !== undefined) &&
      version === 1 &&
      /^[A-Za-z0-9./-]{1,40}$/.test(release) &&
      digest(packageSha256) &&
      digest(revisionImpactSha256) &&
      [experimental, validated].every((n) => Number.isInteger(n) && n >= 0) &&
      experimental + validated > 0 &&
      experimental + validated <= 130 &&
      Array.isArray(additions) &&
      additions.length <= validated &&
      additions.every(validScope) &&
      new Set(additions).size === additions.length &&
      (integrationBundle === undefined ||
        (catalogImports === undefined &&
          object(integrationBundle) &&
          Object.keys(integrationBundle).length === 2 &&
          digest(integrationBundle.sha256) &&
          digest(integrationBundle.firmwareSha256))) &&
      (catalogImports === undefined ||
        (integrationBundle === undefined &&
          cumulativeBundle === undefined &&
          object(catalogImports) &&
          Object.keys(catalogImports).length === 4 &&
          digest(catalogImports.bundleSha256) &&
          digest(catalogImports.hardwareSha256) &&
          digest(catalogImports.constructionFileSha256) &&
          digest(catalogImports.constructionSha256) &&
          additions.length > 0)) &&
      (cumulativeBundle === undefined ||
        (catalogImports === undefined &&
          object(cumulativeBundle) &&
          Object.keys(cumulativeBundle).length === 9 &&
          digest(cumulativeBundle.sha256) &&
          ['test', 'production'].includes(cumulativeBundle.environment) &&
          typeof cumulativeBundle.hostname === 'string' &&
          /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/.test(cumulativeBundle.hostname) &&
          /^[a-f0-9]{40}$/.test(cumulativeBundle.baselineCommit) &&
          /^[0-9]{4}_[a-z0-9_]+$/.test(cumulativeBundle.baselineSchema) &&
          (cumulativeBundle.hardwareSha256 === null || digest(cumulativeBundle.hardwareSha256)) &&
          ((cumulativeBundle.constructionFileSha256 === null &&
            cumulativeBundle.constructionSha256 === null) ||
            (digest(cumulativeBundle.constructionFileSha256) &&
              digest(cumulativeBundle.constructionSha256))) &&
          (cumulativeBundle.firmwareSha256 === null || digest(cumulativeBundle.firmwareSha256)) &&
          (additions.length === 0 || cumulativeBundle.constructionFileSha256 !== null))),
    'Invalid release qualification descriptor',
  );
  return value;
}

function decodeCumulativeComponent(value, expected, limit, name) {
  if (expected === null) {
    requireCheck(value === null, `Unexpected ${name} in cumulative bundle`);
    return null;
  }
  requireCheck(
    typeof value === 'string' && value.length <= Math.ceil(limit / 3) * 4,
    `Invalid ${name} size in cumulative bundle`,
  );
  const content = Buffer.from(value, 'base64');
  requireCheck(
    content.length > 0 &&
      content.length <= limit &&
      content.toString('base64') === value &&
      sha(content) === expected,
    `Cumulative ${name} checksum mismatch`,
  );
  return content;
}

function packageSetDigest(packages, construction = false) {
  return sha(
    Buffer.from(
      JSON.stringify(
        packages.map((item) =>
          construction
            ? [item.sourceRevision, item.sha256, item.packageSha256]
            : [item.sourceRevision, item.sha256],
        ),
      ),
    ),
  );
}

function packageSetRows(bytes, kind) {
  if (!bytes) return [];
  const data = JSON.parse(bytes.toString('utf8'));
  const construction = kind === 'construction';
  const format = construction
    ? 'emucat.cumulative-construction-packages'
    : 'emucat.cumulative-hardware-packages';
  const keys = construction
    ? ['format', 'version', 'packageSha256', 'packages']
    : ['format', 'version', 'packageSha256', 'packages'];
  requireCheck(
    object(data) &&
      Object.keys(data).length === keys.length &&
      keys.every((key) => Object.hasOwn(data, key)) &&
      data.format === format &&
      data.version === 1 &&
      digest(data.packageSha256) &&
      Array.isArray(data.packages) &&
      data.packages.length > 0 &&
      data.packages.length <= cumulativePackageCountLimit,
    `Invalid cumulative ${kind} package set`,
  );
  const seenRevisions = new Set();
  const seenDigests = new Set();
  const packages = data.packages.map((item) => {
    const itemKeys = construction
      ? ['sourceRevision', 'sha256', 'packageSha256', 'payload']
      : ['sourceRevision', 'sha256', 'payload'];
    requireCheck(
      object(item) &&
        Object.keys(item).length === itemKeys.length &&
        itemKeys.every((key) => Object.hasOwn(item, key)) &&
        /^[a-f0-9]{40}$/.test(item.sourceRevision) &&
        digest(item.sha256) &&
        (!construction || digest(item.packageSha256)) &&
        !seenRevisions.has(item.sourceRevision) &&
        !seenDigests.has(item.sha256),
      `Invalid cumulative ${kind} package receipt`,
    );
    seenRevisions.add(item.sourceRevision);
    seenDigests.add(item.sha256);
    const content = decodeCumulativeComponent(
      item.payload,
      item.sha256,
      construction ? 16 * MiB : 24 * MiB,
      `${kind} package`,
    );
    const packageData = JSON.parse(content.toString('utf8'));
    requireCheck(
      object(packageData) &&
        (construction
          ? packageData.sourceRevision === item.sourceRevision &&
            packageData.packageSha256 === item.packageSha256
          : packageData.source?.commit === item.sourceRevision),
      `Cumulative ${kind} package identity mismatch`,
    );
    return {
      sourceRevision: item.sourceRevision,
      sha256: item.sha256,
      ...(construction ? { packageSha256: item.packageSha256 } : {}),
      content,
      data: packageData,
    };
  });
  requireCheck(
    packageSetDigest(packages, construction) === data.packageSha256,
    `Cumulative ${kind} package set receipt mismatch`,
  );
  return packages;
}

function catalogTupleId(revision, id) {
  return revision === baselineHardwareCommit
    ? id
    : `config-${sha(Buffer.from(`${revision}:${id}`)).slice(0, 20)}`;
}

function catalogFirmwareId(revision, path) {
  const source = revision === baselineHardwareCommit ? path : `${revision}:${path}`;
  return `firmware-${sha(Buffer.from(source)).slice(0, 32)}`;
}

export function cumulativeImportPlan(hardwarePackages, constructionPackages) {
  const tupleProfiles = new Map();
  const firmware = [];
  const disks = [];
  const memberships = new Map();
  for (const { sourceRevision, data } of hardwarePackages) {
    const inventory = data.inventory;
    const tuples = inventory?.['hardware-configurations'];
    const assets = inventory?.['firmware-assets'];
    const geometries = inventory?.['hard-disk-geometries'];
    requireCheck(
      object(inventory) &&
        Array.isArray(tuples) &&
        Array.isArray(assets) &&
        Array.isArray(geometries),
      'Cumulative hardware package has no usable catalog inventory',
    );
    const assetsByPath = new Map(assets.map((asset) => [asset.path, asset]));
    const geometryIds = new Set(geometries.map(({ id }) => id));
    for (const tuple of tuples) {
      const tupleId = catalogTupleId(sourceRevision, tuple.id);
      const previousProfile = tupleProfiles.get(tupleId);
      requireCheck(
        typeof tuple.normalized_profile === 'string' &&
          (previousProfile === undefined || previousProfile === tuple.normalized_profile),
        'Cumulative hardware tuple has a conflicting profile identity',
      );
      tupleProfiles.set(tupleId, tuple.normalized_profile);
      for (const path of tuple.firmware ?? []) {
        const asset = assetsByPath.get(path);
        requireCheck(asset, `Cumulative hardware firmware reference is missing: ${path}`);
        firmware.push({
          tupleId,
          assetId: catalogFirmwareId(sourceRevision, path),
          retired: 0,
          originalSha256: asset.original_sha256,
          decodedSha256: asset.decoded_sha256,
        });
      }
      for (const [controllerIndex, controller] of (tuple.hdc ?? []).entries()) {
        if (!controller.table) continue;
        for (const [slot, drive] of (controller.drives ?? []).entries()) {
          if (drive.type === null || drive.type === undefined) continue;
          const templateId = `${controller.table.toLowerCase()}-type-${drive.type}`;
          if (geometryIds.has(templateId))
            disks.push({ tupleId, controllerIndex, slot, retired: 0, templateId });
        }
      }
    }
  }
  for (const { data } of constructionPackages) {
    for (const row of data.crosswalk ?? []) {
      if (!row.attach) continue;
      const id = scope(row.attach);
      const previous = memberships.get(id);
      requireCheck(
        previous === undefined || previous === row.definitionDigest,
        `Cumulative construction packages conflict at ${id}`,
      );
      memberships.set(id, row.definitionDigest);
    }
  }
  return { tupleProfiles, firmware, disks, memberships };
}

export function verifyCumulativeBundle(bytes, release, pin, target, baseline) {
  const approval = release.cumulativeBundle;
  requireCheck(
    approval && bytes.length <= cumulativeBundleLimit && sha(bytes) === approval.sha256,
    'Cumulative bundle does not match the approved checksum or exceeds the input limit',
  );
  requireCheck(
    approval.environment === target.environment &&
      approval.hostname === target.hostname &&
      approval.baselineCommit === baseline.commit &&
      approval.baselineSchema === baseline.schema,
    'Cumulative bundle target or production baseline does not match the installed host',
  );
  const parsed = JSON.parse(bytes.toString('utf8'));
  requireCheck(
    object(parsed) &&
      Object.keys(parsed).length === 9 &&
      parsed.format === 'emucat.cumulative-deployment' &&
      parsed.version === 1 &&
      parsed.release === release.release &&
      object(parsed.target) &&
      Object.keys(parsed.target).length === 2 &&
      parsed.target.environment === approval.environment &&
      parsed.target.hostname === approval.hostname &&
      object(parsed.baseline) &&
      Object.keys(parsed.baseline).length === 2 &&
      parsed.baseline.commit === approval.baselineCommit &&
      parsed.baseline.schema === approval.baselineSchema,
    'Invalid cumulative bundle identity',
  );
  const qualification = decodeCumulativeComponent(
    parsed.qualification,
    release.packageSha256,
    MiB,
    'qualification package',
  );
  const hardwareSet = decodeCumulativeComponent(
    parsed.hardware,
    approval.hardwareSha256,
    hardwarePackageSetLimit,
    'hardware package set',
  );
  const constructionSet = decodeCumulativeComponent(
    parsed.construction,
    approval.constructionFileSha256,
    constructionPackageSetLimit,
    'construction package set',
  );
  const firmware = decodeCumulativeComponent(
    parsed.firmware,
    approval.firmwareSha256,
    24 * MiB,
    'firmware package',
  );
  const evidence = verifyPackage(qualification, release, pin);
  const hardwarePackages = packageSetRows(hardwareSet, 'hardware');
  const constructionPackages = packageSetRows(constructionSet, 'construction');
  requireCheck(
    (constructionSet === null && approval.constructionSha256 === null) ||
      (constructionSet !== null &&
        constructionPackages.length > 0 &&
        JSON.parse(constructionSet.toString('utf8')).packageSha256 === approval.constructionSha256),
    'Cumulative construction package receipt mismatch',
  );
  if (firmware) {
    const packageData = JSON.parse(firmware.toString('utf8'));
    requireCheck(
      packageData.format === 'emucat.firmware-library' &&
        packageData.version === 2 &&
        object(packageData.target) &&
        Object.keys(packageData.target).length === 5 &&
        packageData.target.environment === approval.environment &&
        packageData.target.hostname === approval.hostname &&
        packageData.target.baselineCommit === approval.baselineCommit &&
        packageData.target.baselineSchema === approval.baselineSchema &&
        packageData.target.release === release.release,
      'Firmware package target does not match the cumulative bundle',
    );
  }
  return {
    qualification,
    hardwareSet,
    hardwarePackages,
    constructionSet,
    constructionPackages,
    firmware,
    evidence,
  };
}

export function buildCumulativeBundle({
  environment,
  hostname,
  baselineCommit,
  baselineSchema,
  release,
  qualification,
  hardware,
  construction,
  firmware,
}) {
  requireCheck(
    ['test', 'production'].includes(environment) &&
      /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/.test(hostname) &&
      /^[a-f0-9]{40}$/.test(baselineCommit) &&
      /^[0-9]{4}_[a-z0-9_]+$/.test(baselineSchema) &&
      /^[A-Za-z0-9./-]{1,40}$/.test(release),
    'Invalid cumulative bundle target, baseline or release',
  );
  const readComponent = (path, limit) => (path ? readBounded(path, limit) : null);
  const readPackageSet = (paths, kind) => {
    const inputs =
      paths === undefined || paths === null ? [] : Array.isArray(paths) ? paths : [paths];
    requireCheck(inputs.length <= cumulativePackageCountLimit, `Too many ${kind} packages`);
    if (!inputs.length) return null;
    const constructionSet = kind === 'construction';
    const sourceRevisions = new Set();
    const packageDigests = new Set();
    const packages = inputs.map((path) => {
      const content = readBounded(path, constructionSet ? 16 * MiB : 24 * MiB);
      const packageData = JSON.parse(content.toString('utf8'));
      requireCheck(object(packageData), `Invalid ${kind} package`);
      const sourceRevision = constructionSet
        ? packageData.sourceRevision
        : packageData.source?.commit;
      const packageSha256 = constructionSet ? packageData.packageSha256 : undefined;
      const packageDigest = sha(content);
      requireCheck(
        object(packageData) &&
          /^[a-f0-9]{40}$/.test(sourceRevision) &&
          (!constructionSet || digest(packageSha256)) &&
          !sourceRevisions.has(sourceRevision) &&
          !packageDigests.has(packageDigest),
        `Invalid or duplicate ${kind} package identity`,
      );
      sourceRevisions.add(sourceRevision);
      packageDigests.add(packageDigest);
      return {
        sourceRevision,
        sha256: packageDigest,
        ...(constructionSet ? { packageSha256 } : {}),
        payload: content.toString('base64'),
      };
    });
    const packageSha256 = packageSetDigest(packages, constructionSet);
    return Buffer.from(
      JSON.stringify({
        format: constructionSet
          ? 'emucat.cumulative-construction-packages'
          : 'emucat.cumulative-hardware-packages',
        version: 1,
        packageSha256,
        packages,
      }),
    );
  };
  const qualificationBytes = readComponent(qualification, MiB);
  const hardwareBytes = readPackageSet(hardware, 'hardware');
  const constructionBytes = readPackageSet(construction, 'construction');
  const firmwareBytes = readComponent(firmware, 24 * MiB);
  requireCheck(qualificationBytes, 'A qualification package is required');
  const constructionSha256 = constructionBytes
    ? JSON.parse(constructionBytes.toString('utf8')).packageSha256
    : null;
  if (firmwareBytes) {
    const packageData = JSON.parse(firmwareBytes.toString('utf8'));
    requireCheck(
      packageData.format === 'emucat.firmware-library' &&
        packageData.version === 2 &&
        object(packageData.target) &&
        packageData.target.environment === environment &&
        packageData.target.hostname === hostname &&
        packageData.target.baselineCommit === baselineCommit &&
        packageData.target.baselineSchema === baselineSchema &&
        packageData.target.release === release,
      'Firmware package target does not match the requested cumulative bundle',
    );
  }
  const content = Buffer.from(
    JSON.stringify({
      format: 'emucat.cumulative-deployment',
      version: 1,
      release,
      target: { environment, hostname },
      baseline: { commit: baselineCommit, schema: baselineSchema },
      qualification: qualificationBytes.toString('base64'),
      hardware: hardwareBytes?.toString('base64') ?? null,
      construction: constructionBytes?.toString('base64') ?? null,
      firmware: firmwareBytes?.toString('base64') ?? null,
    }),
  );
  requireCheck(
    content.length <= cumulativeBundleLimit,
    'Cumulative bundle exceeds the input limit',
  );
  return {
    content,
    approval: {
      sha256: sha(content),
      environment,
      hostname,
      baselineCommit,
      baselineSchema,
      hardwareSha256: hardwareBytes ? sha(hardwareBytes) : null,
      constructionFileSha256: constructionBytes ? sha(constructionBytes) : null,
      constructionSha256,
      firmwareSha256: firmwareBytes ? sha(firmwareBytes) : null,
    },
  };
}

export function verifyIntegrationBundle(bytes, release, pin, firmwareApproval) {
  const approval = release.integrationBundle;
  requireCheck(
    approval &&
      firmwareApproval.target === 'MARS' &&
      firmwareApproval.sha256 === approval.firmwareSha256,
    'Private integration bundle does not match the approved MARS inputs',
  );
  requireCheck(
    bytes.length <= integrationBundleLimit,
    'Private integration bundle exceeds the input limit',
  );
  requireCheck(sha(bytes) === approval.sha256, 'Private integration bundle checksum mismatch');
  const parsed = JSON.parse(bytes);
  requireCheck(
    object(parsed) && Object.keys(parsed).length === 3 && parsed.version === 1,
    'Invalid private integration bundle',
  );
  const decode = (text, limit, digest) => {
    requireCheck(
      typeof text === 'string' && text.length <= Math.ceil(limit / 3) * 4,
      'Invalid private integration input size',
    );
    const data = Buffer.from(text, 'base64');
    requireCheck(
      data.length > 0 &&
        data.length <= limit &&
        data.toString('base64') === text &&
        sha(data) === digest,
      'Private integration input checksum mismatch',
    );
    return data;
  };
  const qualification = decode(parsed.qualification, MiB, release.packageSha256);
  const firmware = decode(parsed.firmware, 24 * MiB, approval.firmwareSha256);
  requireCheck(firmware.length === firmwareApproval.bytes, 'Private firmware size mismatch');
  verifyPackage(qualification, release, pin);
  return { qualification, firmware };
}

export function verifyCatalogBundle(bytes, release, pin) {
  const imports = release.catalogImports;
  requireCheck(
    imports && bytes.length <= catalogBundleLimit && sha(bytes) === imports.bundleSha256,
    'Private catalog bundle checksum mismatch',
  );
  const data = JSON.parse(bytes);
  requireCheck(
    object(data) && Object.keys(data).length === 4 && data.version === 1,
    'Invalid private catalog bundle',
  );
  const decode = (value, limit, checksum) => {
    requireCheck(
      typeof value === 'string' && value.length <= Math.ceil(limit / 3) * 4,
      'Invalid private catalog input size',
    );
    const bytes = Buffer.from(value, 'base64');
    requireCheck(
      bytes.length > 0 &&
        bytes.length <= limit &&
        bytes.toString('base64') === value &&
        sha(bytes) === checksum,
      'Private catalog input checksum mismatch',
    );
    return bytes;
  };
  const qualification = decode(data.qualification, MiB, release.packageSha256);
  const hardware = decode(data.hardware, 6 * MiB, imports.hardwareSha256);
  const construction = decode(data.construction, MiB, imports.constructionFileSha256);
  verifyPackage(qualification, release, pin);
  requireCheck(
    JSON.parse(construction).packageSha256 === imports.constructionSha256,
    'Unexpected construction receipt',
  );
  return { qualification, hardware, construction };
}

export function verifyPackage(bytes, release, pin) {
  requireCheck(sha(bytes) === release.packageSha256, 'Qualification package checksum mismatch');
  const p = JSON.parse(bytes);
  requireCheck(
    p.format === 'emucat.pcx86.qualification-review' &&
      p.version === 1 &&
      p.archiveSha256 === pin.archiveSha256 &&
      p.profileSha256 === pin.profile?.sha256 &&
      Array.isArray(p.entries) &&
      p.entries.length === release.experimental + release.validated &&
      p.entries.every(
        (item) =>
          validScope(scope(item)) &&
          digest(item.definitionDigest) &&
          digest(item.evidenceSha256) &&
          item.result === 'passed' &&
          Array.isArray(item.firmware),
      ) &&
      new Set(p.entries.map(scope)).size === p.entries.length &&
      p.entries.filter(({ level }) => level === 'L2').length === release.experimental &&
      p.entries.filter(({ level }) => level === 'L3').length === release.validated &&
      release.additions.every((id) => p.entries.some((e) => scope(e) === id && e.level === 'L3')),
    'Qualification package does not match the release, runtime pin or approved scopes',
  );
  return p;
}

function stagedCumulativeImportPlan(directory) {
  const hardwarePath = join(directory, 'cumulative-hardware-set.json');
  const constructionPath = join(directory, 'cumulative-construction-set.json');
  const hardware = existsSync(hardwarePath)
    ? packageSetRows(readBounded(hardwarePath, hardwarePackageSetLimit), 'hardware')
    : [];
  const construction = existsSync(constructionPath)
    ? packageSetRows(readBounded(constructionPath, constructionPackageSetLimit), 'construction')
    : [];
  return cumulativeImportPlan(hardware, construction);
}

function plannedImportRevisions(plannedImports) {
  const revisions = new Set();
  for (const id of plannedImports?.memberships.keys() ?? []) {
    const [profileId, revision, tupleId] = id.split('/');
    if (plannedImports.tupleProfiles.get(tupleId) === profileId)
      revisions.add(`${profileId}/${revision}`);
  }
  return revisions;
}

export function verifyCatalog(
  snapshot,
  evidence,
  release,
  beforeImports = false,
  plannedImports = null,
  allowPlannedFirmware = false,
) {
  requireCheck(
    snapshot.format === 'emucat.pcx86.catalog-snapshot' && snapshot.version === 1,
    'Invalid construction catalog census',
  );
  const members = new Map(snapshot.memberships.map((item) => [scope(item), item]));
  const additions = new Set(release.additions);
  const plannedRevisions = plannedImportRevisions(plannedImports);
  for (const id of additions) plannedRevisions.add(id.slice(0, id.lastIndexOf('/')));
  for (const entry of evidence.entries) {
    const id = scope(entry);
    const item = members.get(id);
    const revision = `${entry.profileId}/${entry.revision}`;
    const plannedMembership =
      plannedImports?.memberships.get(id) === entry.definitionDigest &&
      plannedImports?.tupleProfiles.get(entry.tupleId) === entry.profileId;
    const pendingMembership =
      beforeImports &&
      (release.catalogImports || release.cumulativeBundle?.constructionFileSha256) &&
      (additions.has(id) || plannedMembership) &&
      (!item || (item.state === 'draft' && item.attachedDigest === null));
    if (!pendingMembership)
      requireCheck(
        item?.attachedDigest === entry.definitionDigest &&
          (item.state === 'published' ||
            (item.state === 'draft' && plannedRevisions.has(revision))),
        `Catalog membership does not match: ${id}`,
      );
    for (const asset of entry.firmware) {
      requireCheck(
        snapshot.firmware.some(
          (row) =>
            row.tupleId === entry.tupleId &&
            row.assetId === asset.assetId &&
            row.retired === 0 &&
            row.originalSha256 === asset.originalSha256 &&
            row.decodedSha256 === asset.decodedSha256,
        ) ||
          (beforeImports &&
            plannedImports?.firmware.some(
              (row) =>
                row.tupleId === entry.tupleId &&
                row.assetId === asset.assetId &&
                row.retired === 0 &&
                row.originalSha256 === asset.originalSha256 &&
                row.decodedSha256 === asset.decodedSha256,
            )) ||
          (allowPlannedFirmware &&
            plannedImports?.firmware.some(
              (row) =>
                row.tupleId === entry.tupleId &&
                row.assetId === asset.assetId &&
                row.retired === 0 &&
                row.originalSha256 === asset.originalSha256 &&
                row.decodedSha256 === asset.decodedSha256,
            )),
        `Catalog firmware does not match: ${id}`,
      );
    }
    if (entry.diskTemplateId)
      requireCheck(
        snapshot.disks.some(
          (row) =>
            row.tupleId === entry.tupleId &&
            row.controllerIndex === 0 &&
            row.slot === 0 &&
            row.retired === 0 &&
            row.templateId === entry.diskTemplateId,
        ) ||
          (beforeImports &&
            plannedImports?.disks.some(
              (row) =>
                row.tupleId === entry.tupleId &&
                row.controllerIndex === 0 &&
                row.slot === 0 &&
                row.retired === 0 &&
                row.templateId === entry.diskTemplateId,
            )),
        `Catalog disk does not match: ${id}`,
      );
  }
}

export function cumulativeQualificationAdditions(snapshot, evidence, release, plannedImports) {
  verifyCatalog(snapshot, evidence, release, false, plannedImports);
  const members = new Map(snapshot.memberships.map((item) => [scope(item), item]));
  const draftRevisions = new Set(
    evidence.entries
      .filter((entry) => members.get(scope(entry))?.state === 'draft')
      .map((entry) => `${entry.profileId}/${entry.revision}`),
  );
  const additions = [];
  for (const entry of evidence.entries) {
    const id = scope(entry);
    const item = members.get(id);
    if (!draftRevisions.has(`${entry.profileId}/${entry.revision}`)) continue;
    requireCheck(item?.state === 'draft', `Qualification revision state is inconsistent: ${id}`);
    additions.push(id);
  }
  return additions;
}

function request(origin, route, { host, method = 'GET' } = {}) {
  const result = spawnSync(
    'curl',
    [
      '--disable',
      '--suppress-connect-headers',
      '--silent',
      '--show-error',
      '--max-time',
      '10',
      '--max-filesize',
      String(MiB),
      '--dump-header',
      '-',
      ...(host ? ['--header', `Host: ${host}`] : []),
      '--request',
      method,
      `${origin}${route}`,
    ],
    { maxBuffer: 2 * MiB },
  );
  requireCheck(result.status === 0, 'HTTP transport failed');
  const raw = result.stdout;
  const end = raw.indexOf('\r\n\r\n');
  requireCheck(end >= 0, 'Invalid HTTP response');
  const [status, ...headers] = raw.subarray(0, end).toString('latin1').split('\r\n');
  const values = (name) =>
    headers
      .filter((line) => line.toLowerCase().startsWith(`${name}:`))
      .map((line) => line.slice(name.length + 1).trim());
  return { status: Number(status.split(' ')[1]), values, body: raw.subarray(end + 4) };
}

const directive = (response, name) =>
  response
    .values('content-security-policy')
    .flatMap((value) => value.split(';').map((part) => part.trim().split(/\s+/)))
    .filter(([key]) => key === name)
    .map(([, ...tokens]) => tokens.sort().join(' '));

function probeApplication(origin, runtimeOrigins) {
  const ready = request(origin, '/api/v1/ready');
  const readiness = JSON.parse(ready.body);
  requireCheck(
    ready.status === 200 &&
      readiness.status === 'ready' &&
      readiness.checks?.database === 'ok' &&
      readiness.checks?.migrations === 'ok',
    'API/database not ready',
  );
  if (!runtimeOrigins.length) return;
  const page = request(origin, '/');
  const expected = [...runtimeOrigins].sort().join(' ');
  requireCheck(
    page.status === 200 &&
      directive(page, 'frame-src').includes(expected) &&
      directive(page, 'frame-src').every((value) => value === expected),
    'Unexpected app frame-src',
  );
}

function probeRuntime(ingress, origin, appOrigin, pin, manifestSha256) {
  const prefix = `/${pin.archiveSha256}`;
  const host = new URL(origin).hostname;
  for (const [path, status, method] of [
    [`${prefix}/runtime.html`, 200, 'GET'],
    [`${prefix}/manifest.json`, 200, 'GET'],
    [`${prefix}/unknown-asset`, 404, 'GET'],
    ['/api/v1/ready', 404, 'GET'],
    [`/${'0'.repeat(64)}/runtime.html`, 404, 'GET'],
    [`${prefix}/runtime.html`, 403, 'POST'],
  ]) {
    const reply = request(ingress, path, { host, method });
    requireCheck(
      method === 'POST' ? [403, 404, 405].includes(reply.status) : reply.status === status,
      `Unexpected HTTP status for ${method} ${path}`,
    );
    requireCheck(!reply.values('set-cookie').length, 'Runtime must not set cookies');
    if (status === 200) {
      requireCheck(
        directive(reply, 'frame-ancestors').length > 0 &&
          directive(reply, 'frame-ancestors').every((value) => value === appOrigin) &&
          directive(reply, 'default-src').includes("'none'") &&
          reply.values('x-content-type-options').includes('nosniff') &&
          reply.values('referrer-policy').includes('no-referrer') &&
          reply.values('cache-control').some((value) => /(?:^|,\s*)immutable(?:,|$)/i.test(value)),
        'Unexpected runtime frame-ancestors, CSP or cache policy',
      );
      if (path.endsWith('manifest.json'))
        requireCheck(
          sha(reply.body) === (pin.manifestSha256 ?? manifestSha256),
          'Served runtime manifest digest mismatch',
        );
    }
  }
}

function report(raw, state) {
  const fields = {};
  const checks = [];
  const errors = [];
  const warnings = [];
  for (const line of raw.trimEnd().split('\n')) {
    const [at, key, value, reason] = line.split('\t');
    if (key === 'check') checks.push({ at, status: value, reason });
    else if (key === 'error') errors.push({ at, code: value, reason });
    else if (key === 'warning') warnings.push({ at, code: value, reason });
    else if (key === 'verificationFailure') fields[key] = JSON.parse(value);
    else if (key !== 'pid') fields[key] = value;
  }
  if (fields.runningCommitStatus === 'unknown') fields.runningCommit = null;
  return {
    ...fields,
    overallStatus:
      fields.done === 'succeeded'
        ? 'completed'
        : fields.maintenance === 'true'
          ? fields.activationAttempted === 'true'
            ? 'application_update_incomplete'
            : 'recovery_required'
          : fields.done === 'failed'
            ? 'failed'
            : state || 'in_progress',
    ...(state ? { processStatus: state } : {}),
    checks,
    errors,
    warnings,
  };
}

function verificationFailure(component, log) {
  const result = { target: `${component}:verify`, ...(log ? { logPath: log } : {}) };
  if (component !== 'web' || !log) return result;
  // Consume only the structured reporter record, not human-readable Vitest or Docker diagnostics.
  const marker = /^(?:#\d+ \d+(?:\.\d+)? )?EMUCAT_WEB_VERIFY_RESULT (\{.{1,2000}\})$/gm;
  const output = readBounded(log, 32 * MiB).toString('utf8');
  for (const [, line] of output.matchAll(marker)) {
    let summary;
    try {
      summary = JSON.parse(line);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      continue;
    }
    if (
      !summary ||
      ![summary.passed, summary.failed].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      continue;
    const first = summary.firstFailure;
    return {
      ...result,
      passed: summary.passed,
      failed: summary.failed,
      ...(summary.failed > 0 &&
      /^test\/[A-Za-z0-9_/.-]+\.test\.tsx?$/.test(first?.file) &&
      typeof first?.name === 'string' &&
      first.name.length <= 240 &&
      [
        'Assertion failed',
        'Type error',
        'Reference error',
        'Range error',
        'Syntax error',
        'Test failed',
      ].includes(first.error)
        ? { firstFailure: { file: first.file, name: first.name, error: first.error } }
        : {}),
    };
  }
  return result;
}

async function verifyRestoredMedia(inventory, directory) {
  const lines = createInterface({ input: createReadStream(inventory) });
  let header = true;
  for await (const record of lines) {
    if (header) {
      header = false;
      continue;
    }
    const { path, sha256, size } = JSON.parse(record);
    requireCheck(
      /^persistent\/committed\/[a-f0-9-]{36}\.raw$/.test(path) &&
        digest(sha256) &&
        Number.isSafeInteger(size) &&
        size > 0,
      'Invalid checkpoint media inventory record',
    );
    const hash = createHash('sha256');
    let byteLength = 0;
    for await (const chunk of createReadStream(join(directory, path))) {
      byteLength += chunk.length;
      requireCheck(byteLength <= size, 'Restored checkpoint media exceeds the recorded size');
      hash.update(chunk);
    }
    requireCheck(
      byteLength === size && hash.digest('hex') === sha256,
      'Restored checkpoint media does not match its inventory',
    );
  }
  requireCheck(!header, 'Empty checkpoint media inventory');
}

async function main([command, ...args]) {
  switch (command) {
    case 'descriptor': {
      const d = releaseDescriptor(json(args[0]));
      console.log(
        [
          d.release,
          d.packageSha256,
          d.revisionImpactSha256,
          d.experimental,
          d.validated,
          ...d.additions,
        ].join('\n'),
      );
      break;
    }
    case 'cumulative-approvals': {
      const { cumulativeBundle } = releaseDescriptor(json(args[0]));
      if (cumulativeBundle)
        console.log(
          [
            cumulativeBundle.sha256,
            cumulativeBundle.hardwareSha256 ?? '',
            cumulativeBundle.constructionSha256 ?? '',
            cumulativeBundle.firmwareSha256 ?? '',
          ].join('\n'),
        );
      break;
    }
    case 'package': {
      const bytes = args[1] === '-' ? await readInput() : readBounded(args[1]);
      verifyPackage(bytes, releaseDescriptor(json(args[0])), json(args[2]));
      await pipeline(Readable.from([bytes]), process.stdout);
      break;
    }
    case 'cumulative-bundle': {
      const release = releaseDescriptor(json(args[0]));
      const bytes =
        args[1] === '-'
          ? await readInput(cumulativeBundleLimit)
          : readBounded(args[1], cumulativeBundleLimit);
      const files = verifyCumulativeBundle(
        bytes,
        release,
        json(args[2]),
        { environment: args[3], hostname: args[4] },
        { commit: args[5], schema: args[6] },
      );
      const output = args[7];
      writeFileSync(join(output, 'qualification.json'), files.qualification, {
        mode: 0o600,
        flag: 'wx',
      });
      if (files.hardwareSet)
        writeFileSync(join(output, 'cumulative-hardware-set.json'), files.hardwareSet, {
          mode: 0o600,
          flag: 'wx',
        });
      for (const [index, item] of files.hardwarePackages.entries()) {
        writeFileSync(join(output, `hardware-${index}.json`), item.content, {
          mode: 0o600,
          flag: 'wx',
        });
        writeFileSync(join(output, `hardware-${index}.sha256`), `${item.sha256}\n`, {
          mode: 0o600,
          flag: 'wx',
        });
      }
      if (files.constructionSet)
        writeFileSync(join(output, 'cumulative-construction-set.json'), files.constructionSet, {
          mode: 0o600,
          flag: 'wx',
        });
      for (const [index, item] of files.constructionPackages.entries()) {
        writeFileSync(join(output, `construction-${index}.json`), item.content, {
          mode: 0o600,
          flag: 'wx',
        });
        writeFileSync(join(output, `construction-${index}.sha256`), `${item.packageSha256}\n`, {
          mode: 0o600,
          flag: 'wx',
        });
      }
      if (files.firmware)
        writeFileSync(join(output, 'firmware.json'), files.firmware, {
          mode: 0o600,
          flag: 'wx',
        });
      break;
    }
    case 'pack-cumulative': {
      requireCheck(args.length >= 13 && args.length % 2 === 1, 'Invalid pack-cumulative arguments');
      const options = {};
      const repeated = new Set(['--hardware', '--construction']);
      const allowed = new Set([
        '--environment',
        '--hostname',
        '--baseline-commit',
        '--baseline-schema',
        '--release',
        '--qualification',
        '--hardware',
        '--construction',
        '--firmware',
      ]);
      for (let i = 0; i < args.length - 1; i += 2) {
        requireCheck(allowed.has(args[i]) && args[i + 1], 'Invalid pack-cumulative option');
        if (repeated.has(args[i])) {
          options[args[i]] ??= [];
          options[args[i]].push(args[i + 1]);
        } else {
          requireCheck(!Object.hasOwn(options, args[i]), 'Duplicate pack-cumulative option');
          options[args[i]] = args[i + 1];
        }
      }
      requireCheck(
        [
          '--environment',
          '--hostname',
          '--baseline-commit',
          '--baseline-schema',
          '--release',
          '--qualification',
        ].every((key) => options[key]),
        'pack-cumulative requires target, baseline, release and qualification inputs',
      );
      const built = buildCumulativeBundle({
        environment: options['--environment'],
        hostname: options['--hostname'],
        baselineCommit: options['--baseline-commit'],
        baselineSchema: options['--baseline-schema'],
        release: options['--release'],
        qualification: options['--qualification'],
        hardware: options['--hardware'],
        construction: options['--construction'],
        firmware: options['--firmware'],
      });
      const output = args[args.length - 1];
      writeFileSync(output, built.content, { mode: 0o600, flag: 'wx' });
      console.log(JSON.stringify(built.approval));
      break;
    }
    case 'catalog-bundle': {
      const release = releaseDescriptor(json(args[0]));
      const bytes =
        args[1] === '-'
          ? await readInput(catalogBundleLimit)
          : readBounded(args[1], catalogBundleLimit);
      const files = verifyCatalogBundle(bytes, release, json(args[2]));
      for (const [name, content] of Object.entries(files))
        writeFileSync(join(args[3], `${name}.json`), content, { mode: 0o600, flag: 'wx' });
      break;
    }
    case 'catalog-imports': {
      const { catalogImports } = releaseDescriptor(json(args[0]));
      if (catalogImports)
        console.log([catalogImports.hardwareSha256, catalogImports.constructionSha256].join('\n'));
      break;
    }
    case 'integration-digest': {
      const { integrationBundle } = releaseDescriptor(json(args[0]));
      if (integrationBundle) console.log(integrationBundle.firmwareSha256);
      break;
    }
    case 'integration-bundle': {
      const release = releaseDescriptor(json(args[0]));
      const bytes =
        args[1] === '-'
          ? await readInput(integrationBundleLimit)
          : readBounded(args[1], integrationBundleLimit);
      const { qualification, firmware } = verifyIntegrationBundle(
        bytes,
        release,
        json(args[2]),
        json(args[3]),
      );
      writeFileSync(join(args[4], 'package.json'), qualification, { mode: 0o600, flag: 'wx' });
      writeFileSync(join(args[4], 'firmware.json'), firmware, { mode: 0o600, flag: 'wx' });
      break;
    }
    case 'input':
      await pipeline(
        Readable.from([
          readBounded(
            args[0],
            args[1] === 'cumulative' ? cumulativeBundleLimit : integrationBundleLimit,
          ),
        ]),
        process.stdout,
      );
      break;
    case 'firmware-bundle': {
      const approval = json(args[0]);
      const limit = 24 * MiB;
      requireCheck(
        approval.target === 'MARS' &&
          digest(approval.sha256) &&
          Number.isSafeInteger(approval.bytes) &&
          approval.bytes > 0 &&
          approval.bytes <= limit,
        'Invalid firmware library approval',
      );
      const bytes = args[1] === '-' ? await readInput(limit) : readBounded(args[1], limit);
      requireCheck(
        bytes.length === approval.bytes &&
          createHash('sha256').update(bytes).digest('hex') === approval.sha256,
        'Private firmware bundle does not match the reviewed bytes',
      );
      writeFileSync(args[2], bytes, { mode: 0o600, flag: 'wx' });
      console.log(approval.sha256);
      break;
    }
    case 'catalog': {
      const d = releaseDescriptor(json(args[0]));
      verifyCatalog(
        json(args[3], 16 * MiB),
        verifyPackage(readBounded(args[1]), d, json(args[2])),
        d,
        args[4] === 'before-imports',
        args[5] ? stagedCumulativeImportPlan(args[5]) : null,
        args[4] === 'after-catalog-imports',
      );
      break;
    }
    case 'cumulative-additions': {
      requireCheck(args.length === 5, 'Invalid cumulative qualification arguments');
      const d = releaseDescriptor(json(args[0]));
      const packageEvidence = verifyPackage(readBounded(args[1]), d, json(args[2]));
      const additions = cumulativeQualificationAdditions(
        json(args[3], 16 * MiB),
        packageEvidence,
        d,
        stagedCumulativeImportPlan(args[4]),
      );
      if (additions.length) console.log(additions.join('\n'));
      break;
    }
    case 'probe-app':
      probeApplication(args[0], args.slice(1).filter(Boolean));
      break;
    case 'probe-runtime':
      probeRuntime(args[0], args[1], args[2], json(args[3]), args[4]);
      break;
    case 'report':
      console.log(JSON.stringify(report(readBounded(args[0]).toString(), args[1]), null, 2));
      break;
    case 'verification-failure':
      console.log(JSON.stringify(verificationFailure(args[0], args[1])));
      break;
    case 'restore-media':
      await verifyRestoredMedia(args[0], args[1]);
      break;
    default:
      throw new Error('Unknown deployment helper command');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    const systemError =
      typeof error?.code === 'string' &&
      (typeof error.syscall === 'string' || error.code === 'ERR_STREAM_PREMATURE_CLOSE');
    if (error instanceof PrivateInputError || systemError) {
      // Avoid printing filesystem paths or package data in the deployment event stream.
      console.error(
        `Deployment I/O failed: ${
          systemError ? `${error.syscall ?? 'stream'} (${error.code})` : error.message
        }`,
      );
      process.exitCode = 2;
    } else {
      console.error(
        `Deployment verification failed: ${error instanceof SyntaxError ? 'invalid JSON' : error.message}`,
      );
      process.exitCode = 1;
    }
  }
}
