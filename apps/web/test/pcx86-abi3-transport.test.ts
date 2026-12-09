import { once } from 'node:events';
import type { MessagePort } from 'node:worker_threads';
import { afterEach, expect, it, vi } from 'vitest';
import type { Pcx86Abi3Pair } from '@emucat/contracts';
import { Abi3Transport, type Abi3RuntimeIdentity } from '../src/workbench/pcx86-abi3-transport';

const origin = 'https://runtime.example.test';
const runtime: Abi3RuntimeIdentity = {
  url: `${origin}/${'a'.repeat(64)}/runtime.html`,
  origin,
  protocol: 3,
  adapter: 3,
  release: 'pcx86-emucat-abi3-test',
  profileSha256: 'b'.repeat(64),
};

const transports: Abi3Transport[] = [];
const ports: MessagePort[] = [];
function latch() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}
afterEach(() => {
  for (const transport of transports.splice(0)) transport.cancel();
  for (const port of ports.splice(0)) port.close();
  document.body.replaceChildren();
});

function startFrame() {
  const container = document.body.appendChild(document.createElement('div'));
  const fault = vi.fn<(error: Error) => void>();
  const transport = new Abi3Transport(container, runtime, fault);
  transports.push(transport);
  const frame = container.querySelector('iframe')!;
  const post = vi.fn<(message: Pcx86Abi3Pair, target: string, ports: MessagePort[]) => void>();
  Object.defineProperty(frame.contentWindow!, 'postMessage', { value: post });
  frame.dispatchEvent(new Event('load'));
  const [message, target, [port]] = post.mock.calls[0]!;
  if (!port) throw new Error('Expected a transferred MessagePort');
  ports.push(port);
  return { transport, fault, frame, message, port, target };
}

it('connects to the exact origin and serializes through asynchronous reply validation', async () => {
  const { transport, fault, frame, message, port, target } = startFrame();
  expect(target).toBe(origin);
  expect(message).toEqual({
    type: 'pcjs-connect',
    protocol: 3,
    adapter: 3,
    release: runtime.release,
    profileSha256: runtime.profileSha256,
    session: expect.stringMatching(/^[0-9a-f]{32}$/),
  });
  expect([...new URLSearchParams(new URL(frame.src).hash.slice(1))]).toEqual([
    ['parentOrigin', location.origin],
    ['session', message.session],
  ]);
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
  expect(frame.referrerPolicy).toBe('origin');
  expect(frame.tabIndex).toBe(-1);

  const first = once(port, 'message');
  const validationStarted = latch();
  const permit = latch();
  const one = transport.request('status', null, async (result) => {
    validationStarted.open();
    await permit.wait;
    return result;
  });
  const two = transport.request('dispose', null, (result) => result);
  port.postMessage({ ...message, type: 'pcjs-ready' });
  expect(await first).toEqual([
    { command: 'status', id: 1, session: message.session, payload: null },
  ]);
  const second = vi.fn();
  port.on('message', second);
  port.postMessage({
    id: 1,
    session: message.session,
    ok: true,
    result: { state: 'transport-ready' },
  });
  await validationStarted.wait;
  expect(second).not.toHaveBeenCalled();
  const disposal = once(port, 'message');
  permit.open();
  expect(await one).toEqual({ state: 'transport-ready' });
  expect(await disposal).toEqual([
    { command: 'dispose', id: 2, session: message.session, payload: null },
  ]);
  port.postMessage({ id: 2, session: message.session, ok: true, result: { state: 'disposed' } });
  await expect(two).resolves.toEqual({ state: 'disposed' });
  expect(frame.isConnected).toBe(false);
  expect(fault).not.toHaveBeenCalled();
});

it('retires the frame and rejects in-flight work on navigation or an invalid reply', async () => {
  for (const navigate of [true, false]) {
    const { transport, fault, frame, message, port } = startFrame();
    const first = once(port, 'message');
    const validation = vi.fn();
    const pending = transport.request('status', null, validation);
    const rejected = expect(pending).rejects.toThrow(navigate ? /navigated away/ : /Uncorrelated/);
    port.postMessage({ ...message, type: 'pcjs-ready' });
    await first;
    if (navigate) frame.dispatchEvent(new Event('load'));
    else
      port.postMessage({
        id: 2,
        session: message.session,
        ok: true,
        result: { state: 'transport-ready' },
      });

    await rejected;
    expect(frame.isConnected).toBe(false);
    expect(fault).toHaveBeenCalledTimes(1);
    expect(validation).not.toHaveBeenCalled();
  }
});

it('keeps the frame after a nonterminal capture refusal and disposes an idle machine', async () => {
  const { transport, fault, frame, message, port } = startFrame();
  const first = once(port, 'message');
  const validate = vi.fn();
  const capture = transport.request('capture', null, validate);
  const refused = expect(capture).rejects.toMatchObject({
    refusal: { code: 'capture-unstable', terminal: false },
  });
  port.postMessage({ ...message, type: 'pcjs-ready' });
  expect(await first).toEqual([
    { id: 1, session: message.session, command: 'capture', payload: null },
  ]);
  port.postMessage({
    id: 1,
    session: message.session,
    ok: false,
    error: {
      category: 'media',
      code: 'capture-unstable',
      message: 'Disk capture is uncertain.',
      terminal: false,
    },
  });
  await refused;
  expect(frame.isConnected).toBe(true);
  expect(validate).not.toHaveBeenCalled();

  const next = once(port, 'message');
  const closing = transport.disposeIfIdle();
  expect(await next).toEqual([
    { id: 2, session: message.session, command: 'dispose', payload: null },
  ]);
  port.postMessage({ id: 2, session: message.session, ok: true, result: { state: 'disposed' } });
  await closing;
  expect(frame.isConnected).toBe(false);
  expect(fault).not.toHaveBeenCalled();
});
