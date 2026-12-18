import 'server-only';
import { PrismaClient } from '@prisma/client';
import { eventHash, CHAIN_GENESIS, type PendingEvent } from './reporting';

// Central-side ingestion (P1 minimal). Stores reported instance events into CentralEvent.
//  - Idempotent: (instanceId, seq) PK + ON CONFLICT DO NOTHING → re-delivery is a no-op,
//    so instance-side "at least once" + this = exactly-once effect.
//  - Precision-safe: payload arrives as raw jsonb TEXT and is cast ::jsonb in SQL — money
//    numerics never pass through a JS JSON.parse (2^53 corruption, see reporting.ts).
//  - Append-only: nothing here ever deletes; a business delete is just an op='delete' event
//    (tombstone), so central history ⊇ instance state.

const SEQ_RE = /^\d+$/;
const OP_RE = /^(create|update|delete|createMany|updateMany|deleteMany)$/;

export function validateEvent(e: PendingEvent): string | null {
  if (!SEQ_RE.test(e.seq)) return 'seq 非法';
  if (!e.table || e.table.length > 64) return 'table 非法';
  if (!OP_RE.test(e.op)) return 'op 非法';
  if (typeof e.payloadText !== 'string' || e.payloadText.length > 1_000_000) return 'payload 非法';
  try { JSON.parse(e.payloadText); } catch { return 'payload 不是合法 JSON'; } // validity only; original text is stored
  if (!Number.isInteger(e.schemaVersion) || e.schemaVersion < 1) return 'schemaVersion 非法';
  if (!/^[0-9a-f]{64}$/.test(e.hash)) return 'hash 非法';
  if (e.prevHash !== 'genesis' && !/^[0-9a-f]{64}$/.test(e.prevHash)) return 'prevHash 非法';
  return null;
}

// Ingest a reported batch with hash-chain verification (P2, tamper-evidence):
//  1. dedupe against already-stored (instanceId, seq) — re-delivery is a no-op
//  2. remaining NEW events must chain from the stored head: prevHash == last stored
//     hash (or genesis), and hash must recompute over the SHIPPED payload text.
//  3. any break → CentralAlert('chain_break') + reject the batch (instance won't
//     markSent → it retries → still fails → the anomaly stays visible to ops).
export async function ingestBatch(
  db: PrismaClient,
  instanceId: string,
  events: PendingEvent[],
): Promise<{ stored: number; duplicate: number; error?: string }> {
  const sorted = [...events].sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));

  const existing = new Set(
    (await db.centralEvent.findMany({
      where: { instanceId, seq: { in: sorted.map((e) => BigInt(e.seq)) } },
      select: { seq: true },
    })).map((r) => r.seq.toString()),
  );
  const fresh = sorted.filter((e) => !existing.has(e.seq));
  if (fresh.length === 0) return { stored: 0, duplicate: sorted.length };

  const headRow = await db.centralEvent.findFirst({
    where: { instanceId },
    orderBy: { seq: 'desc' },
    select: { hash: true },
  });
  let head = headRow?.hash ?? CHAIN_GENESIS;

  let stored = 0;
  for (const e of fresh) {
    const breakReason =
      e.prevHash !== head ? `prevHash 断链(expect ${head.slice(0, 12)}…, got ${e.prevHash.slice(0, 12)}…)`
      : eventHash(e) !== e.hash ? 'hash 重算不符(payload 被改)'
      : null;
    if (breakReason) {
      const detail = `seq=${e.seq} table=${e.table} pk=${e.pk}: ${breakReason}`;
      await db.centralAlert.create({ data: { instanceId, kind: 'chain_break', detail } });
      return { stored, duplicate: existing.size, error: detail };
    }
    stored += await db.$executeRaw`
      INSERT INTO "CentralEvent" ("instanceId", "seq", "table", "pk", "op", "payload", "schemaVersion", "prevHash", "hash")
      VALUES (${instanceId}, ${BigInt(e.seq)}, ${e.table}, ${e.pk}, ${e.op}, ${e.payloadText}::jsonb, ${e.schemaVersion}, ${e.prevHash}, ${e.hash})
      ON CONFLICT ("instanceId", "seq") DO NOTHING
    `;
    head = e.hash;
  }
  return { stored, duplicate: sorted.length - fresh.length };
}

// Snapshot ingestion (P1 补全): baseline rows for an instance that had data before
// connecting. Upsert by (instanceId, table, pk); payload via ::jsonb cast from the
// shipped text (precision rule). Re-snapshot simply overwrites.
export async function ingestSnapshot(
  db: PrismaClient,
  instanceId: string,
  table: string,
  rows: { pk: string; rowText: string }[],
): Promise<{ stored: number }> {
  let stored = 0;
  for (const r of rows) {
    try { JSON.parse(r.rowText); } catch { continue; } // validity only; original text stored
    stored += await db.$executeRaw`
      INSERT INTO "CentralSnapshotRow" ("instanceId", "table", "pk", "payload", "takenAt")
      VALUES (${instanceId}, ${table}, ${r.pk}, ${r.rowText}::jsonb, now())
      ON CONFLICT ("instanceId", "table", "pk")
      DO UPDATE SET "payload" = EXCLUDED."payload", "takenAt" = now()
    `;
  }
  return { stored };
}

// SQL-side replay: fold an instance's events for one table into its current state
// (last event per pk wins; delete drops the pk). Returned as jsonb text keyed by pk —
// comparison against the instance's live to_jsonb rows also happens SQL-side, so the
// whole reconciliation path is exact.
export async function reconstructCentralTable(
  db: PrismaClient,
  instanceId: string,
  table: string,
): Promise<string | null> {
  const rows = await db.$queryRaw<{ agg: string | null }[]>`
    WITH last AS (
      SELECT DISTINCT ON (pk) pk, op, payload
      FROM "CentralEvent"
      WHERE "instanceId" = ${instanceId} AND "table" = ${table} AND pk <> '*'
      ORDER BY pk, seq DESC
    )
    SELECT jsonb_object_agg(pk, payload)::text AS agg FROM last WHERE op <> 'delete'
  `;
  return rows[0]?.agg ?? null;
}
