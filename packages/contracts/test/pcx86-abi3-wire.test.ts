import { describe, expect, it } from 'vitest';
import wire from '../../../deploy/test/fixtures/pcx86-abi3/fixtures.json' with { type: 'json' };
import effective from '../../../deploy/test/fixtures/pcx86-abi3/effective.example.json' with { type: 'json' };
import definition from '../fixtures/pcx86-construction/ibm-pc-5150.json' with { type: 'json' };
import protocol from '../src/pcx86-abi3-protocol.schema.json' with { type: 'json' };
import { generatedConstruction } from '../src/hardware-configuration.js';
import { PCX86_NVRAM_CODEC, PCX86_RAW_NVRAM_CODEC } from '../src/browser-nvram.js';
import {
  pcx86Abi3Connection,
  preparePcx86Abi3Request,
  validatePcx86Abi3Ready,
  validatePcx86Abi3Reply,
  type Pcx86Abi3Command,
} from '../src/pcx86-abi3-wire.js';

const { session, release, profileSha256 } = wire.pairing;
const identity = { session, release, profileSha256 };
const reply = (result: unknown) => ({ id: 1, session, ok: true, result });
const legacyRecord = {
  codec: PCX86_NVRAM_CODEC,
  biosSha256: 'a'.repeat(64),
  definitionDigest: definition.digest,
  value: 1,
  sha256: 'b'.repeat(64),
};
const rawRecord = {
  codec: PCX86_RAW_NVRAM_CODEC,
  definitionDigest: definition.digest,
  deviceModel: '5170',
  biosSha256: legacyRecord.biosSha256,
  definitionVersion: 2,
  byteLength: 47,
  payloadHex: '00'.repeat(47),
  sha256: 'c'.repeat(64),
};
type PostInitializeCommand = Exclude<Pcx86Abi3Command, 'initialize'>;
const postInitializePayloads: Record<PostInitializeCommand, unknown> = wire.postInitializePayloads;

function isPostInitializeCommand(command: string): command is PostInitializeCommand {
  return command !== 'initialize' && Object.hasOwn(protocol['x-pcjs-commands'], command);
}

describe('pinned ABI 3 wire validation', () => {
  it('accepts native v2 objects and rejects crossing the v1/v2 firmware boundary', () => {
    const raw = wire.initializeExample.firmware.map((old) => ({
      use: old.use,
      consumer: old.consumer,
      role: old.role,
      assetId: `fw-${old.decoded.sha256}`,
      encoding: 'raw',
      decoded: old.decoded,
      originalSha256: old.originalSha256,
      buffer: new ArrayBuffer(old.decoded.bytes),
    }));
    const generated = generatedConstruction.parse({
      schema: definition.schema,
      version: 2,
      engine: definition.engine,
      generation: { kind: 'board-recipe', recipe: { id: 'ibm-pc-cga', revision: 1 } },
      components: definition.components.map((source) => {
        const { sourcePath, ...part } = source;
        if (!sourcePath) throw new Error('Legacy test fixture lacks provenance');
        return part;
      }),
      firmware: raw.map(({ use, consumer, role, decoded }) => ({
        id: use,
        consumer,
        role,
        decoded,
        encoding: 'raw',
        required: true,
      })),
      capabilities: definition.capabilities,
      digest: definition.digest,
    });
    const media = wire.initializeExample.media;
    expect(
      preparePcx86Abi3Request('initialize', 1, session, {
        definition: generated,
        firmware: raw,
        media,
      }).transfers,
    ).toEqual(raw.map(({ buffer }) => buffer));
    expect(() =>
      preparePcx86Abi3Request('initialize', 1, session, { definition, firmware: raw, media }),
    ).toThrow(/initialize request/);
    const v1Uses = wire.initializeExample.firmware.map(({ bufferFixture, ...old }) => ({
      ...old,
      buffer: new ArrayBuffer(bufferFixture ? old.decoded.bytes : 1),
    }));
    for (const seed of [undefined, legacyRecord, rawRecord]) {
      const payload = {
        definition: generated,
        firmware: raw,
        media,
        nvramMode: PCX86_RAW_NVRAM_CODEC,
        ...(seed ? { nvram: seed } : {}),
      };
      expect(preparePcx86Abi3Request('initialize', 1, session, payload).data.payload).toEqual(
        payload,
      );
    }
    expect(() =>
      preparePcx86Abi3Request('initialize', 1, session, {
        definition: generated,
        firmware: raw,
        media,
        nvram: rawRecord,
      }),
    ).toThrow(/initialize request/);
    expect(() =>
      preparePcx86Abi3Request('initialize', 1, session, {
        definition,
        firmware: v1Uses,
        media,
        nvramMode: PCX86_RAW_NVRAM_CODEC,
      }),
    ).toThrow(/initialize request/);
    expect(() =>
      preparePcx86Abi3Request('initialize', 1, session, {
        definition: generated,
        firmware: v1Uses,
        media,
      }),
    ).toThrow(/initialize request/);
  });

  it('accepts raw capture and isolates an NVRAM refusal from verified terminal exports', () => {
    const exports = [
      {
        controller: 'hdc',
        id: 'disk',
        chs: [1, 1, 1, 512],
        slot: 0,
        bytes: new ArrayBuffer(512),
      },
    ];
    const media = { state: 'disposed', exports };
    for (const payload of [
      { ...media, nvram: null },
      { ...media, nvram: rawRecord },
      { ...media, nvramError: 'nvram-checksum' },
    ])
      expect(validatePcx86Abi3Reply('capture', 1, session, reply(payload))).toEqual({
        ok: true,
        result: payload,
      });
    const malformedResult = { ...media, nvram: { ...rawRecord, payloadHex: 'a5' } };
    const malformed = reply(malformedResult);
    expect(() => validatePcx86Abi3Reply('capture', 1, session, malformed)).toThrow(/capture reply/);
    expect(validatePcx86Abi3Reply('capture', 1, session, malformed, true)).toEqual({
      ok: true,
      result: { ...media, nvramError: 'nvram-invalid' },
    });
    expect(() =>
      validatePcx86Abi3Reply(
        'capture',
        1,
        session,
        reply({
          ...malformedResult,
          exports: [{ ...exports[0], bytes: [] }],
        }),
        true,
      ),
    ).toThrow(/capture reply/);
    expect(() => validatePcx86Abi3Reply('capture', 2, session, malformed, true)).toThrow(
      /Uncorrelated/,
    );
  });
  it('accepts the exact connection, published request fixtures, and matching replies', () => {
    expect(pcx86Abi3Connection(identity)).toEqual(wire.pairing);
    expect(() => validatePcx86Abi3Ready(wire.ready, identity)).not.toThrow();
    for (const [command, payload] of Object.entries(postInitializePayloads)) {
      if (!isPostInitializeCommand(command))
        throw new Error(`Unknown post-initialize fixture command: ${command}`);
      expect(preparePcx86Abi3Request(command, 1, session, payload).transfers).toEqual([]);
    }
    expect(validatePcx86Abi3Reply('status', 1, session, wire.transportStatusReply)).toEqual({
      ok: true,
      result: { state: 'transport-ready' },
    });
    expect(validatePcx86Abi3Reply('initialize', 1, session, reply(effective))).toEqual({
      ok: true,
      result: effective,
    });
    expect(
      validatePcx86Abi3Reply('capture', wire.busyCaptureReply.id, session, wire.busyCaptureReply),
    ).toEqual({ ok: false, error: wire.busyCaptureReply.error });
    expect(
      validatePcx86Abi3Reply('capture', wire.emptyCaptureReply.id, session, wire.emptyCaptureReply),
    ).toEqual({ ok: true, result: wire.emptyCaptureReply.result });
  });

  it('rejects a downgrade, uncorrelated or unexpected replies, and invalid refusal semantics', () => {
    expect(() => validatePcx86Abi3Ready({ ...wire.ready, adapter: 2 }, identity)).toThrow(
      /transport readiness/,
    );
    expect(() => validatePcx86Abi3Reply('status', 2, session, wire.transportStatusReply)).toThrow(
      /Uncorrelated/,
    );
    expect(() => validatePcx86Abi3Reply('start', 1, session, wire.transportStatusReply)).toThrow(
      /start reply/,
    );
    expect(() =>
      validatePcx86Abi3Reply('status', 1, session, { ...wire.transportStatusReply, error: {} }),
    ).toThrow(/status reply/);
    expect(() =>
      validatePcx86Abi3Reply('capture', 1, session, {
        id: 1,
        session,
        ok: false,
        error: {
          category: 'protocol',
          code: 'out-of-order',
          message: 'Out of order',
          terminal: false,
        },
      }),
    ).toThrow(/recoverable/);
    expect(() =>
      preparePcx86Abi3Request('mouse', 1, session, { dx: -0, dy: 0, buttons: 0 }),
    ).toThrow(/mouse request/);
    expect(() => preparePcx86Abi3Request('scan', 1, session, Array(2))).toThrow(/scan request/);
    expect(() =>
      preparePcx86Abi3Request('audio', 1, session, { muted: false, volume: 101 }),
    ).toThrow(/audio request/);
    expect(() =>
      preparePcx86Abi3Request('mountOptical', 1, session, { id: 'fixture-cd', size: 0 }),
    ).toThrow(/mountOptical request/);
  });

  it('accepts fixed buffers and PNG Blobs but refuses aliased, resizable, and impostor data', () => {
    const firmware = wire.initializeExample.firmware.map(({ bufferFixture, ...asset }) => {
      const bytes = new Uint8Array(asset.decoded.bytes);
      if (bufferFixture === 'reset-loop') bytes.set([0xeb, 0xfe], bytes.length - 16);
      return { ...asset, buffer: bytes.buffer };
    });
    const initialization = { definition, firmware, media: wire.initializeExample.media };
    expect(preparePcx86Abi3Request('initialize', 1, session, initialization).transfers).toEqual(
      firmware.map(({ buffer }) => buffer),
    );
    const first = firmware[0]!;
    const resizable: unknown = Reflect.construct(ArrayBuffer, [
      first.buffer.byteLength,
      { maxByteLength: first.buffer.byteLength * 2 },
    ]);
    expect(() =>
      preparePcx86Abi3Request('initialize', 1, session, {
        ...initialization,
        firmware: [{ ...first, buffer: resizable }, ...firmware.slice(1)],
      }),
    ).toThrow(/initialize request/);
    expect(() =>
      preparePcx86Abi3Request('initialize', 1, session, {
        ...initialization,
        firmware: [first, first],
      }),
    ).toThrow(/Duplicate ABI 3 buffer/);
    const screenshot = { display: 'videoCGA', png: new Blob(['test'], { type: 'image/png' }) };
    expect(validatePcx86Abi3Reply('screenshot', 1, session, reply(screenshot))).toEqual({
      ok: true,
      result: screenshot,
    });
    expect(() =>
      validatePcx86Abi3Reply(
        'screenshot',
        1,
        session,
        reply({
          ...screenshot,
          png: { type: 'image/png', size: 4 },
        }),
      ),
    ).toThrow(/screenshot reply/);
  });
});
