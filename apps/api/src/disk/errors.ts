import { ARCHIVE_INSPECTION_ERROR_TEXT, DISK_EXPLORER_ERROR_TEXT } from '@emucat/contracts';
import { ApiError } from '../errors.js';

/**
 * Failures of Disk Image Explorer (decision 0062), each with a stable code of `DISK_EXPLORER_ERROR_TEXT`. They are
 * thrown by the decoders, which know nothing of HTTP, and turned into API errors at the edge.
 *
 * A message is for logs and tests only, and never holds guest data: no file names, no paths, no contents.
 */
export type DiskErrorCode = keyof typeof DISK_EXPLORER_ERROR_TEXT & string;

const STATUS: Record<string, number> = {
  disk_not_recognized: 422,
  disk_format_unsupported: 422,
  disk_feature_unsupported: 422,
  disk_malformed: 422,
  partition_table_malformed: 422,
  partition_not_found: 404,
  filesystem_unsupported: 422,
  filesystem_feature_unsupported: 422,
  filesystem_malformed: 422,
  disk_deflated_too_large: 422,
  disk_preparation_required: 409,
  disk_preparation_not_found: 404,
  disk_preparation_cancelled: 409,
  disk_preparation_timeout: 504,
  disk_preparation_busy: 503,
  disk_deflate_invalid: 422,
  disk_entry_integrity: 422,
  disk_index_too_large: 422,
  disk_index_gap_exceeded: 422,
  disk_resource_limit: 503,
  disk_read_budget_exceeded: 422,
  guest_directory_too_large: 422,
  guest_path_too_deep: 422,
  guest_entry_not_found: 404,
  guest_entry_ambiguous: 409,
  guest_entry_not_file: 409,
  guest_entry_not_directory: 409,
  guest_entry_unsupported: 422,
  disk_busy: 503,
  disk_session_expired: 409,
  disk_worker_failed: 502,
  disk_timeout: 504,
  disk_seek_index_rejected: 409,
};

export class DiskError extends Error {
  override readonly name = 'DiskError';

  constructor(
    readonly code: DiskErrorCode,
    message: string = code,
  ) {
    super(message);
  }
}

/** The malformed code of each layer, so that a bad pointer says which structure was bad. */
export type MalformedCode = 'disk_malformed' | 'partition_table_malformed' | 'filesystem_malformed';

export function diskApiError(code: string): ApiError {
  return new ApiError(
    STATUS[code] ?? 422,
    code,
    DISK_EXPLORER_ERROR_TEXT[code] ?? ARCHIVE_INSPECTION_ERROR_TEXT[code] ?? code,
  );
}

/** A decoder failure as the API reports it; anything else passes through unchanged. */
export function diskProblem(error: unknown): unknown {
  if (error instanceof DiskError) return diskApiError(error.code);
  return error;
}
