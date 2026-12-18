import 'server-only';
// SGPay 订单兜底轮询(PRD §3.5)。SGPay 只重发有限几次回调(README §0:共 5 次、
// 每 5 秒)—— 我方那 ~25 秒不可用就永久漏单,兜底只能靠查询接口。
//
// 容量护栏(v3 审查 F#1:串行 × 对方 ≥2s 限频 × 千级在途单 = 单轮几十分钟,
// 还会在 60 分钟调度租约过期后叠出并发轮):每轮上限 + 逐单退避 + 积压黄灯。
// 反查按 **order_no(=DepositOrder.id)**,不依赖 externalId —— externalId 为空的单
// (下单响应丢失)正是要收敛的对象。

import { prisma } from './prisma';
import { tenantById } from './tenant';
import { withTxRetry } from './txRetry';
import { sendToTenantOperators } from './notifications';
import {
  SGPAY_CHANNEL, SGPAY_POLL_MIN_AGE_MS, SGPAY_POLL_BATCH, nextPollDelayMs, sgpayStatusOf,
} from './sgpaySpec';
import { sgpayRuntime, type SgpayRuntime } from './fiatPay';
import { sgpayQueryDeposit } from './sgpay';
import { creditFiatDeposit, DepositError } from './deposits';
import { markFiatCreditRejected } from './fiatAlerts';
import { patchDepositMetadata } from './depositMetadata';

function s(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  const t = String(v).trim();
  return t ? t : undefined;
}

// 10118/10119(反查配置问题)是商户侧配置病,不会自愈 —— 透给运营,10 分钟去重。
const reverifyAlertAt = new Map<string, number>();
async function alertReverifyIssue(tenantId: string, code: number): Promise<void> {
  const now = Date.now();
  if (now - (reverifyAlertAt.get(tenantId) ?? 0) < 10 * 60 * 1000) return;
  reverifyAlertAt.set(tenantId, now);
  await sendToTenantOperators({
    tenantId, senderLabel: '法币支付',
    title: 'SGPay 反查配置异常',
    body: `订单查询返回错误码 ${code}(反查未通过/异常)。这是 SGPay 商户侧配置问题,不会自愈 —— 请联系 SGPay 客服或在其后台关闭反查功能。`,
  }).catch(() => {});
}

export interface SgpayPollSummary {
  scanned: number; credited: number; failed: number; notFound: number;
  inprogress: number; errors: number; skippedNoCfg: number; backlog: number;
  [k: string]: number;
}

export async function pollSgpayOrders(now: Date): Promise<SgpayPollSummary> {
  const ageCutoff = new Date(now.getTime() - SGPAY_POLL_MIN_AGE_MS);
  // 跨租户全局扫描(已登记 crossTenantSweeps):EXPIRED 由 deposit-expire 统一标,
  // 这里只看 CREATED —— 过期后退出扫描面即放弃线(Q5),其后迟到回调仍能入账。
  const where = { channel: SGPAY_CHANNEL, status: 'CREATED' as const, createdAt: { lt: ageCutoff } };
  const eligibleTotal = await prisma.depositOrder.count({ where });
  const candidates = await prisma.depositOrder.findMany({
    where,
    orderBy: { createdAt: 'asc' },
    take: SGPAY_POLL_BATCH * 2, // 留一倍余量给退避过滤;真正处理量以 BATCH 封顶
  });
  const nowMs = now.getTime();
  const due = candidates
    .filter((o) => {
      const next = Date.parse(String((o.metadata as Record<string, unknown> | null)?.nextPollAt ?? '')) || 0;
      return next <= nowMs;
    })
    .slice(0, SGPAY_POLL_BATCH);

  const rtCache = new Map<string, SgpayRuntime | null>();
  async function rtOf(tenantId: string): Promise<SgpayRuntime | null> {
    if (rtCache.has(tenantId)) return rtCache.get(tenantId)!;
    let rt: SgpayRuntime | null = null;
    try {
      const tenant = await tenantById(tenantId);
      rt = tenant ? sgpayRuntime(tenant) : null;
    } catch {
      rt = null; // 密文解不开:密文可读性自检 cron 负责报,这里按未配处理
    }
    rtCache.set(tenantId, rt);
    return rt;
  }

  const sum: SgpayPollSummary = { scanned: due.length, credited: 0, failed: 0, notFound: 0, inprogress: 0, errors: 0, skippedNoCfg: 0, backlog: 0 };

  for (const order of due) {
    // 逐单退避:无论本单结果如何都先记下一次时间 —— 单笔异常不许中止整轮
    // (cron 纪律:catch 局部失败,但整轮要回答「干成了没有」)。
    // 退避回写走**锁内读改写**(FP-06):原来是「循环开头读一份 meta → 查询往返 →
    // 整包盖回去」,查询期间(5s 超时)回调若先到账,它写进去的 `sgpayCredit`
    // 会被这次退避回写抹掉 —— 对账证据没了,而状态/余额/账本全对、零报错。
    const bump = (extra?: (m: Record<string, unknown>) => void) => patchDepositMetadata(order.id, (m) => {
      const delay = nextPollDelayMs(Number(m.pollDelayMs) || null);
      m.pollDelayMs = delay;
      m.nextPollAt = new Date(nowMs + delay).toISOString();
      extra?.(m);
    }).catch(() => {});

    try {
      const rt = await rtOf(order.tenantId);
      if (!rt) { sum.skippedNoCfg += 1; await bump(); continue; } // 租户已关启用:在途单靠回调/过期收敛

      const res = await sgpayQueryDeposit(rt, order.id);
      if (res.code === 200 && res.data) {
        const st = sgpayStatusOf(res.data.status);
        if (st === 'succeeded') {
          const snapshot: Record<string, unknown> = { ...res.data };
          delete snapshot.sign;
          // 与回调走**同一个**入账函数:幂等锚 + FOR UPDATE 锁行保证与并发回调只入一次。
          // via='poll':与回调入的账分得开(联调 P2:两条路同标 webhook 时只能反证定位)。
          // queryHasSign:#20 取证 —— 只记「查询响应有无 sign」,不记值(快照删 sign 后不可分辨)。
          // payerName(联调 P8):查询接口实测返回文档未列的 `pay_name`,与回调的 `payer_name`
          // 键名不同 —— 两个都认。此前这里没传,轮询补进来的单后台「付款人」恒为「—」。
          await withTxRetry(() => creditFiatDeposit({
            orderId: order.id, tenantId: order.tenantId, via: 'poll',
            payerRef: s(res.data!.no),
            receivedAmount: s(res.data!.actual_amount), // 缺失 → sgpay 分支拒入账(fail-closed)
            receivedCurrency: 'CNY',
            gatewayMeta: {
              fee: s(res.data!.fee), payerName: s(res.data!.pay_name) ?? s(res.data!.payer_name),
              providerNo: s(res.data!.no), queryHasSign: 'sign' in res.data!, snapshot,
            },
          }));
          sum.credited += 1;
        } else if (st === 'failed') {
          await prisma.depositOrder.updateMany({ where: { id: order.id, status: 'CREATED' }, data: { status: 'FAILED' } });
          sum.failed += 1;
        } else {
          sum.inprogress += 1;
          // #20 取证(挂单是主场景):搭 bump 的同一次锁内回写捎带,不加额外写。
          const hasSign = 'sign' in res.data;
          await bump((m) => { m.queryHasSign = hasSign; });
        }
      } else if (res.code === 10117) {
        // 订单不存在 = **正常态**(下单从未到达 SGPay 的僵尸单):不计失败、不标 FAILED、
        // 不触发降级 —— 计进失败会让黄灯常亮,把真信号埋掉(「正常的不许黄」)。
        sum.notFound += 1;
        await bump();
      } else if (res.code === 10118 || res.code === 10119) {
        await alertReverifyIssue(order.tenantId, res.code);
        sum.errors += 1;
        await bump();
      } else {
        sum.errors += 1;
        await bump();
      }
    } catch (e) {
      // 网络/凭据/入账拒绝:单笔计数,不中止整轮。
      sum.errors += 1;
      if (e instanceof DepositError) {
        // 入账被 fail-closed 拒掉:与回调那条同一处理(FP-02 数同类)—— 只计数的话,
        // 一张卡单在有正常流量的轮次里会被稀释掉(降级判据是 errors === scanned),
        // 于是这条路径同样零信号。审计 + 告警 + 订单上留痕,三件一起。
        await markFiatCreditRejected({ tenantId: order.tenantId, orderId: order.id, reason: e.message, via: 'poll' });
      } else {
        console.error(`[sgpay-poll] order query failed`); // 不带订单内容,只留类别
      }
      await bump();
    }
  }

  sum.backlog = Math.max(0, eligibleTotal - sum.scanned);
  return sum;
}
