import {
  archivedHardwareQuerySchema,
  versionPathParamsSchema,
  type ArchivedHardwareResponse,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { ArchivedHardware } from '../archived-hardware.js';
import { noStore, requireAdmin, requireSameOrigin, requireSession } from '../auth/guards.js';
import { ApiError } from '../errors.js';
import type { BrowserDependencies } from './browser.js';

export function registerAdminArchivedHardware(
  parent: FastifyInstance,
  dependencies: BrowserDependencies,
  hardware: ArchivedHardware,
): void {
  const { pool, session, cookie, publicOrigin } = dependencies;
  const path = '/vms/:emulatorType/:vmName/versions/:versionId/hardware';
  void parent.register(
    async (api) => {
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSession({ pool, session, cookie }));
      api.addHook('onRequest', requireAdmin);
      for (const refresh of [false, true]) {
        api.route<{
          Params: z.infer<typeof versionPathParamsSchema>;
          Querystring: z.infer<typeof archivedHardwareQuerySchema>;
        }>({
          method: refresh ? 'POST' : 'GET',
          url: refresh ? `${path}/refresh` : path,
          schema: { params: versionPathParamsSchema, querystring: archivedHardwareQuerySchema },
          async handler({ params, query }): Promise<ArchivedHardwareResponse> {
            if (params.emulatorType !== '86box') {
              throw new ApiError(404, 'version_not_found', 'Version not found');
            }
            return hardware.get(params.vmName, params.versionId, query.release, refresh);
          },
        });
      }
    },
    { prefix: '/admin' },
  );
}
