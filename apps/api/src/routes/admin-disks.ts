import {
  diskQuerySchema,
  guestEntryQuerySchema,
  guestListingQuerySchema,
  guestPreviewQuerySchema,
  versionPathParamsSchema,
  type DiskQuery,
  type DiskSummary,
  type GuestEntryDetails,
  type GuestEntryQuery,
  type GuestListingQuery,
  type GuestListingResponse,
  type GuestPreviewQuery,
  type VmIdentity,
} from '@emucat/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  noStore,
  requireAdmin,
  requireSameOrigin,
  requireSession,
  sessionOf,
} from '../auth/guards.js';
import type { DiskExplorer } from '../disk/explorer.js';
import {
  contentDisposition,
  inertContent,
  requestSignal,
  requireSameSiteFetch,
} from './admin-archives.js';
import type { BrowserDependencies } from './browser.js';

/**
 * Disk Image Explorer (decision 0062), beside Archive Explorer under the same version: `.../archive/disk` names a disk
 * image file of the archive by the view and path a listing returned, and its partitions and guest files by the ids
 * and names the disk's own summary and listings returned. Administrators only; read-only; GET only. A request never
 * names an offset, a sector, a cluster, a record or a repository path.
 */
export function registerAdminDiskRoutes(
  parent: FastifyInstance,
  dependencies: BrowserDependencies,
  disks: DiskExplorer,
): void {
  const { pool, session, cookie, publicOrigin } = dependencies;
  const base = '/vms/:emulatorType/:vmName/versions/:versionId/archive/disk';
  const identity = (request: FastifyRequest) => {
    const { versionId, ...vm } = request.params as VmIdentity & { versionId: string };
    return { vm, versionId, userId: sessionOf(request).user.id };
  };

  void parent.register(
    async (api) => {
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSession({ pool, session, cookie }));
      api.addHook('onRequest', requireAdmin);

      api.get(
        base,
        { schema: { params: versionPathParamsSchema, querystring: diskQuerySchema } },
        async (request, reply): Promise<DiskSummary> => {
          const { vm, versionId, userId } = identity(request);
          return disks.summary(
            userId,
            vm,
            versionId,
            request.query as DiskQuery,
            requestSignal(reply),
          );
        },
      );

      api.get(
        `${base}/entries`,
        { schema: { params: versionPathParamsSchema, querystring: guestListingQuerySchema } },
        async (request, reply): Promise<GuestListingResponse> => {
          const { vm, versionId, userId } = identity(request);
          return disks.list(
            userId,
            vm,
            versionId,
            request.query as GuestListingQuery,
            requestSignal(reply),
          );
        },
      );

      api.get(
        `${base}/entry`,
        {
          schema: { params: versionPathParamsSchema, querystring: guestEntryQuerySchema },
          onRequest: requireSameSiteFetch,
        },
        async (request, reply): Promise<GuestEntryDetails> => {
          const { vm, versionId, userId } = identity(request);
          return disks.details(
            userId,
            vm,
            versionId,
            request.query as GuestEntryQuery,
            requestSignal(reply),
          );
        },
      );

      api.get(
        `${base}/entry/preview`,
        {
          schema: { params: versionPathParamsSchema, querystring: guestPreviewQuerySchema },
          onRequest: requireSameSiteFetch,
        },
        async (request, reply) => {
          const { vm, versionId, userId } = identity(request);
          const query = request.query as GuestPreviewQuery;
          const preview = await disks.preview(userId, vm, versionId, query, requestSignal(reply));
          inertContent(reply);
          reply.header('content-disposition', contentDisposition(`preview-${query.kind}`));
          for (const [name, value] of Object.entries(preview.headers)) reply.header(name, value);
          return reply.type(preview.contentType).send(preview.body);
        },
      );

      api.get(
        `${base}/entry/download`,
        {
          schema: { params: versionPathParamsSchema, querystring: guestEntryQuerySchema },
          onRequest: requireSameSiteFetch,
        },
        async (request, reply) => {
          const { vm, versionId, userId } = identity(request);
          const download = await disks.download(
            userId,
            vm,
            versionId,
            request.query as GuestEntryQuery,
            requestSignal(reply),
          );
          inertContent(reply);
          reply.header('content-disposition', contentDisposition(download.fileName));
          reply.header('content-length', String(download.sizeBytes));
          return reply.type('application/octet-stream').send(download.stream);
        },
      );
    },
    { prefix: '/admin' },
  );
}
