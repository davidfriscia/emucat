import {
  notesEtagSchema,
  saveVmNotesRequestSchema,
  vmPathParamsSchema,
  vmNotesVisibilityRequestSchema,
  type SaveVmNotesRequest,
  type VmIdentity,
  type VmNotes,
} from '@emucat/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { noStore, requireAdmin, requireSameOrigin, requireSession } from '../auth/guards.js';
import { ApiError } from '../errors.js';
import { NotesError } from '../notes/storage.js';
import { withTransaction } from '../db/pool.js';
import type { BrowserDependencies } from './browser.js';

const NOTES_MAX_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Per-VM Markdown notes. Editing is administrative; publication of a saved revision is explicit.
 * The file's path is derived from the VM's identity as the catalog stores it; a request can only name a VM.
 *
 * Saving is optimistic: `GET` returns an `ETag`, and `PUT` and `DELETE` must send it back as `If-Match`. Notes that
 * changed since are refused with `412 notes_conflict` rather than overwritten.
 */
export function registerAdminNotesRoutes(
  parent: FastifyInstance,
  dependencies: BrowserDependencies,
): void {
  const { pool, session, cookie, publicOrigin, notes } = dependencies;

  /** The VM as the catalog spells it. Lookup ignores case, as everywhere. */
  const canonical = async (db: PoolConnection, vm: VmIdentity): Promise<VmIdentity> => {
    const [rows] = await db.execute<RowDataPacket[]>(
      "SELECT emulator_type, vm_name FROM virtual_machines WHERE execution_model = 'native' AND emulator_type = ? AND vm_name = ? FOR UPDATE",
      [vm.emulatorType, vm.vmName],
    );
    const row = rows[0];
    if (!row) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
    return {
      emulatorType: row.emulator_type as VmIdentity['emulatorType'],
      vmName: row.vm_name as string,
    };
  };
  const visibility = async (
    db: PoolConnection,
    vm: VmIdentity,
    note: VmNotes,
  ): Promise<VmNotes> => {
    const [rows] = await db.execute<RowDataPacket[]>(
      'SELECT 1 FROM public_vm_notes WHERE emulator_type = ? AND vm_name = ? AND note_etag = ?',
      [vm.emulatorType, vm.vmName, note.etag],
    );
    return { ...note, visibility: note.exists && rows.length > 0 ? 'public' : 'private' };
  };
  const revoke = (db: PoolConnection, vm: VmIdentity) =>
    db.execute('DELETE FROM public_vm_notes WHERE emulator_type = ? AND vm_name = ?', [
      vm.emulatorType,
      vm.vmName,
    ]);
  const storage = () => {
    if (!notes) {
      throw new ApiError(503, 'notes_unavailable', 'Notes are not configured on this server.');
    }
    return notes;
  };

  const ifMatch = (request: FastifyRequest): string => {
    const header = request.headers['if-match'];
    const value = Array.isArray(header) ? header[0] : header;
    if (value === undefined) {
      throw new ApiError(428, 'precondition_required', 'Send the notes’ ETag as If-Match.');
    }
    const parsed = notesEtagSchema.safeParse(value.trim());
    if (!parsed.success)
      throw new ApiError(400, 'validation_failed', 'If-Match is not a notes ETag');
    return parsed.data;
  };

  const answer = (reply: FastifyReply, result: VmNotes): VmNotes => {
    reply.header('etag', result.etag);
    return result;
  };

  const failure = (error: unknown): never => {
    if (error instanceof NotesError) {
      switch (error.kind) {
        case 'conflict':
          throw new ApiError(
            412,
            'notes_conflict',
            'The notes were changed since they were loaded. Reload them, and apply your changes again.',
          );
        case 'too_large':
          throw new ApiError(413, 'notes_too_large', error.message);
        case 'unsafe':
          // Never says which path: only that the storage refused to follow it.
          throw new ApiError(
            500,
            'notes_storage_unsafe',
            'The notes storage refused an unsafe path.',
          );
        case 'unavailable':
          throw new ApiError(503, 'notes_unavailable', error.message);
      }
    }
    throw error;
  };

  void parent.register(
    async (api) => {
      api.addHook('onRequest', requireSameOrigin(publicOrigin));
      api.addHook('onRequest', noStore);
      api.addHook('onRequest', requireSession({ pool, session, cookie }));
      api.addHook('onRequest', requireAdmin);

      api.get(
        '/vms/:emulatorType/:vmName/notes',
        { schema: { params: vmPathParamsSchema } },
        async (request, reply): Promise<VmNotes> => {
          try {
            return answer(
              reply,
              await withTransaction(pool, async (db) => {
                const vm = await canonical(db, request.params as VmIdentity);
                return visibility(db, vm, await storage().read(vm));
              }),
            );
          } catch (error) {
            return failure(error);
          }
        },
      );

      api.put(
        '/vms/:emulatorType/:vmName/notes',
        {
          bodyLimit: NOTES_MAX_BODY_BYTES,
          schema: { params: vmPathParamsSchema, body: saveVmNotesRequestSchema },
        },
        async (request, reply): Promise<VmNotes> => {
          const expected = ifMatch(request);
          const { markdown } = request.body as SaveVmNotesRequest;
          try {
            const saved = await withTransaction(pool, async (db) => {
              const vm = await canonical(db, request.params as VmIdentity);
              const next = await storage().write(vm, markdown, expected);
              if (next.etag !== expected) await revoke(db, vm);
              return visibility(db, vm, next);
            });
            return answer(reply, saved);
          } catch (error) {
            return failure(error);
          }
        },
      );

      api.put(
        '/vms/:emulatorType/:vmName/notes/visibility',
        {
          schema: { params: vmPathParamsSchema, body: vmNotesVisibilityRequestSchema },
        },
        async (request, reply): Promise<VmNotes> => {
          const expected = ifMatch(request);
          const { visibility: selected } = vmNotesVisibilityRequestSchema.parse(request.body);
          try {
            const result = await withTransaction(pool, async (db) => {
              const vm = await canonical(db, request.params as VmIdentity);
              const note = await storage().read(vm);
              if (note.etag !== expected)
                throw new NotesError('conflict', 'The notes revision changed.');
              if (selected === 'private') await revoke(db, vm);
              else {
                if (!note.exists)
                  throw new ApiError(409, 'notes_empty', 'Save notes before making them public.');
                await db.execute(
                  `INSERT INTO public_vm_notes (emulator_type, vm_name, note_etag) VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE note_etag = VALUES(note_etag)`,
                  [vm.emulatorType, vm.vmName, note.etag],
                );
              }
              return { ...note, visibility: selected };
            });
            return answer(reply, result);
          } catch (error) {
            return failure(error);
          }
        },
      );

      api.delete(
        '/vms/:emulatorType/:vmName/notes',
        { schema: { params: vmPathParamsSchema } },
        async (request, reply): Promise<VmNotes> => {
          const expected = ifMatch(request);
          try {
            const cleared = await withTransaction(pool, async (db) => {
              const vm = await canonical(db, request.params as VmIdentity);
              const next = await storage().clear(vm, expected);
              await revoke(db, vm);
              return { ...next, visibility: 'private' as const };
            });
            return answer(reply, cleared);
          } catch (error) {
            return failure(error);
          }
        },
      );
    },
    { prefix: '/admin' },
  );
}
