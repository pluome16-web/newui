import assert from 'node:assert/strict';
import { Prisma, type ProviderIntegration as IntegrationRow } from '@prisma/client';
import type { IntegrationDb } from '../src/lib/providerIntegration';

// `ProviderIntegration` 表的**内存假库**(task-02 写的,task-06 搬到这里两边共用 —— 只搬不抄)。
// 一张表、一把「锁」、一份操作日志;`$transaction` 里断言第一条是 `FOR UPDATE`。

// ── 内存假库:一张表、一把「锁」、一份操作日志 ────────────────────────────────
export class FakeDb implements IntegrationDb {
  rows = new Map<string, IntegrationRow>();
  log: string[] = [];
  unreachable = false;
  calls = { findUnique: 0, create: 0, update: 0 };
  lastTx: unknown = null;
  /** 模拟「另一个实例在我 findUnique 之后、create 之前抢先建了行」。 */
  raceOnCreate: IntegrationRow | null = null;

  private row(data: Prisma.ProviderIntegrationCreateInput): IntegrationRow {
    return {
      provider: data.provider,
      enabled: data.enabled ?? false,
      config: (data.config ?? {}) as Prisma.JsonValue,
      disabledReason: data.disabledReason ?? null,
      configSource: data.configSource ?? 'admin',
      lastCheckAt: null, lastCheckOk: null, lastCheckDetail: null,
      updatedAt: new Date('2026-09-04T00:00:00Z'),
      updatedBy: data.updatedBy ?? null,
    };
  }

  providerIntegration = {
    findUnique: async ({ where }: { where: { provider: string } }) => {
      this.calls.findUnique++;
      if (this.unreachable) throw new Error("Can't reach database server at `db:5432`");
      this.log.push('read');
      return this.rows.get(where.provider) ?? null;
    },
    create: async ({ data }: { data: Prisma.ProviderIntegrationCreateInput }) => {
      this.calls.create++;
      if (this.raceOnCreate) {
        this.rows.set(this.raceOnCreate.provider, this.raceOnCreate);
        this.raceOnCreate = null;
      }
      if (this.rows.has(data.provider)) {
        throw new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' });
      }
      const r = this.row(data);
      this.rows.set(r.provider, r);
      this.log.push('create');
      return r;
    },
  };

  async $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const tx = {
      $executeRaw: async (strings: TemplateStringsArray) => {
        assert.match(strings.join('?'), /FOR UPDATE/, '事务里第一条必须是 FOR UPDATE');
        this.log.push('lock');
        return 1;
      },
      providerIntegration: {
        findUnique: async ({ where }: { where: { provider: string } }) => {
          this.log.push('txread');
          return this.rows.get(where.provider) ?? null;
        },
        update: async ({ where, data }: { where: { provider: string }; data: Prisma.ProviderIntegrationUpdateInput }) => {
          this.calls.update++;
          this.log.push('update');
          const cur = this.rows.get(where.provider)!;
          const next: IntegrationRow = {
            ...cur,
            enabled: (data.enabled as boolean | undefined) ?? cur.enabled,
            disabledReason: data.disabledReason === undefined ? cur.disabledReason : (data.disabledReason as string | null),
            config: (data.config as Prisma.JsonValue | undefined) ?? cur.config,
            configSource: (data.configSource as string | undefined) ?? cur.configSource,
            lastCheckAt: data.lastCheckAt === undefined ? cur.lastCheckAt : (data.lastCheckAt as Date | null),
            lastCheckOk: data.lastCheckOk === undefined ? cur.lastCheckOk : (data.lastCheckOk as boolean | null),
            lastCheckDetail: data.lastCheckDetail === undefined ? cur.lastCheckDetail : (data.lastCheckDetail as string | null),
            updatedBy: data.updatedBy === undefined ? cur.updatedBy : (data.updatedBy as string | null),
            updatedAt: new Date('2026-09-04T01:00:00Z'),
          };
          this.rows.set(where.provider, next);
          return next;
        },
      },
    };
    this.lastTx = tx;
    return fn(tx as unknown as Prisma.TransactionClient);
  }
}

