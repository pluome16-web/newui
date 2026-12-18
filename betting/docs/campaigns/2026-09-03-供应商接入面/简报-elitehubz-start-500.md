# 排查简报 · EliteHubz `/start` 恒 500(2026-09-05)

> **给新开的排查会话用,零上下文可读。** 由「游戏供应商接入面」战役的指挥官会话整理。
> 这件事已超出该战役范围(是对方接口的问题),所以单独开会话讨论。
> **配套材料**:`docs/prd/notes/2026-09-05-elitehubz-start-500-repro.md`(可直接发对方的复现报文)。

## 1. 现象

本地玩家端打任何一款 EliteHubz 游戏,报「游戏启动失败:elitehubz 非 JSON 响应 (HTTP 500): <空>」。
**而同一款游戏在演示环境(`http://137.66.5.186`)能正常打开** —— 两边**同一个接口地址、同一个站点码 `EH479`、同一把签名密钥**(PO 确认)。

同一时刻对照(2026-09-05 17:00–17:01 GMT+8):演示环境成功 · 本地 500。

## 2. 最关键的一组证据

同一次会话、同一套凭据,只改一个变量打 `POST /api/sm/services/start`:

| 变量 | HTTP | 响应体 |
|---|---|---|
| 错误的 SiteCode | 400 | `{"Code":907}` |
| **错误的 GameCode** | 400 | **`{"Code":905,"Message":"Invalid GameCode."}`** |
| 错误的签名密钥 | 400 | `{"Code":907}` |
| **全部正确** | **500** | **`<空>`**(`content-length: 0`) |

响应头:`cf-ray: a36411b07930fde2-SIN` · `cf-cache-status: DYNAMIC` · `server: cloudflare`
→ **500 来自对方源站,不是 Cloudflare 拦截**(CF 拦会是 403 + 错误页)。

**读接口全通**:`GET /providers` 回 `Code=0`(237ms 后的同一次会话)· `POST /games` 今日拉到 3366 条。

## 3. 已排除的(每条都真调了对方接口)

| 排除项 | 做法 | 结果 |
|---|---|---|
| 个别游戏/厂商 | HSW · JDB · JILI · PRGM 各取一款 | 八次全 500 |
| `Demo` 通道 | true / false | 都 500 |
| `BackUrl` | `http://137.66.5.186/games` · `http://localhost:3000/games` · `https://example.com/back` · 空串 | 都 500 |
| 我方客户端版本 | `git show ba1f751:src/integrations/elitehubz/client.ts` 与现版 diff `/start` 载荷 | **形状逐字相同** |
| 签名 / 密钥 / 站点码 | 读接口同凭据全通 | 非此原因 |

## 4. ⚠️ 没验死的两点(新会话的起点)

1. **演示环境实际发的 `BackUrl` 字符串是什么。** 它由该环境的 `APP_URL` 拼成
   (`${APP_URL}/games`)。上表里那个 `http://137.66.5.186/games` 是**指挥官猜的**,
   页面里全是相对链接、远程推不出来。**若对方按站点登记的域名校验 BackUrl,而演示环境发的是
   另一个字符串(带域名 / https / 结尾斜杠不同),这一条就没有被真正排除。**
   → **第一步就去演示环境把 `APP_URL` 的原样值取出来,用它再打一次。**
2. **演示环境「能开」这件事,指挥官没有独立验证过**(启动页要玩家会话,未登录 307 到 /login)。
   目前只有 PO 于 17:00 的一次人工观察。

## 5. ⚠️ 已被推翻的旧结论 —— 别再照它走

- **`docs/prd/notes/2026-08-18-elitehubz-start-500-report.md` 的 2026-08-27 补注**写着
  「同一游戏 `Demo=true` 返 200、`Demo=false` 返 500」,并据此把根因定为
  **「对方未登记我方 Callback URL」**。**今天两个通道都是 500,那个对比不复现。**
  → 根因判断的依据已经没了。**那条补注待 PO 拍板勘误**(报告是定稿文档)。
  这九天对外沟通一直建立在它上面。
- **「IP 白名单」曾被指挥官排除,那个推理是错的,已勘误**:当时的理由是
  「错游戏码拿到 905,说明请求进到了业务逻辑,所以没有 IP 检查」——
  **905 只证明走到了第 3 步(校验游戏码),不能证明第 4 步没有 IP 检查**。
  后来 PO 说 `175.139.204.135` 早已让对方配过白名单,这条又弱下去。
  **现状:IP 既没被证实也没被证伪。**

## 6. 立刻能跑的取证脚本

放 scratchpad(不要留在仓库里)。用 `node --env-file=.env --import tsx <文件>` 跑,
`DATABASE_URL` 指向 `betting`。**注意先 `await ensureProviderIntegration`,否则同步取值拿到空**。

```ts
import { ensureProviderIntegration, getProviderIntegration } from '@/lib/providerIntegration';
import { ehSign, ehSortedQuery } from '@/integrations/elitehubz/spec';
import { EH_UA } from '@/integrations/elitehubz/client';
import { ELITEHUBZ_PROVIDER } from '@/lib/providerGames';
import crypto from 'node:crypto';

(async () => {
  await ensureProviderIntegration(ELITEHUBZ_PROVIDER);
  const i = await getProviderIntegration(ELITEHUBZ_PROVIDER);
  const base = String(i.values.apiUrl).replace(/\/$/, '');
  const site = String(i.values.siteCode), key = String(i.values.apiKey);
  const payload: Record<string, unknown> = {
    SiteCode: site, GameCode: 'HSW_201325',
    AuthToken: crypto.randomBytes(10).toString('hex'),
    Platform: 1, Demo: false, Lang: 1,          // ⚠️ Lang/Platform 是数字,写成字符串对方回 400
    BackUrl: '<把演示环境的 APP_URL 拼出来放这里>/games', Orientation: 1,
  };
  const ts = Date.now().toString();
  const sig = ehSign(ehSortedQuery(payload), ts, key);
  const res = await fetch(`${base}/api/sm/services/start`, {
    method: 'POST',
    headers: { 'X-Sign': sig, 'X-Ts': ts, 'Content-Type': 'application/json',
               Accept: 'application/json', 'User-Agent': EH_UA },
    body: JSON.stringify(payload), cache: 'no-store',
  });
  console.log('HTTP', res.status, 'cf-ray', res.headers.get('cf-ray'));
  console.log(await res.text() || '<空>');
  process.exit(0);
})().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
```

**两个踩过的坑**:① `Lang` / `Platform` 必须是**数字**(写成 `'en'` 对方回 400 参数校验错,
容易误读成「对方拒绝我们」);② 探针的参数构造要**照抄生产代码**,自己编的请求验的不是生产行为。

## 7. 边界(这个会话不该做的事)

- **不改产品代码** —— 这是对方接口的问题,我方代码已确认无关(载荷与演示环境逐字相同)。
  真要改,先回来找 PO。
- **不推远端**(PO 明确:先别推)。
- **只读诊断**:调对方接口是只读的;不要往 `betting` 库写任何东西。
- 工作树里**有多条别的会话在途**(签到线、玩家端搜索线等),`git status` 会列一大片 ——
  一个都别碰;当前 `docs:check` 的漂移来自别人未提交的 lib 文件,**不要替它们跑 `docs:sync`**。

## 8. 下一步建议(按性价比排)

1. **取演示环境的 `APP_URL` 原样值,用它再打一次** —— 唯一还能自证的假设,两分钟。
2. 通了 → 本地改 `APP_URL`,当场解决,并把「BackUrl 必须是对方登记的地址」写进接入文档。
3. 不通 → BackUrl 彻底排除,**把 `docs/prd/notes/2026-09-05-elitehubz-start-500-repro.md` 发对方**
   (趁热 —— `cf-ray` 对应的日志在对方那边通常只留几天),并要求两件:
   定位那次 500 的服务端异常 · **把 500 空体改成业务错误码**(现状让调用方无法自诊断)。
