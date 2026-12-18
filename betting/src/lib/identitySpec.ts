import { z } from 'zod';

/**
 * 登录标识符的**规范化口径**(纯函数,无 IO,可直接喂数据跑)。
 *
 * ── 为什么需要它(2026-08-29 用户/登录模块盘点)──────────────────────────────
 * 盘点实测:`Admin1` 与 `admin1` 是**两个独立账号**——`@@unique([tenantId, username])`
 * 在 Postgres 里是区分大小写的,而三个写入点(注册 / 登录 / 改名)都拿玩家的原始输入
 * 直接查。三个后果叠在一起:
 *
 *  ① **玩家登不进自己的号**:用 `Alice` 注册,下次输 `alice` → 提示「账号或密码错误」
 *     (为防账号枚举,不区分「密码错」和「没这个人」)→ 他以为密码错了,反复试到**账号被锁**;
 *  ② **视觉冒充**:注册 `viP888` 冒充 `vip888`,在群里以对方身份行事;
 *  ③ **口径自相矛盾**:登录是精确匹配(区分),后台搜索用 `mode: 'insensitive'`(不区分)——
 *     同一个名字,登录认两个、搜索认一个。
 *
 * 用户 2026-08-29 拍板:**登录不区分大小写,`Admin1` 和 `admin1` 是同一个人**;
 * 并且**保留玩家输入的原样用于展示**。
 *
 * ── 于是两个字段各司其职(改动时别把它们合回去)────────────────────────────
 *   `User.username`    = **登录键**,一律小写。唯一约束、所有精确查找都用它。
 *   `User.displayName` = **玩家输入的原样**,只用于展示(`displayName || username`)。
 *
 * 为什么不用 Postgres 的 `citext` 或 `LOWER(username)` 函数索引:两者都写不进
 * `schema.prisma`,只能靠手写 SQL —— 而本仓库走 `prisma db push`(没有 migrations 目录),
 * 手写的索引不在它的管理面里,CI 的 `db` job 不会创建它。那等于把唯一性寄托在
 * 「有人记得去生产库手工执行一次」上,而漏了的形态是**约束根本不存在且零报错**。
 *
 * ── 为什么口径必须在这一层 ────────────────────────────────────────────────
 * 三个写入点各写一遍 `toLowerCase()` 的形态是:有人加第四个入口时漏掉,
 * 于是那条路仍然能造出大小写重名的账号 —— 而它不报错(唯一约束按原样比,认为不重复)。
 * 与 `normalizeEmail`(`passwordResetSpec.ts`)同一形态、同一条理由。
 *
 * ⚠️ `auth.ts` 带 `server-only`,规范化函数**不能**放那里:测试文件 import 它会在
 * import 阶段整个中止(本仓库 2026-08-05 因此有 14 个测试文件覆盖为零),
 * 写了测试也是零执行,而汇总只报 fail 数、看不出来。
 */

/** 账号的形态规则。**三个入口共用这一份** —— 各写一遍必漂(注册说 3–20 位、登录说 1–64 位)。 */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
export const USERNAME_RE = /^[a-zA-Z0-9_]+$/;

/**
 * 账号 → **登录键**(小写)。
 *
 * 只做 `trim` + `toLowerCase`,**不做形态校验** —— 校验归 zod(它要给玩家逐条错误提示)。
 * 这里只回答「这两个输入是不是同一个账号」。
 *
 * ⚠️ 用 `toLowerCase()` 而不是 `toLocaleLowerCase()`:后者跟着运行环境的语言环境走,
 * 土耳其语里 `I` 会小写成 `ı`(点上无点的 i)—— 同一个账号在不同服务器上算出两个键,
 * 而这件事只在特定 locale 下发生、平时完全看不出来。账号只含 ASCII(见 `USERNAME_RE`),
 * 不变式的锚定语言必须是固定的。
 */
export function normalizeUsername(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

/**
 * 玩家输入的**展示写法**。
 *
 * 保留大小写,只去首尾空白 —— 玩家注册时输 `VIP888`,页面上就该显示 `VIP888`。
 * 空白输入回落成登录键,**不返回空字符串**:展示名为空的话页面上是一个没有名字的人。
 */
export function displayUsername(raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  return s || normalizeUsername(raw);
}

/**
 * 邮箱 → **登录键**(小写)。后台账号(`Operator.email`)用。
 *
 * 2026-08-29 一并修:后台账号此前存原样且精确匹配 —— `Admin@X.com` 与 `admin@x.com`
 * 是两个账号,输错大小写登不进去。而**玩家侧的邮箱早就走 `normalizeEmail` 存小写了**,
 * 同一个项目里两套口径,下一个人读到会以为是有意的。
 *
 * 与 `normalizeEmail` 的区别:那个带形态校验(要能收到信才算数),
 * 这个只回答「是不是同一个账号」,不判形态(形态归 zod 的 `.email()`)。
 */
export function normalizeOperatorEmail(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

/**
 * Telegram 联系方式的**取值口径**(长度上限 + 校验消息),三条写入路径共用:
 * 注册、玩家自助改资料、后台代改(2026-08-29 加的第三条)。
 *
 * 为什么收成一份:这三处原来各写一遍 `z.string().max(64)`。各写一遍的形态不是"重复",
 * 是**放宽一处而其余不知道** —— 同一个字段出现两种合法形态,而消费方只有一套。
 *
 * ⚠️ 这里**只管形态,不管唯一性**。「同一个 Telegram 能不能被两个人填」是产品决定,
 * **当前答案是「能」**(2026-08-30 用户拍板维持现状,见 `docs/decisions.md` ADR-43)。
 * 理由与邮箱同源:没有验证过归属的联系方式做唯一约束,等于让任何人在注册时
 * 随手填别人的号来**占坑**,而真正的主人再也拿不回来;「已被占用」那句提示本身
 * 还是一台枚举器。Telegram 比邮箱更糟一层 —— 它**根本没有验证环节**,
 * 占坑之后没有任何机制能纠正。
 * 要推翻这条,先回答 ADR-43 末尾那三个问题;`test/identitySpec.test.ts` 钉着注册路由不做它。
 *
 * 用法:各处按自己的可空语义组合 —— 注册 `.optional()`(不填)、
 * 玩家改资料 `.nullable().optional()`(不动 / 清空)、后台代改 `.nullable()`(必传,可清空)。
 */
export const TELEGRAM_MAX = 64;
export const TELEGRAM_FIELD = z.string().max(TELEGRAM_MAX, `Telegram 不超过 ${TELEGRAM_MAX} 字`);
