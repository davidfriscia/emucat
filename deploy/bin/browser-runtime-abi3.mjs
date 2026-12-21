import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import manifestSchema from './pcx86-abi3/manifest.schema.json' with { type: 'json' };
import profileSchema from './pcx86-abi3/profile.schema.json' with { type: 'json' };

const profileId = profileSchema.properties.id.const;
const profileVersion = profileSchema.properties.version.const;
const engineBaseline = manifestSchema.properties.engineBaseline.enum[0];
const digest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// This verifier only interprets the keywords used by the two vendored, trusted schemas.
function matches(value, schema) {
  if (
    Object.keys(schema).some(
      (key) =>
        ![
          '$schema',
          '$ref',
          'title',
          'type',
          'enum',
          'const',
          'properties',
          'required',
          'additionalProperties',
          'items',
          'minItems',
          'maxItems',
          'uniqueItems',
          'minimum',
          'maximum',
          'pattern',
          'maxLength',
          'allOf',
          'contains',
          'minContains',
          'maxContains',
          'dependentSchemas',
        ].includes(key),
    )
  )
    throw new Error('Unsupported browser runtime ABI 3 schema keyword');
  if (schema.$ref !== undefined)
    return schema.$ref === './profile.schema.json' && matches(value, profileSchema);
  if (Object.hasOwn(schema, 'const')) return isDeepStrictEqual(value, schema.const);
  if (schema.enum) return schema.enum.some((entry) => isDeepStrictEqual(value, entry));
  if (schema.allOf && !schema.allOf.every((predicate) => matches(value, predicate))) return false;
  if (schema.contains && Array.isArray(value)) {
    const count = value.filter((entry) => matches(entry, schema.contains)).length;
    if (count < (schema.minContains ?? 1) || count > (schema.maxContains ?? Infinity)) return false;
  }
  if (
    schema.dependentSchemas &&
    object(value) &&
    Object.entries(schema.dependentSchemas).some(
      ([key, predicate]) => Object.hasOwn(value, key) && !matches(value, predicate),
    )
  )
    return false;
  switch (schema.type ?? (schema.properties || schema.required ? 'object' : undefined)) {
    case 'object':
      return (
        object(value) &&
        (schema.required ?? []).every((key) => Object.hasOwn(value, key)) &&
        Object.keys(value).every((key) =>
          Object.hasOwn(schema.properties ?? {}, key)
            ? matches(value[key], schema.properties[key])
            : schema.additionalProperties !== false,
        )
      );
    case 'array':
      return (
        Array.isArray(value) &&
        value.length >= schema.minItems &&
        value.length <= schema.maxItems &&
        value.every((entry) => matches(entry, schema.items)) &&
        (!schema.uniqueItems || new Set(value.map(canonical)).size === value.length)
      );
    case 'integer':
      return Number.isSafeInteger(value) && value >= schema.minimum && value <= schema.maximum;
    case 'string':
      return (
        typeof value === 'string' &&
        value.length <= schema.maxLength &&
        new RegExp(schema.pattern).test(value)
      );
    case undefined:
      if (schema.contains || schema.allOf || schema.dependentSchemas) return true;
      throw new Error('Unsupported browser runtime ABI 3 schema type');
    default:
      throw new Error('Unsupported browser runtime ABI 3 schema type');
  }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (object(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export function abi3ProfileDigest(value) {
  const profile = { ...value };
  delete profile.sha256;
  return createHash('sha256').update(canonical(profile)).digest('hex');
}

export function abi3PinIdentity(pin, preview) {
  return (
    pin.bridgeProtocol === 3 &&
    pin.adapterCompatibility === 3 &&
    /^pcx86-emucat-abi3-[a-z0-9][a-z0-9.-]{0,48}$/.test(pin.release) &&
    pin.release.endsWith('-preview') === preview &&
    pin.engineBaseline === engineBaseline &&
    Array.isArray(pin.constructionVersions) &&
    pin.constructionVersions[0] === 1 &&
    (pin.constructionVersions.length === 1 ||
      (pin.constructionVersions.length === 2 && pin.constructionVersions[1] === 2)) &&
    object(pin.profile) &&
    Object.keys(pin.profile).length === 3 &&
    pin.profile.id === profileId &&
    pin.profile.version === profileVersion &&
    digest(pin.profile.sha256) &&
    digest(pin.manifestSha256)
  );
}

export function abi3ManifestIdentity(manifest, pin, preview) {
  if (
    !matches(manifest, manifestSchema) ||
    manifest.release !== pin.release ||
    manifest.sourceCommit !== pin.sourceCommit ||
    !isDeepStrictEqual(manifest.constructionVersions, pin.constructionVersions) ||
    (manifest.generatedNvram === true &&
      (!manifest.nvramCodec || !pin.constructionVersions.includes(2))) ||
    (manifest.generatedRawNvram &&
      new Set(manifest.generatedRawNvram.bindings.map(({ definitionDigest }) => definitionDigest))
        .size !== manifest.generatedRawNvram.bindings.length) ||
    manifest.buildMode !== (preview ? 'integration-preview' : 'production') ||
    manifest.toolchain.platform !== (preview ? 'linux-x64' : 'win32-x64')
  )
    return false;
  const profile = manifest.constructionProfile;
  return (
    profile.id === pin.profile.id &&
    profile.version === pin.profile.version &&
    profile.sha256 === pin.profile.sha256 &&
    abi3ProfileDigest(profile) === pin.profile.sha256
  );
}
