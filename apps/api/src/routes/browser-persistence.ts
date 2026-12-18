import {
  BROWSER_PERSISTENT_IMAGE_BYTES,
  browserVmIdentitySchema,
  persistentSaveSchema,
  type BrowserVmIdentity,
  type PersistentMedia,
  type PersistentSave,
} from '@emucat/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { once } from 'node:events';
import { z } from 'zod';
import { requireSameOrigin, sessionOf } from '../auth/guards.js';
import { type MediaKey, PersistentMediaStore } from '../browser-workbench/persistent-media.js';
import { duringGeneratedDiskWrite } from '../browser-workbench/hardware-revisions.js';
import { ApiError } from '../errors.js';

const uuid = z.uuid();
const baseVm = browserVmIdentitySchema.extend({ id: uuid });
const floppy = z.object({ id: uuid });
const mutation = z.strictObject({ expected: uuid, label: z.string().trim().min(1).max(120) });
const ownerOf = (request: FastifyRequest) => sessionOf(request).user.id;

function transferSignal(reply: FastifyReply) {
  const lifetime = new AbortController();
  reply.raw.once('close', () => lifetime.abort());
  return AbortSignal.any([lifetime.signal, AbortSignal.timeout(60_000)]);
}

function parseSave(request: FastifyRequest) {
  const header = request.headers['x-emucat-media-save'];
  if (!header)
    throw new ApiError(428, 'persistent_precondition_required', 'An expected revision is required');
  if (typeof header !== 'string' || header.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(header))
    throw new ApiError(422, 'invalid_persistent_media', 'Invalid save metadata');
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new ApiError(422, 'invalid_persistent_media', 'Invalid save metadata');
  }
  if (typeof json === 'object' && json !== null && !('expected' in json))
    throw new ApiError(428, 'persistent_precondition_required', 'An expected revision is required');
  const result = persistentSaveSchema.safeParse(json);
  if (!result.success) throw new ApiError(422, 'invalid_persistent_media', 'Invalid save metadata');
  return result.data;
}

export function registerBrowserPersistenceRoutes(
  api: FastifyInstance,
  store: PersistentMediaStore,
  publicOrigin: string | undefined,
  resolveHardDisk: (
    request: FastifyRequest,
    target: BrowserVmIdentity & { id: string },
  ) => Promise<PersistentMedia>,
) {
  const privateRead = requireSameOrigin(publicOrigin, true);
  for (const kind of ['hard-disk', 'personal-floppy'] as const) {
    const hardDisk = kind === 'hard-disk';
    const base = hardDisk ? '/vms/:emulatorType/:vmName/server-media/:id' : '/personal-media/:id';
    const schema = hardDisk ? baseVm : floppy;
    type Params = z.infer<typeof baseVm> | z.infer<typeof floppy>;
    const authorize = async (request: FastifyRequest<{ Params: Params }>) => {
      const { id } = request.params;
      let media;
      if (hardDisk) {
        if (!('emulatorType' in request.params))
          throw new Error('Validated HDD target is missing its VM identity');
        media = await resolveHardDisk(request, request.params);
      }
      return { key: { id, kind } satisfies MediaKey, media };
    };
    function checkSave(save: PersistentSave, key: MediaKey, expected?: PersistentMedia) {
      if (
        save.media.kind !== key.kind ||
        (save.media.kind === 'hard-disk'
          ? save.media.vmId !== key.id ||
            expected?.kind !== 'hard-disk' ||
            expected.binding !== save.media.binding ||
            !expected.chs.every((value, index) => value === save.media.chs[index])
          : save.media.id !== key.id)
      )
        throw new ApiError(
          422,
          'invalid_persistent_geometry',
          'The media does not match its target',
        );
    }

    api.get<{ Params: Params }>(
      base,
      { onRequest: privateRead, schema: { params: schema } },
      async (request, reply) => {
        const owner = ownerOf(request);
        return store.bounded(owner, async () => {
          const { key, media } = await authorize(request);
          return store.discover(owner, key, media, transferSignal(reply));
        });
      },
    );
    api.get<{ Params: Params & { revision: string } }>(
      `${base}/revision/:revision`,
      { onRequest: privateRead, schema: { params: schema.extend({ revision: uuid }) } },
      async (request, reply) => {
        const owner = ownerOf(request);
        await store.bounded(owner, async () => {
          const { key, media } = await authorize(request);
          const signal = transferSignal(reply);
          const { file, info } = await store.download(
            owner,
            key,
            media,
            request.params.revision,
            signal,
          );
          const input = file.createReadStream({ signal });
          const completion = finished(input, { cleanup: true });
          const flushed = once(reply.raw, 'close').catch((err: unknown) => {
            request.log.warn({ err }, 'Persistent browser media response did not finish');
          });
          reply
            .type('application/octet-stream')
            .header('content-length', info.size)
            .header('etag', `"${info.revision}"`)
            .send(input);
          await completion.catch((err: unknown) => {
            request.log.warn({ err }, 'Persistent browser media download did not finish');
          });
          await flushed;
        });
        return reply;
      },
    );
    api.put<{ Params: Params }>(
      base,
      {
        bodyLimit: BROWSER_PERSISTENT_IMAGE_BYTES,
        onRequest: privateRead,
        schema: { params: schema },
      },
      async (request, reply) => {
        const owner = ownerOf(request);
        return store.bounded(owner, async () => {
          const { key, media } = await authorize(request);
          const save = parseSave(request);
          checkSave(save, key, media);
          const length = request.headers['content-length'];
          if (typeof length !== 'string' || !/^[1-9][0-9]{0,9}$/.test(length))
            throw new ApiError(
              411,
              'persistent_length_required',
              'An exact body length is required',
            );
          if (!(request.body instanceof Readable))
            throw new ApiError(415, 'persistent_raw_required', 'An unencoded RAW body is required');
          if (request.headers['content-encoding'] !== undefined)
            throw new ApiError(415, 'persistent_raw_required', 'An unencoded RAW body is required');
          const input = request.body;
          const signal = transferSignal(reply);
          const saveVerified = () => store.save(owner, key, save, input, Number(length), signal);
          if (hardDisk && 'emulatorType' in request.params)
            return duringGeneratedDiskWrite(
              store.pool,
              owner,
              request.params,
              request.log,
              async () => {
                const verified = await authorize(request);
                checkSave(save, verified.key, verified.media);
                return saveVerified();
              },
            );
          return saveVerified();
        });
      },
    );
    api.post<{ Params: Params; Body: PersistentSave }>(
      `${base}/receipt`,
      { onRequest: privateRead, schema: { params: schema, body: persistentSaveSchema } },
      async (request) => {
        const owner = ownerOf(request);
        return store.bounded(owner, async () => {
          const { key, media } = await authorize(request);
          checkSave(request.body, key, media);
          return store.receipt(owner, request.body);
        });
      },
    );
    api.get<{ Params: Params }>(
      `${base}/receipts`,
      { onRequest: privateRead, schema: { params: schema } },
      async (request) => {
        const owner = ownerOf(request);
        return store.bounded(owner, async () => {
          const { key } = await authorize(request);
          return store.recentReceipts(owner, key);
        });
      },
    );
  }

  api.get<{ Querystring: { after?: string } }>(
    '/personal-media',
    { onRequest: privateRead, schema: { querystring: z.strictObject({ after: uuid.optional() }) } },
    (request) =>
      store.bounded(ownerOf(request), () => store.list(ownerOf(request), request.query.after)),
  );
  api.patch<{ Params: { id: string }; Body: z.infer<typeof mutation> }>(
    '/personal-media/:id',
    { onRequest: privateRead, schema: { params: floppy, body: mutation } },
    async (request, reply) => {
      const owner = ownerOf(request);
      await store.bounded(owner, () =>
        store.changePersonal(owner, request.params.id, request.body.expected, request.body.label),
      );
      return reply.code(204).send();
    },
  );
  api.delete<{ Params: { id: string } }>(
    '/personal-media/:id',
    { onRequest: privateRead, schema: { params: floppy } },
    async (request, reply) => {
      const owner = ownerOf(request);
      const tag = request.headers['if-match'];
      if (typeof tag !== 'string')
        throw new ApiError(
          428,
          'persistent_precondition_required',
          'An expected revision is required',
        );
      const expected = uuid.safeParse(/^"([^"]+)"$/.exec(tag)?.[1]);
      if (!expected.success)
        throw new ApiError(422, 'invalid_persistent_media', 'Invalid expected revision');
      await store.bounded(owner, () =>
        store.changePersonal(owner, request.params.id, expected.data),
      );
      return reply.code(204).send();
    },
  );
}
