import { randomUUID } from 'node:crypto';
import type { MediaChallenge, MediaConfirmation } from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../errors.js';

const LIFETIME_MS = 110_000;
const MAX_PENDING = 100;

interface Source {
  vmName: string;
  userId: string;
  operation: MediaConfirmation['operation'];
  publication?: MediaConfirmation['publication'];
}

interface Pending {
  challenge: MediaChallenge;
  source: Source;
  agentId: string | null;
  connectionId: string | null;
  expires: number;
  timer: ReturnType<typeof setTimeout>;
  respond: (decision: boolean) => boolean;
  blocking?: true;
}

/**
 * One-shot decisions do not survive an API or Agent reconnect. Before accepting a challenge
 * or a decision, bind it to the currently active operation, assigned Agent and initiating user.
 * The worker independently checks the bytes it inspected after receiving the decision.
 */
export class MediaConfirmations {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly pool: Pool) {}

  private async source(
    challenge: MediaChallenge,
    agentId: string | null,
    blocked = false,
  ): Promise<Source | null> {
    if (challenge.kind === 'launch') {
      if (agentId === null) return null;
      const [rows] = await this.pool.execute<RowDataPacket[]>(
        `SELECT s.vm_name, COALESCE(s.user_id, w.requested_by_user_id) AS owner_id, s.mode, s.dry_run
         FROM vm_sessions s LEFT JOIN vm_workspaces w ON w.id = s.workspace_id
         WHERE s.id = ? AND s.agent_id = ? AND s.emulator_type = '86box'
           AND s.execution_state IN ('requested', 'starting')`,
        [challenge.operationId, agentId],
      );
      const row = rows[0];
      return row?.owner_id
        ? {
            vmName: row.vm_name as string,
            userId: row.owner_id as string,
            operation: row.dry_run
              ? 'dry_run'
              : row.mode === 'remote_volatile'
                ? 'volatile'
                : 'start',
          }
        : null;
    }

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT op.vm_name, COALESCE(op.requested_by_user_id, w.requested_by_user_id) AS owner_id,
              op.mode, op.dry_run_migration_workspace_id
       FROM registration_operations op LEFT JOIN vm_workspaces w ON w.id = op.workspace_id
       WHERE op.id = ? AND op.agent_id <=> ? AND op.emulator_type = '86box'
         AND ${blocked ? "op.state = 'failed' AND op.error_code = 'source_media_invalid'" : "op.state IN ('queued', 'validating', 'archiving') AND op.cancel_requested_at IS NULL"}`,
      [challenge.operationId, agentId],
    );
    const row = rows[0];
    if (!row?.owner_id) return null;
    const identity = { vmName: row.vm_name as string, userId: row.owner_id as string };
    if (row.mode === 'clone') return { ...identity, operation: 'clone' };
    if (row.mode === 'copy' || row.mode === 'transfer')
      return { ...identity, operation: 'register' };
    return {
      ...identity,
      operation: 'publish',
      ...(row.dry_run_migration_workspace_id
        ? { publication: 'apply' }
        : row.mode === 'snapshot' || row.mode === 'remaster'
          ? { publication: row.mode }
          : {}),
    };
  }

  async offer(
    challenge: MediaChallenge,
    agentId: string | null,
    connectionId: string | null,
    connected: () => boolean,
    respond: (decision: boolean) => boolean,
  ): Promise<boolean> {
    const source = await this.source(challenge, agentId);
    if (
      !source ||
      !connected() ||
      this.pending.size >= MAX_PENDING ||
      this.pending.has(challenge.challengeId) ||
      [...this.pending.values()].some(
        (item) => item.challenge.operationId === challenge.operationId,
      )
    )
      return false;
    const expires = Date.now() + LIFETIME_MS;
    const timer = setTimeout(() => {
      if (connectionId === null) this.finish(challenge.challengeId, false);
      else this.take(challenge.challengeId);
    }, LIFETIME_MS);
    timer.unref();
    this.pending.set(challenge.challengeId, {
      challenge,
      source,
      agentId,
      connectionId,
      expires,
      timer,
      respond,
    });
    return true;
  }

  list(userId: string): MediaConfirmation[] {
    return [...this.pending.values()]
      .filter((row) => row.source.userId === userId && row.expires > Date.now())
      .map(({ challenge, source, expires, blocking }) => ({
        challengeId: challenge.challengeId,
        operationId: challenge.operationId,
        warnings: challenge.warnings,
        vmName: source.vmName,
        operation: source.operation,
        ...(source.publication ? { publication: source.publication } : {}),
        expiresAt: new Date(expires).toISOString(),
        ...(blocking ? { blocking } : {}),
      }));
  }

  async decide(challengeId: string, userId: string, proceed: boolean): Promise<void> {
    const row = this.pending.get(challengeId);
    if (!row || row.source.userId !== userId) throw this.expired();
    if (row.blocking) {
      if (proceed)
        throw new ApiError(409, 'source_media_invalid', 'This operation cannot continue.');
      this.take(challengeId);
      return;
    }
    const live = await this.source(row.challenge, row.agentId);
    if (this.pending.get(challengeId) !== row) throw this.expired();
    if (
      !live ||
      live.userId !== userId ||
      live.vmName !== row.source.vmName ||
      live.operation !== row.source.operation ||
      Date.now() >= row.expires
    ) {
      this.finish(challengeId, false);
      throw this.expired();
    }
    if (!this.finish(challengeId, proceed)) throw this.expired();
  }

  private expired(): ApiError {
    return new ApiError(
      409,
      'media_confirmation_expired',
      'This media confirmation is no longer active. Review the current operation before continuing.',
    );
  }

  private take(id: string): Pending | undefined {
    const row = this.pending.get(id);
    if (row) {
      clearTimeout(row.timer);
      this.pending.delete(id);
    }
    return row;
  }

  private finish(id: string, proceed: boolean): boolean {
    return this.take(id)?.respond(proceed) ?? false;
  }

  closed(challengeId: string, connectionId: string): void {
    if (this.pending.get(challengeId)?.connectionId === connectionId) this.take(challengeId);
  }

  disconnected(connectionId: string): void {
    for (const [id, row] of this.pending) {
      if (row.connectionId === connectionId) this.take(id);
    }
  }

  async showBlock(operationId: string, agentId: string | null, message: string): Promise<void> {
    const challenge = {
      challengeId: randomUUID(),
      operationId,
      kind: 'archive' as const,
      warnings: message
        .split('\n')
        .filter(Boolean)
        .map((line) => line.slice(0, 800)),
    };
    const source = await this.source(challenge, agentId, true);
    if (!source || challenge.warnings.length === 0 || this.pending.size >= MAX_PENDING) return;
    const expires = Date.now() + LIFETIME_MS;
    const timer = setTimeout(() => this.take(challenge.challengeId), LIFETIME_MS);
    timer.unref();
    this.pending.set(challenge.challengeId, {
      challenge,
      source,
      agentId,
      connectionId: null,
      expires,
      timer,
      respond: () => false,
      blocking: true,
    });
  }

  async confirmClone(
    operationId: string,
    warnings: string[],
    signal: AbortSignal,
  ): Promise<boolean> {
    if (warnings.length === 0) return true;
    const display = warnings.slice(0, 96).map((text) => Array.from(text).slice(0, 400).join(''));
    if (warnings.length > display.length)
      display.push(`Additional references: ${warnings.length - display.length}.`);
    const challenge = {
      challengeId: randomUUID(),
      operationId,
      warnings: display,
      kind: 'archive' as const,
    };
    let reply: (proceed: boolean) => void = () => undefined;
    const decision = new Promise<boolean>((resolve) => {
      reply = resolve;
    });
    const cancel = () => {
      this.finish(challenge.challengeId, false);
    };
    if (
      !(await this.offer(
        challenge,
        null,
        null,
        () => !signal.aborted,
        (proceed) => {
          reply(proceed);
          return true;
        },
      ))
    )
      return false;
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) cancel();
      return await decision;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  close(): void {
    for (const id of this.pending.keys()) this.finish(id, false);
  }
}
