import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { URL } from 'node:url';
import {
  authenticatePcx86CapabilityProfile,
  constructionFloppyGeometries,
  evaluatePcx86Capability,
} from '../../../apps/api/src/browser-construction/capability-profile.ts';

const args = process.argv.slice(2);
if (args.length < 3 || args.length > 4)
  throw new Error(
    'Usage: node catalog-census.mjs B3_PACKAGE B55_PROPOSAL ABI3_MANIFEST [B5C1_OR_B5C2_REVIEW]',
  );
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const [b3Path, b55Path, manifestPath, reviewPath] = args;
const b3 = read(b3Path);
const b55 = read(b55Path);
const manifest = read(manifestPath);
const pin = read(new URL('../../../deploy/browser-construction-runtime-pin.json', import.meta.url));
if (
  b3.source.commit !== b55.sourceRevision ||
  b55.definitions.length !== 88 ||
  b55.inventory.length !== 109 ||
  b55.crosswalk.filter((x) => x.attach).length !== 85 ||
  sha(b3Path) !== '84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080' ||
  sha(b55Path) !== 'd167366b2b8955ff26527e77bf420668acf7b72721af5afb6d4a8995682c9d55' ||
  sha(manifestPath) !== pin.manifestSha256
)
  throw new Error(
    'Unexpected historical inventory or runtime manifest; use the documented input bytes',
  );
const runtimeProfile = authenticatePcx86CapabilityProfile(
  manifest.constructionProfile,
  pin.profile.sha256,
);
const admissions = new Map(
  await Promise.all(
    b55.definitions.map(async (definition) => [
      definition.digest,
      await evaluatePcx86Capability(definition, runtimeProfile),
    ]),
  ),
);
const review = reviewPath ? read(reviewPath) : undefined;
const prior =
  reviewPath &&
  sha(reviewPath) === '6ed4e3086a08282e704f044ac0b3c7ec787f84a4a3c11b122259791cd8411964';
if (
  review &&
  !prior &&
  (review.profileSha256 !== pin.profile.sha256 ||
    review.archiveSha256 !== pin.archiveSha256 ||
    sha(reviewPath) !== 'd37631fe97a6f82fd030d9d1d5178d9b4875bd95f3bd13427caafcd2f0482232')
)
  throw new Error('B5c.2 review does not match the assessed exact package');
const validated = new Map([
  ['config-e39dd56afe9aff40c023', 'xt-type-3'],
  ['config-751309fcea71e47f947a', 'xt-type-3'],
  ['config-5a2e2e047c85384d3669', 'at-type-2'],
  ['config-9079d37a7a78cdae6827', 'compaq-type-5'],
  ['config-0a9c22d99c887f08c521', 'compaq-type-5'],
  ['config-9a0ae2bc1b7e47cab38d', 'compaq-type-5'],
  ['config-b2d8fe534dbf274e52ee', 'compaq-type-5'],
  ['config-c76dc7fc3c82e2871e39', 'compaq-type-5'],
]);
const legacy = new Map([
  ['config-9fbbe8a61850c1a18cd8', 360],
  ['config-82fd7b5061557fcf79ef', 360],
  ['config-f8611ecfdd546471bc08', 1200],
]);
const byRoot = new Map(b55.inventory.map((row) => [row.root, row]));
const byDigest = new Map(b55.definitions.map((row) => [row.digest, row]));
const crosswalk = new Map(b55.crosswalk.map((row) => [row.definitionDigest, row]));
const profiles = b3.inventory['normalized-hardware-profiles'];
const configs = b3.inventory['hardware-configurations'];
if (configs.length !== 130 || profiles.length !== 81)
  throw new Error('Expected the full B3 inventory (130 configurations, 81 profiles)');
const shapes = [160, 180, 250.25, 320, 360, 720, 1200, 1440, 1680, 1840, 2880];
const columns = [
  'family',
  'profile_id',
  'revision',
  'tuple_id',
  'display_name',
  'source_root',
  'source_format',
  'source_revision',
  'definition_digest',
  'projection',
  'reviewed_attachment',
  'runtime_abi',
  'definition_admission',
  'drive',
  'physical_kib',
  'bridge_media_kib',
  'qualification_scope',
  'creator_status',
  'evidence_scope',
  'discrepancy',
  ...shapes.map((size) => `media_${String(size).replace('.', 'p')}_kib`),
];
const rows = [];
function line(item, profile, abi, drive, slotCount, projection, digest, attachment, qual, reason) {
  const supported = drive?.media ?? [];
  const admission = admissions.get(digest);
  const refusal = admission && !admission.admitted ? admission.reason.code : '';
  const available =
    abi === 2
      ? 'curated-conditional'
      : attachment !== 'exact'
        ? 'not-offered-as-this-construction'
        : refusal
          ? 'not-offered-runtime-refusal'
          : /^L[23]-passed/.test(qual)
            ? 'conditional-exact-reviewed-scope'
            : 'verify-exact-review-and-publication';
  const thisProbe =
    abi === 3 &&
    drive &&
    attachment === 'exact' &&
    (item.id === 'config-0a9c22d99c887f08c521'
      ? 'B5f-bridge-1440-refused'
      : item.id === 'config-c76dc7fc3c82e2871e39'
        ? drive.id === 'A'
          ? 'B5f-original-1440-Disk1-and-Disk2-guest-boot'
          : 'B5f-original-1440-Disk1-3-4-guest-dir;Disk2-exchange'
        : '');
  const evidence =
    thisProbe ||
    (abi === 2 || drive ? 'source-analysis;no-per-geometry-guest-claim' : 'unknown-or-absent');
  rows.push([
    item.family,
    profile.id,
    1,
    item.id,
    item.display_name,
    item.source,
    item.format,
    b55.sourceRevision,
    digest,
    projection,
    attachment,
    abi,
    abi === 2 ? 'curated' : admission?.admitted ? 'admitted' : refusal || 'not-evaluated',
    drive?.id ?? 'none',
    drive?.capacity ?? '',
    supported.join(';'),
    qual,
    available,
    evidence,
    reason,
    ...shapes.map((size) =>
      !drive
        ? slotCount === 0
          ? 'no-drive'
          : 'unknown'
        : refusal
          ? 'definition-refused'
          : size === 1440 && thisProbe
            ? thisProbe
            : supported.includes(size)
              ? 'bridge-admitted-source'
              : 'bridge-unsupported-source',
    ),
  ]);
}
for (const item of configs) {
  const members = profiles.filter((profile) => profile.members.includes(item.id));
  const inventory = byRoot.get(item.source);
  const definition = byDigest.get(inventory?.digest);
  const attachment = crosswalk.get(definition?.digest)?.attach;
  const slots = definition?.components.find((part) => part.type === 'fdc')?.slots ?? [];
  for (const profile of members.length ? members : [{ id: '' }]) {
    const exact = attachment?.tupleId === item.id && attachment.profileId === profile.id;
    const entries =
      review?.entries.filter(
        (entry) =>
          exact &&
          entry.tupleId === item.id &&
          entry.profileId === profile.id &&
          entry.definitionDigest === definition.digest,
      ) ?? [];
    const recorded = entries.map(
      (entry) =>
        `${entry.level}-${entry.result}:${entry.diskTemplateId ?? 'no-hdd'}${prior ? ':B5c1-carried-per-B5c2-report' : ''}`,
    );
    if (
      (!review || prior) &&
      validated.has(item.id) &&
      !entries.some((entry) => entry.level === 'L3')
    )
      recorded.push(`L3-passed:${validated.get(item.id)}:B5c2-historical-report`);
    const qual = !exact
      ? 'not-exactly-attached'
      : recorded.length
        ? recorded.join(';')
        : review && !prior
          ? 'not-in-B5c2-review'
          : 'not-evidenced-for-exact-B5c2-scope';
    const why = !definition
      ? (inventory?.status ?? 'not-in-XML-compiler-inventory')
      : !exact
        ? 'no-exact-reviewed-attachment'
        : item.id === 'config-0a9c22d99c887f08c521'
          ? 'software-page-mount-not-inherited;1440-refused'
          : '';
    const abi = definition ? 3 : '';
    if (slots.length) {
      for (const slot of slots)
        line(
          item,
          profile,
          abi,
          {
            id: slot.id,
            capacity: slot.capacityKiB,
            media: constructionFloppyGeometries(runtimeProfile, slot.capacityKiB).map(
              (shape) => shape.reduce((a, b) => a * b, 1) / 1024,
            ),
          },
          slots.length,
          inventory?.status,
          definition.digest,
          exact ? 'exact' : 'not-exact',
          qual,
          why,
        );
    } else {
      line(
        item,
        profile,
        abi,
        null,
        definition ? 0 : undefined,
        inventory?.status ?? 'outside-XML-inventory',
        definition?.digest ?? '',
        exact ? 'exact' : 'not-exact',
        qual,
        why,
      );
    }
    if (legacy.has(item.id)) {
      const capacity = legacy.get(item.id);
      for (const id of ['A', 'B'])
        line(
          item,
          profile,
          2,
          {
            id,
            capacity,
            media: capacity === 360 ? [360] : [360, 1200],
          },
          2,
          'curated',
          '',
          'legacy',
          'curated-ABI2-policy',
          'legacy-runtime-not-upgraded-in-place',
        );
    }
  }
}
const escape = (cell) => {
  const text = String(cell ?? '');
  if (/^[=+\-@\t\r]/.test(text)) throw new Error('Unexpected spreadsheet formula-like data');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
process.stdout.write([columns, ...rows].map((row) => row.map(escape).join(',')).join('\n') + '\n');
