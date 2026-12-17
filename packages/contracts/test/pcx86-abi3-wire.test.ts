import { describe, expect, it } from 'vitest';
import wire from '../../../deploy/test/fixtures/pcx86-abi3/fixtures.json' with { type: 'json' };
import effective from '../../../deploy/test/fixtures/pcx86-abi3/effective.example.json' with { type: 'json' };
import definition from '../fixtures/pcx86-construction/ibm-pc-5150.json' with { type: 'json' };
import protocol from '../src/pcx86-abi3-protocol.schema.json' with { type: 'json' };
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
type PostInitializeCommand = Exclude<Pcx86Abi3Command, 'initialize'>;
const postInitializePayloads: Record<PostInitializeCommand, unknown> = wire.postInitializePayloads;

function isPostInitializeCommand(command: string): command is PostInitializeCommand {
  return command !== 'initialize' && Object.hasOwn(protocol['x-pcjs-commands'], command);
}

describe('pinned ABI 3 wire validation', () => {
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
