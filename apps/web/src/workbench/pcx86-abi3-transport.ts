import {
  browserRuntimeUrlSchema,
  pcx86Abi3Connection,
  pcx86Abi3Deadlines,
  preparePcx86Abi3Request,
  validatePcx86Abi3Ready,
  validatePcx86Abi3Reply,
  type Pcx86Abi3Command,
  type Pcx86Abi3Refusal,
} from '@emucat/contracts';

export interface Abi3RuntimeIdentity {
  url: string;
  origin: string;
  protocol: 3;
  adapter: 3;
  release: string;
  profileSha256: string;
}

export class Abi3RuntimeRefusal extends Error {
  constructor(readonly refusal: Pcx86Abi3Refusal) {
    super(refusal.message);
  }
}

export class Abi3Transport {
  private readonly frame: HTMLIFrameElement;
  private readonly channel: MessageChannel;
  private readonly connected: Promise<void>;
  private readonly session = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  private nextId = 0;
  private serial: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private timer: number | undefined;
  private closed = false;
  private expectsRemoteClose = false;
  private receive?: (message: unknown) => void;
  private rejectPending?: (error: Error) => void;

  constructor(
    container: HTMLElement,
    runtime: Abi3RuntimeIdentity,
    private readonly onFault: (error: Error) => void,
    private readonly options: { audio?: boolean; onClose?: () => void; rawNvram?: boolean } = {},
  ) {
    const url = new URL(browserRuntimeUrlSchema.parse(runtime.url));
    if (
      runtime.protocol !== 3 ||
      runtime.adapter !== 3 ||
      runtime.origin !== url.origin ||
      runtime.url !== `${url.origin}${url.pathname}` ||
      url.origin === location.origin
    )
      throw new Error('The ABI 3 runtime requires its exact isolated origin');
    const identity = {
      session: this.session,
      release: runtime.release,
      profileSha256: runtime.profileSha256,
    };
    const connect = pcx86Abi3Connection(identity);
    this.frame = document.createElement('iframe');
    this.channel = new MessageChannel();
    url.hash = new URLSearchParams({
      parentOrigin: location.origin,
      session: this.session,
    }).toString();
    this.connected = new Promise<void>((resolve, reject) => {
      this.rejectPending = reject;
      this.receive = (message) => {
        validatePcx86Abi3Ready(message, identity);
        this.clearPending();
        resolve();
      };
      this.timer = window.setTimeout(
        () => this.fail(new Error('The isolated ABI 3 runtime did not connect')),
        pcx86Abi3Deadlines.connection,
      );
    });
    // The first operation observes connection failure even if no command was queued at the time.
    void this.connected.catch(() => undefined);
    this.channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      if (this.closed) return;
      try {
        if (event.ports.length || !this.receive) {
          for (const port of event.ports) port.close();
          throw new Error('Unexpected ABI 3 runtime message');
        }
        this.receive(event.data);
      } catch (error) {
        this.fail(this.transportError(error));
      }
    };
    this.channel.port1.onmessageerror = () =>
      this.fail(new Error('Unreadable ABI 3 runtime message'));
    this.channel.port1.addEventListener('close', () => {
      if (!this.expectsRemoteClose)
        this.fail(new Error('The ABI 3 runtime port closed unexpectedly'));
    });
    this.frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    if (options.audio) this.frame.allow = 'autoplay';
    this.frame.referrerPolicy = 'origin';
    this.frame.title = 'PCx86 guest display';
    this.frame.tabIndex = -1;
    let loaded = false;
    this.frame.addEventListener('load', () => {
      if (this.closed) return;
      try {
        if (loaded || !this.frame.contentWindow)
          throw new Error('The ABI 3 runtime navigated away');
        loaded = true;
        this.frame.contentWindow.postMessage(connect, runtime.origin, [this.channel.port2]);
      } catch (error) {
        this.fail(this.transportError(error));
      }
    });
    this.frame.src = url.href;
    window.addEventListener('pagehide', this.cancel);
    container.replaceChildren(this.frame);
  }

  private transportError(error: unknown): Error {
    return error instanceof Error ? error : new Error('The ABI 3 runtime operation failed');
  }

  private clearPending() {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.rejectPending = undefined;
    this.receive = undefined;
  }

  private close(error: Error) {
    if (this.closed) return false;
    this.closed = true;
    const reject = this.rejectPending;
    this.clearPending();
    this.channel.port1.close();
    this.channel.port2.close();
    this.frame.remove();
    this.options.onClose?.();
    window.removeEventListener('pagehide', this.cancel);
    reject?.(error);
    return true;
  }

  private fail(error: Error) {
    if (this.close(error)) this.onFault(error);
  }

  readonly cancel = () => {
    this.close(new Error('The ABI 3 runtime was closed'));
  };

  async disposeIfIdle() {
    if (this.closed || this.queued || this.receive) {
      this.cancel();
      return;
    }
    const timer = window.setTimeout(this.cancel, 500);
    try {
      await this.request('dispose', null, () => undefined);
    } catch (error) {
      if (!this.closed) this.fail(this.transportError(error));
    } finally {
      window.clearTimeout(timer);
      this.cancel();
    }
  }

  request<T>(
    command: Pcx86Abi3Command,
    payload: unknown,
    validate: (result: unknown) => T | Promise<T>,
    reader?: MessagePort,
  ): Promise<T> {
    if ((command === 'mountOptical' && payload !== null) !== Boolean(reader))
      return Promise.reject(new Error('Invalid ABI 3 optical reader transfer'));
    const input = command === 'scan' || command === 'mouse';
    if (this.queued >= (input ? 8 : 16))
      return Promise.reject(
        new Abi3RuntimeRefusal({
          category: 'device',
          code: 'input-backpressure',
          terminal: false,
          message: 'The ABI 3 runtime command queue is full',
        }),
      );
    this.queued++;
    const pending: Promise<T> = this.serial
      .then(async () => {
        await this.connected;
        if (this.closed || !this.frame.isConnected) throw new Error('The ABI 3 runtime is closed');
        const id = this.nextId + 1;
        const { data, transfers } = preparePcx86Abi3Request(command, id, this.session, payload);
        return new Promise<T>((resolve, reject) => {
          this.rejectPending = reject;
          this.timer = window.setTimeout(
            () => this.fail(new Error(`The ABI 3 ${command} command timed out`)),
            pcx86Abi3Deadlines[command === 'initialize' ? 'initialize' : 'command'],
          );
          this.receive = (message) => {
            const reply = validatePcx86Abi3Reply(
              command,
              id,
              this.session,
              message,
              this.options.rawNvram,
            );
            if (!reply.ok) {
              const error = new Abi3RuntimeRefusal(reply.error);
              if (reply.error.terminal) this.fail(error);
              else {
                this.clearPending();
                reject(error);
              }
              return;
            }
            this.receive = undefined;
            const terminal = command === 'capture' || command === 'dispose';
            this.expectsRemoteClose = terminal;
            void Promise.resolve(validate(reply.result)).then(
              (result) => {
                if (this.closed) return;
                this.clearPending();
                if (terminal) this.cancel();
                resolve(result);
              },
              (error: unknown) => this.fail(this.transportError(error)),
            );
          };
          try {
            this.channel.port1.postMessage(data, reader ? [...transfers, reader] : transfers);
            this.nextId = id;
          } catch (error) {
            this.fail(this.transportError(error));
          }
        });
      })
      .finally(() => {
        this.queued--;
      });
    this.serial = pending.catch(() => undefined);
    return pending;
  }
}
