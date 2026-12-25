import { Prisma } from '@prisma/client';

/** Who did it. An admin and a student always with their id; Stripe: a change that came with a Stripe event. */
export type AuditActor = { type: 'admin' | 'student'; id: bigint } | { type: 'system' | 'stripe'; id?: undefined };

export interface AuditEntry {
  actor: AuditActor;
  /** What happened, e.g. `premium_grant.given`. */
  action: string;
  accountId?: bigint;
  target: { type: string; id: string | bigint };
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
}

/**
 * One row of billing_audit_log (db change 030), in the transaction of the change it records: both are saved or neither.
 * Never pass card data, keys, payment links or personal data: ids, amounts, states and dates only.
 */
export async function recordAudit(tx: Prisma.TransactionClient, e: AuditEntry): Promise<void> {
  const json = (v?: Record<string, unknown> | null) => (v ? JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? Number(x) : x)) : null);
  await tx.$executeRaw`
    INSERT INTO billing_audit_log (actor_type, actor_id, action, account_id, target_type, target_id, before, after, reason)
    VALUES (${e.actor.type}, ${e.actor.id ?? null}, ${e.action}, ${e.accountId ?? null}, ${e.target.type}, ${String(e.target.id)},
            ${json(e.before)}::jsonb, ${json(e.after)}::jsonb, ${e.reason ?? null})`;
}
