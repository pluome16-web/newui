import { tenantVisibleTokens } from '@/lib/custody';
import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { readSignerAuthFailure } from '@/lib/signerAuth';
import { signerAuthNotice } from '@/lib/signerAuthSpec';
import type { Tenant } from '@prisma/client';
import { tenantById, updateTenantConfig } from '@/lib/tenant';
import { withdrawalConfig } from '@/lib/withdrawals';
import { writeAudit, writePendingApprovalAudit, writeRejectionAudit } from '@/lib/audit';
import {
  custodyView, setFamilyXpub, verifyFamily, setDepositChains, setRpcUrl, setTronApiKey, setTronScanApiKey, setEtherscanApiKey, setSweepAlertUsd,
  applyCustodyMutation, treasuryMutation, payoutSecretMutation, minDepositMutation, payoutModeMutation,
} from '@/lib/custody';
import { saveTenantConfigWithRelaxGate } from '@/lib/relaxGate';
import { ControlRelaxError, relaxSummaryText } from '@/lib/controlRelaxSpec';
import { summarizeChanges } from '@/lib/configAudit';
import { ALL_NETWORKS, networkConfig, isNetworkAllowed } from '@/lib/networks';
import { XpubError } from '@/lib/hdWallet';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import type { DepositNetwork } from '@prisma/client';
import { thirdPartyReady } from '@/lib/reconChannelCapability';
import { thirdPartyLastRunLine } from '@/lib/reconSourceList';

// Per-tenant self-custody config (xpubs / handshake / enabled networks). All under
// settings.manage, strictly scoped to the operator's own tenant. Never returns xpubs.

// 「最近一轮实际数据源」(T7b,D-523 第 9 条)的取法在 `reconSourceList.thirdPartyLastRunLine`(T18 第②段从本文件原样抽出,
// 对账总览数据源块读同一份;本页行为不变,E2E `e2e-recon-overview` ⑫ 钉)。

async function networkCatalog(tenant: Tenant) {
  return Promise.all(ALL_NETWORKS.map(async (n) => {
    const c = networkConfig(n);
    return {
      // 托管页列的是「这条链收得了哪些币」——多代币之后不再是一个词(2026-09-01)
      network: n, label: c.label, family: c.family, token: c.tokens.map((t) => t.symbol).join(' / '),
      // 丙(2026-09-02):这条链平台目录里有哪些币、租户勾了哪几个展示给玩家。
      // 勾选**不影响扫链** —— 没勾的币转过来照样入账。
      //
      // `offTokens` = **平台已关闭充值**的那些。它们仍然列出来但不可勾选 ——
      // 静默去掉的话,租户会以为「这个币没了 / 功能坏了」,而事实是平台关的
      //(缺席与故障长得一模一样,这一轮已经栽过两次)。
      // 提现那一侧:这条链出款用哪个币(平台定,每链至多一个)。
      payoutToken: c.payoutToken?.symbol ?? null,
      tokens: c.tokens.map((t) => t.symbol),
      offTokens: c.tokens.filter((t) => !t.depositEnabled).map((t) => t.symbol),
      visibleTokens: tenantVisibleTokens(tenant, n),
      isTestnet: c.isTestnet, allowed: isNetworkAllowed(n), contractConfigured: c.tokens.length > 0,
      thirdPartyReady: thirdPartyReady(n),
      thirdPartyLastRun: await thirdPartyLastRunLine(tenant.id, n),
    };
  }));
}

async function viewFor(tenantId: string) {
  const tenant = await tenantById(tenantId);
  if (!tenant) throw new Error('租户不存在');
  // 「签名器在敲门但进不来」(2026-09-01):就绪条要分得出三态 ——
  // 没在跑 / 在敲门但没配密钥 / 在敲门但密钥不对。前者是租户的选择,后两者是配置错。
  const authFail = await readSignerAuthFailure(tenant.id);
  return {
    ...custodyView(tenant), catalog: await networkCatalog(tenant),
    // 开放提现的网络(2026-09-02 从「提现规则」页搬到这里)——
    // 它是**托管形状**的设置(在哪条链上出款),与限额/审批不是一回事。
    payoutNetworks: withdrawalConfig(tenant).payoutNetworks,
    payoutMode: withdrawalConfig(tenant).payoutMode,
    signerAuth: signerAuthNotice(authFail),
  };
}

export async function GET() {
  try {
    const { operator: admin } = await adminScope('settings.manage', { tenantOnly: true });
    return jsonOk(await viewFor(admin.tenantId ?? ''));
  } catch (e) {
    return handleError(e);
  }
}

const familyEnum = z.enum(['EVM', 'TRON']);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('setXpub'), family: familyEnum, xpub: z.string().min(1).max(256) }),
  z.object({ action: z.literal('verify'), family: familyEnum }),
  // 「开哪些链」与「每条链展示哪些币」在界面上是一块,写入也必须是一次 ——
  // 分两次会出现「链开了但币种没存上」的半成品状态(2026-09-02 合并)。
  z.object({
    action: z.literal('setDepositChains'),
    networks: z.array(z.string()).max(ALL_NETWORKS.length),
    tokens: z.record(z.array(z.string().max(10)).max(20)),
  }),
  z.object({ action: z.literal('setRpc'), network: z.string(), url: z.string().max(500) }),
  z.object({ action: z.literal('setPayoutNetworks'), networks: z.array(z.string()).max(ALL_NETWORKS.length) }),
  z.object({ action: z.literal('setPayoutMode'), mode: z.enum(['AUTO', 'MANUAL']) }),
  z.object({ action: z.literal('setTronApiKey'), key: z.string().max(200) }),
  // 第三方独立取数(战役「对账优化」T7b)——与上面 `setTronApiKey`(TronGrid 同源节点 key)
  // 是两个不同的动作,写到 custody 里两个不同的键。
  z.object({ action: z.literal('setTronScanApiKey'), key: z.string().max(200) }),
  // T7b 第②段:EVM 三条链共用的第三方(Etherscan V2 多链)key,写 custody.etherscanApiKey。
  z.object({ action: z.literal('setEtherscanApiKey'), key: z.string().max(200) }),
  // `usd: null` = 清除该键、回退平台默认(env DEPOSIT_MIN_USD)。三态口径与其余额度闸一致:
  // **留空 = 平台默认 · 0 = 不设下限 · 有值 = 显式下限**。`.nullable()` 不能省成 `.optional()` ——
  // optional 的语义是"没传这个键",而这里要表达的是"明确要清掉"。
  z.object({ action: z.literal('setMinDeposit'), usd: z.number().min(0).max(1_000_000).nullable() }),
  // 待归集提醒阈值(2026-09-02 归集盘点 #9)。三态同上:留空(null)= 平台默认 $1000 ·
  // 0 = 关闭提醒 · 有值 = 显式阈值。
  z.object({ action: z.literal('setSweepAlert'), usd: z.number().min(0).max(100_000_000).nullable() }),
  z.object({ action: z.literal('setPayoutSecret'), secret: z.string().max(200) }),
  // 国库地址登记(批五 · 偿付能力资产侧)。选填;地址是公开信息,整组替换语义。
  z.object({ action: z.literal('setTreasury'), family: familyEnum, addresses: z.array(z.string().max(64)).max(20) }),
]);

export async function PUT(req: Request) {
  try {
    const { operator: admin } = await adminScope('settings.manage', { tenantOnly: true });
    const tenantId = admin.tenantId ?? '';
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;

    /**
     * 托管页里**四个会动资金闸的动作**共用的保存壳(T13c):
     * 国库地址 / 出款密钥 / 最小充值 / 出款模式。
     *
     * 一次保存里放松的那几条路径转审批、其余立即生效;审计带改前改后与 `weakened` 一族;
     * 撞在途单时整次 409 且**一格不写**(抛在配置行锁内 = 事务回滚)。
     * 别的动作(xpub / 链 / RPC / TronGrid key / 归集阈值 / 提现网络)不在资金闸登记表里,照旧直写。
     */
    const gated = async (
      mutate: (cfg: Record<string, unknown>) => void,
      auditAction: string,
      extraMeta: Record<string, unknown>,
    ) => {
      const r = await saveTenantConfigWithRelaxGate({ tenantId, operator: admin, mutate })
        .catch(async (e: unknown) => {
          // 被拒也留痕(T17 的 `writeRejectionAudit`,尽力而为、不抛)。
          if (e instanceof ControlRelaxError) {
            await writeRejectionAudit({
              tenantId, actorLabel: admin.email, action: auditAction,
              targetType: 'tenant', targetId: tenantId, reason: e.message,
            });
          }
          throw e;
        });
      const weakened = r.weakenedApplied;
      await writeAudit({
        tenantId, actorLabel: admin.email, action: auditAction, targetType: 'tenant', targetId: tenantId,
        metadata: {
          ...extraMeta,
          summary: summarizeChanges(r.changes),
          // **改前改后进审计**(PRD §3.3):`setTreasury` 原来只记 `{ family, count }` ——
          // 「地址从哪一组换成了哪一组」查不到,而那正是「归集进别人口袋」要追的那一格。
          // 出款密钥那一条由 `fmtValue` 按词形脱敏成 `***`(值与密文都不落审计)。
          changes: r.changes,
          ...(weakened.length > 0
            ? { weakened: true, weakenedPaths: weakened.map((w) => w.path), weakenedLabels: weakened.map((w) => w.label) }
            : {}),
        },
      });
      if (r.submitted) {
        await writePendingApprovalAudit({
          tenantId, actorLabel: admin.email, action: auditAction, targetType: 'tenant', targetId: tenantId,
          approvalId: r.submitted.id, requiredCount: r.submitted.requiredCount,
          metadata: { weakened: true, weakenedPaths: r.pending.map((i) => i.path), summary: relaxSummaryText(r.pending) },
        });
      }
      // 形状与两个租户配置保存接口一致 —— 页面用的是同一个共用提示函数(`notifyTenantSave`)。
      return {
        applied: r.changes.map((c) => c.path),
        pendingApproval: r.submitted
          ? {
              id: r.submitted.id,
              requiredCount: r.submitted.requiredCount,
              approverHint: r.submitted.approverHint,
              items: r.pending.map((i) => ({ path: i.path, label: i.label, from: i.from, to: i.to })),
            }
          : null,
      };
    };

    if (d.action === 'setXpub') {
      const { address0 } = await setFamilyXpub(tenantId, d.family, d.xpub.trim());
      await writeAudit({ tenantId, actorLabel: admin.email, action: 'custody.setXpub', targetType: 'tenant', targetId: tenantId, metadata: { family: d.family } });
      return jsonOk({ address0, ...(await viewFor(tenantId)) });
    }
    if (d.action === 'verify') {
      await verifyFamily(tenantId, d.family);
      await writeAudit({ tenantId, actorLabel: admin.email, action: 'custody.verify', targetType: 'tenant', targetId: tenantId, metadata: { family: d.family } });
      return jsonOk(await viewFor(tenantId));
    }
    if (d.action === 'setDepositChains') {
      // 「开哪些链」+「每条链展示哪些币」一次写完。分两次写会出现只成功一半的状态,
      // 而且两次各抢一次行锁,后一次会覆盖前一次读到的快照(盘点 #2 那个形态)。
      //
      // ⚠️ 币种勾选**只影响充值页展示,不影响扫链** —— 玩家仍然可能转没勾选的币过来
      //(同一条链上所有币共用一个地址,链上没人拦得住),收到照样入账。
      // 取消勾选却不扫的话,钱到了我方地址而系统零记录(F1 那个形态)。
      const nets = d.networks.filter((n): n is DepositNetwork => ALL_NETWORKS.includes(n as DepositNetwork));
      const tokens: Partial<Record<DepositNetwork, string[]>> = {};
      for (const [k, v] of Object.entries(d.tokens)) {
        if (ALL_NETWORKS.includes(k as DepositNetwork)) tokens[k as DepositNetwork] = v;
      }
      await setDepositChains(tenantId, nets, tokens);
      await writeAudit({
        tenantId, actorLabel: admin.email, action: 'custody.setDepositChains',
        targetType: 'tenant', targetId: tenantId, metadata: { networks: nets, tokens },
      });
      // **必须回完整 view** —— 前端的 `put()` 是无条件 `setView(json.data)`,
      // 回别的会把整个 view 顶掉,页面当场渲染成空(2026-09-02 用户实拍)。
      return jsonOk(await viewFor(tenantId));
    }
    if (d.action === 'setPayoutNetworks') {
      // **提现币种不在这里选** —— 每条链的出款代币由平台定(平台后台 · 代币目录),
      // 租户只决定「在哪几条链上开放提现」。两件事混在一个页面里会让人以为币也能改。
      const nets = d.networks.filter((n) => ALL_NETWORKS.includes(n as DepositNetwork));
      await updateTenantConfig(tenantId, (cfg) => {
        const w = { ...((cfg.withdrawal as Record<string, unknown>) ?? {}) };
        w.payoutNetworks = nets;
        cfg.withdrawal = w;
      });
      await writeAudit({ tenantId, actorLabel: admin.email, action: 'custody.setPayoutNetworks',
        targetType: 'tenant', targetId: tenantId, metadata: { networks: nets } });
      return jsonOk(await viewFor(tenantId));
    }
    if (d.action === 'setPayoutMode') {
      // 2026-09-02 从「提现规则」页搬来。**这里是唯一的写入方** —— 提现规则页的
      // 整份提交已把这个键剔掉了(见 WithdrawalRulesForm.withoutCustodyKeys)。
      // `withdrawal.payoutMode` 在资金闸登记表里方向是 `any`(任何变化都算放松,T13a),
      // 而 T13b 只接了 `PUT /api/admin/tenant` —— 这条入口当时仍然绕过审批闸(T13c 接上)。
      const g = await gated((cfg) => payoutModeMutation(d.mode)(cfg), 'custody.setPayoutMode', { mode: d.mode });
      return jsonOk({ ...(await viewFor(tenantId)), ...g });
    }
    if (d.action === 'setRpc') {
      if (!ALL_NETWORKS.includes(d.network as DepositNetwork)) return jsonError('未知网络');
      // 地址合法性**只判一次**,在 `setRpcUrl` 里(出站地址闸)。这里原本还抄了一遍
      // 「以 http(s):// 开头」—— 两道判定并存时,读代码的人会把宽的那道当成全部口径,
      // 而真正生效的是严的那道。`handleError` 会把服务层的拒绝原因原样透给运营。
      await setRpcUrl(tenantId, d.network as DepositNetwork, d.url);
      await writeAudit({ tenantId, actorLabel: admin.email, action: 'custody.setRpc', targetType: 'tenant', targetId: tenantId, metadata: { network: d.network, set: d.url.trim().length > 0 } });
      return jsonOk(await viewFor(tenantId));
    }
    if (d.action === 'setTronApiKey') {
      await setTronApiKey(tenantId, d.key);
      await writeAudit({ tenantId, actorLabel: admin.email, action: 'custody.setTronApiKey', targetType: 'tenant', targetId: tenantId, metadata: { set: d.key.trim().length > 0 } });
      return jsonOk(await viewFor(tenantId));
    }
    if (d.action === 'setTronScanApiKey') {
      // **只写不读**:审计只记 set 布尔,不记值(任务卡 §1 第 7 条)——与上面 TronGrid key 同一先例。
      await setTronScanApiKey(tenantId, d.key);
      await writeAudit({ tenantId, actorLabel: admin.email, action: 'custody.setTronScanApiKey', targetType: 'tenant', targetId: tenantId, metadata: { set: d.key.trim().length > 0 } });
      return jsonOk(await viewFor(tenantId));
    }
    if (d.action === 'setEtherscanApiKey') {
      // 同上:只写不读,审计只记 set 布尔(T7b 第②段)。
      await setEtherscanApiKey(tenantId, d.key);
      await writeAudit({ tenantId, actorLabel: admin.email, action: 'custody.setEtherscanApiKey', targetType: 'tenant', targetId: tenantId, metadata: { set: d.key.trim().length > 0 } });
      return jsonOk(await viewFor(tenantId));
    }
    if (d.action === 'setTreasury') {
      // 格式 / 去重 / 上限 / 「不许登记成本站充值地址」四道校验仍在服务层,**留在锁外**(它们不依赖当前 config);
      // 写入改成在放松管控闸的那把租户配置行锁内做 —— 改国库地址 = 下一次归集进别人口袋,
      // 所以它的方向是「任何变化都算放松」(PRD §3.3 第 5 条)。
      const mut = await treasuryMutation(tenantId, d.family, d.addresses);
      const g = await gated((cfg) => applyCustodyMutation(cfg, mut), 'custody.setTreasury', {
        family: d.family, count: d.addresses.filter((a) => a.trim()).length,
      });
      return jsonOk({ ...(await viewFor(tenantId)), ...g });
    }
    if (d.action === 'setMinDeposit') {
      // `deposit.minUsd` 的方向是「调低算放松」(T13a 登记),而 T13b 没接这条入口(T13c 接上)。
      const g = await gated((cfg) => minDepositMutation(d.usd)(cfg), 'custody.setMinDeposit', { usd: d.usd });
      return jsonOk({ ...(await viewFor(tenantId)), ...g });
    }
    if (d.action === 'setSweepAlert') {
      await setSweepAlertUsd(tenantId, d.usd);
      await writeAudit({ tenantId, actorLabel: admin.email, action: 'custody.setSweepAlert', targetType: 'tenant', targetId: tenantId, metadata: { usd: d.usd } });
      return jsonOk(await viewFor(tenantId));
    }
    if (d.action === 'setPayoutSecret') {
      // 长度闸(≥24 位)与加密都在 `payoutSecretMutation` 里,**锁外做** —— 它不依赖当前 config。
      // 审批单里存的是**密文**;审计只记「变了」(`set`),不记值,也不记密文(PRD §3.3)。
      const mut = payoutSecretMutation(d.secret);
      const g = await gated((cfg) => applyCustodyMutation(cfg, mut), 'custody.setPayoutSecret', { set: d.secret.trim().length > 0 });
      return jsonOk({ ...(await viewFor(tenantId)), ...g });
    }
    // 到这里说明 discriminated union 漏了一个分支 —— 编译期就该拦住,
    // 真跑到这里只能是有人加了动作忘了写处理。**不静默吞掉**。
    return jsonError('未知操作');
  } catch (e) {
    if (e instanceof XpubError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
