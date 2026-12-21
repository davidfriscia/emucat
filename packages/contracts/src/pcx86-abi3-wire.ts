import schema from './pcx86-abi3-protocol.schema.json' with { type: 'json' };
import { canonicalPcx86Json, pcx86ConstructionSchema } from './pcx86-construction.js';
import { generatedConstruction } from './hardware-configuration.js';

interface WireSchema {
  $ref?: string;
  anyOf?: WireSchema[];
  type?: string;
  enum?: readonly unknown[];
  required?: readonly string[];
  additionalProperties?: boolean;
  properties?: Record<string, WireSchema | undefined>;
  items?: WireSchema;
  prefixItems?: WireSchema[];
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  maxLength?: number;
  'x-pcjs-type'?: string;
  'x-pcjs-maxBytes'?: number;
  'x-pcjs-mime'?: string;
}

const definitions: Record<string, WireSchema> = schema.$defs;
const commands = schema['x-pcjs-commands'];
export const pcx86Abi3Deadlines = Object.freeze(schema['x-pcjs-deadlinesMs']);
export type Pcx86Abi3Command = keyof typeof commands;
export type Pcx86Abi3Pair = { session: string; release: string; profileSha256: string };

export interface Pcx86Abi3Refusal {
  code: string;
  category: string;
  message: string;
  terminal: boolean;
}

export const isPcx86Abi3Record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;

function matches(value: unknown, shape: WireSchema): boolean {
  if (
    shape.$ref === '../construction/fixtures/schema.json' ||
    shape.$ref === '../construction/fixtures/schema-v2.json'
  ) {
    const parsed = shape.$ref.endsWith('/schema-v2.json')
      ? generatedConstruction.safeParse(value)
      : pcx86ConstructionSchema.safeParse(value);
    return (
      parsed.success &&
      new TextEncoder().encode(canonicalPcx86Json(parsed.data)).byteLength <=
        (shape['x-pcjs-maxBytes'] ?? 0)
    );
  }
  if (shape.$ref) {
    const ref = definitions[shape.$ref.slice('#/$defs/'.length)];
    return shape.$ref.startsWith('#/$defs/') && ref !== undefined && matches(value, ref);
  }
  if (shape.anyOf && !shape.anyOf.some((candidate) => matches(value, candidate))) return false;
  if (shape.enum && !shape.enum.some((literal) => Object.is(value, literal))) return false;
  const maxBytes = shape['x-pcjs-maxBytes'] ?? 0;
  switch (shape['x-pcjs-type']) {
    case 'ArrayBuffer':
      return (
        value instanceof ArrayBuffer &&
        Reflect.get(value, 'resizable') !== true &&
        value.byteLength > 0 &&
        value.byteLength <= maxBytes
      );
    case 'Blob':
      return (
        value instanceof Blob &&
        value.type === shape['x-pcjs-mime'] &&
        value.size > 0 &&
        value.size <= maxBytes
      );
    case undefined:
      break;
    default:
      return false;
  }
  switch (
    shape.type ??
    (shape.minItems !== undefined || shape.maxItems !== undefined ? 'array' : undefined)
  ) {
    case 'object':
      return (
        isPcx86Abi3Record(value) &&
        (shape.required ?? []).every((key) => Object.hasOwn(value, key)) &&
        Object.keys(value).every((key) => {
          const property =
            shape.properties && Object.hasOwn(shape.properties, key)
              ? shape.properties[key]
              : undefined;
          return property ? matches(value[key], property) : shape.additionalProperties !== false;
        })
      );
    case 'array':
      return (
        Array.isArray(value) &&
        value.length >= (shape.minItems ?? 0) &&
        value.length <= (shape.maxItems ?? Number.MAX_SAFE_INTEGER) &&
        Object.keys(value).length === value.length &&
        Array.from(value).every((item: unknown, index) => {
          const itemShape = shape.prefixItems?.[index] ?? shape.items;
          return Object.hasOwn(value, index) && (!itemShape || matches(item, itemShape));
        })
      );
    case 'string':
      return (
        typeof value === 'string' &&
        value.length <= (shape.maxLength ?? Infinity) &&
        (!shape.pattern || new RegExp(shape.pattern).test(value))
      );
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        !Object.is(value, -0) &&
        value >= (shape.minimum ?? -Infinity) &&
        value <= (shape.maximum ?? Infinity)
      );
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case undefined:
      return shape.anyOf !== undefined || shape.enum !== undefined;
    default:
      return false;
  }
}

function binaries(value: unknown, seen: Set<ArrayBuffer>): void {
  if (value instanceof ArrayBuffer) {
    if (seen.has(value)) throw new Error('Duplicate ABI 3 buffer reference');
    seen.add(value);
  } else if (Array.isArray(value) || isPcx86Abi3Record(value)) {
    for (const child of Object.values(value)) binaries(child, seen);
  }
}

export function pcx86Abi3Connection(identity: Pcx86Abi3Pair) {
  const request = { type: 'pcjs-connect', protocol: 3, adapter: 3, ...identity };
  if (!definitions.connect || !matches(request, definitions.connect))
    throw new Error('Invalid ABI 3 connection identity');
  return request;
}

export function validatePcx86Abi3Ready(value: unknown, identity: Pcx86Abi3Pair): void {
  if (
    !definitions.ready ||
    !matches(value, definitions.ready) ||
    !isPcx86Abi3Record(value) ||
    value.session !== identity.session ||
    value.release !== identity.release ||
    value.profileSha256 !== identity.profileSha256
  )
    throw new Error('Unexpected ABI 3 transport readiness');
}

export function pcx86Abi3CommandStates(command: Pcx86Abi3Command) {
  return [...commands[command].states];
}

export function preparePcx86Abi3Request(
  command: Pcx86Abi3Command,
  id: number,
  session: string,
  payload: unknown,
) {
  const data = { command, id, session, payload };
  if (!matches(data, commands[command].request))
    throw new Error(`Invalid ABI 3 ${command} request`);
  const transfers = new Set<ArrayBuffer>();
  binaries(payload, transfers);
  return { data, transfers: [...transfers] };
}

export function validatePcx86Abi3Reply(
  command: Pcx86Abi3Command,
  id: number,
  session: string,
  value: unknown,
  acceptMediaOnRawNvramError = false,
): { ok: true; result: unknown } | { ok: false; error: Pcx86Abi3Refusal } {
  if (!isPcx86Abi3Record(value) || value.id !== id || value.session !== session)
    throw new Error('Uncorrelated ABI 3 reply');
  if (value.ok === true && matches(value, commands[command].response)) {
    binaries(value.result, new Set());
    return { ok: true, result: value.result };
  }
  if (
    command === 'capture' &&
    acceptMediaOnRawNvramError &&
    value.ok === true &&
    isPcx86Abi3Record(value.result)
  ) {
    // Validate the same envelope and media after removing only the failed NVRAM fields.
    const result = { ...value.result };
    delete result.nvram;
    delete result.nvramError;
    if (matches({ ...value, result }, commands.capture.response)) {
      binaries(result, new Set());
      return { ok: true, result: { ...result, nvramError: 'nvram-invalid' } };
    }
  }
  const error = value.error;
  if (
    value.ok === false &&
    definitions.error &&
    matches(value, definitions.error) &&
    isPcx86Abi3Record(error) &&
    typeof error.code === 'string' &&
    typeof error.category === 'string' &&
    typeof error.message === 'string' &&
    typeof error.terminal === 'boolean'
  ) {
    if (
      !error.terminal &&
      ((command === 'initialize' && error.code !== 'invalid-state') ||
        ['structure', 'semantics', 'integrity', 'asset'].includes(error.category) ||
        [
          'timeout',
          'cancelled',
          'native-failure',
          'bad-envelope',
          'wrong-session',
          'out-of-order',
          'operation-in-progress',
          'invalid-response',
        ].includes(error.code))
    )
      throw new Error('Unexpected recoverable ABI 3 reply');
    return {
      ok: false,
      error: {
        category: error.category,
        code: error.code,
        message: error.message,
        terminal: error.terminal,
      },
    };
  }
  throw new Error(`Invalid ABI 3 ${command} reply`);
}
