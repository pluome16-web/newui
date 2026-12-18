/**
 * 把库里的 `v1:` 旧密文重加密成当代(`v2:`)。**轮换加密密钥时跑它。**
 *
 * 用法(跑在哪个库由 DATABASE_URL 决定):
 *   npm run secrets:reencrypt            # 只看,不写(默认)
 *   npm run secrets:reencrypt -- --apply # 真的写
 *
 * 轮换顺序:
 *   1. `CUSTODY_ENC_KEY_OLD` = 当前的 `CUSTODY_ENC_KEY`
 *   2. `CUSTODY_ENC_KEY` = 新值
 *   3. 跑本脚本(先看,再 --apply)
 *   4. 确认零残留后撤掉 `CUSTODY_ENC_KEY_OLD`
 *
 * ── 三条实现口径,少一条它就会悄悄干坏事 ──────────────────────────────────
 * ① **默认只看不写。** 这个脚本改的是「解不开就等于丢了」的东西,
 *    默认写入的脚本一旦被误跑,没有回头路。
 * ② **不打印任何明文。** 只报路径与条数 —— 它经手的全是 xpub、SMTP 密码、API key。
 * ③ **递归遍历整个 config,不硬编码字段路径。** 硬编码的形态是
 *    「将来新加一个加密字段,迁移时被静默漏掉」,而漏掉的那条在换钥之后永久解不开。
 *    判定用 `isLegacyCiphertext`(与 `secretBox` 同一个口径,不在这里另写一份)。
 *
 * ⚠️ 不 import `secretBox.ts` —— 它顶部有 `server-only`,在 tsx 下会让整个脚本中止。
 *    密码学取自 `secretBoxSpec.ts`(无 IO 的那一层),密钥在这里自己按同样的规则取。
 */
import { readFileSync } from 'node:fs';
import { PrismaClient, type Prisma } from '@prisma/client';
import {
  deriveKey, encryptWith, decryptWith, isLegacyCiphertext,
} from '../src/lib/secretBoxSpec';
// 写 config 走安全入口(行锁内读改写,2026-09-01 盘点 #2)。
// **它用的是 `src/lib/prisma` 的单例**,而单例与下面这个 `new PrismaClient()` 读的是
// 同一个 `DATABASE_URL` —— 同库,所以「跑在哪个库由 DATABASE_URL 决定」这条口径没变。
// (多一个连接池,一次性脚本可接受;换来的是全仓只有一个 config 写入实现。)
import { updateTenantConfig } from '../src/lib/tenant';

const APPLY = process.argv.includes('--apply');
const prisma = new PrismaClient();

/**
 * 取环境变量,`process.env` 里没有就从 `.env` 那一行读 ——
 * **npm / tsx 都不会自动加载 `.env`**(先例见 `e2e-internal-endpoints.ts` 的 `watchSecret`)。
 * 少这一步的表现是「明明配了却说没配」,而排查方向会跑去看密钥本身。
 */
function env(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  try {
    const line = readFileSync(new URL('../.env', import.meta.url), 'utf8')
      .split('\n').find((l) => l.startsWith(`${key}=`));
    const v = (line ?? '').replace(new RegExp(`^${key}=`), '').replace(/^"|"$/g, '').trim();
    return v || undefined;
  } catch { return undefined; }
}

type Keys = { enc: Buffer; legacy: Buffer } | null;

/**
 * 没有密钥时返回 null —— **只看模式下允许没有密钥**。
 *
 * 为什么要允许:决定「要不要去挖旧密钥」之前,你得先知道**库里到底有没有密文**。
 * 零条的话直接设一个全新的随机密钥就行,根本不用去翻旧值(2026-08-31 实际场景:
 * 生产的 `AUTH_SECRET` 存在 Fly secrets 里、只写不可读,而它可能压根没有密文要保)。
 * 强制要密钥才肯数,等于把这个判断挡在门外。
 * `--apply` 仍然必须有密钥 —— 写入不能靠猜。
 */
function keys(): Keys {
  const cur = env('CUSTODY_ENC_KEY');
  if (!cur) return null;
  // 与 secretBox.legacyKey 同一规则:没显式给旧值时,旧新同值(尚未轮换)。
  const old = env('CUSTODY_ENC_KEY_OLD') || cur;
  return { enc: deriveKey(cur), legacy: deriveKey(old) };
}

/**
 * 就地把对象里所有 v1 密文换成 v2,返回换掉的路径。**不返回明文。**
 * `k` 为 null 时只清点、不解密(只看模式下没给密钥的情形)。
 */
function rewrite(node: unknown, path: string, k: Keys, out: string[], bad: string[], apply: boolean): unknown {
  if (isLegacyCiphertext(node)) {
    out.push(path);
    if (!k) return node; // 没给密钥:只数不动
    try {
      return encryptWith(k.enc, decryptWith(k.legacy, node));
    } catch (e) {
      // **只看模式下,解不开不许中止整轮。**
      // 2026-08-31 实撞:拿本机钥匙去清点生产库,第一条就抛,于是**连"有几条"都没数出来**
      // —— 而那个数字正是当时唯一要判断的东西。「钥匙不对」和「数不出来」被混成了一件事。
      // `--apply` 仍然必须抛:解不开还往下写,等于拿垃圾覆盖真密文。
      if (apply) throw e;
      bad.push(path);
      return node;
    }
  }
  if (Array.isArray(node)) return node.map((v, i) => rewrite(v, `${path}[${i}]`, k, out, bad, apply));
  if (node && typeof node === 'object') {
    const next: Record<string, unknown> = {};
    for (const key of Object.keys(node as Record<string, unknown>)) {
      next[key] = rewrite((node as Record<string, unknown>)[key], `${path}.${key}`, k, out, bad, apply);
    }
    return next;
  }
  return node;
}

async function main() {
  // **开跑前先说清连的是哪个库、密钥从哪来** —— 这个脚本会重写密文,
  // 「以为在打本地、其实打的生产」是它最贵的误用形态。不打印任何凭据。
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error(
      'DATABASE_URL 未设置。这类一次性脚本**要求显式指定库**,不给默认值 —— '
      + '免得手滑打到本地库(或反过来)。用法:DATABASE_URL=\'<连接串>\' npm run secrets:reencrypt',
    );
  }
  try {
    const u = new URL(dbUrl);
    console.log(`库:${u.hostname}:${u.port || 5432}${u.pathname}`);
  } catch { console.log('库:(连接串解析不出主机名)'); }
  const k = keys();
  console.log(k
    ? `密钥:CUSTODY_ENC_KEY 取自 ${process.env.CUSTODY_ENC_KEY ? '环境变量' : '.env 文件'}`
      + `${env('CUSTODY_ENC_KEY_OLD') ? ' · 另有 CUSTODY_ENC_KEY_OLD(轮换中)' : ''}`
    : '密钥:未提供 —— 本轮只清点,不验证可解性');
  console.log(APPLY ? '模式:**真写**(--apply)' : '模式:只看不写');
  if (APPLY && !k) throw new Error('--apply 必须有 CUSTODY_ENC_KEY —— 写入不能靠猜');
  // **脚**:显式指定了别的库,密钥却是从本机 `.env` 兜底读来的 —— 大概率不是那个库的钥匙。
  // 解不开会抛(GCM 认证),不至于写坏数据;但先说一声,免得排查方向跑去怀疑数据损坏。
  if (k && !process.env.CUSTODY_ENC_KEY) {
    console.log('⚠️  密钥来自本机 .env,而库是你显式指定的 —— 若不是同一套环境,请改成 '
      + "CUSTODY_ENC_KEY='<该库对应的值>' 一起传入。");
  }
  const tenants = await prisma.tenant.findMany({ select: { id: true, slug: true, config: true } });
  const bad: string[] = [];
  let total = 0, changed = 0;

  for (const t of tenants) {
    const paths: string[] = [];
    const next = rewrite(t.config, 'config', k, paths, bad, APPLY);
    if (!paths.length) continue;
    total += paths.length;
    console.log(`\n${t.slug}(${paths.length} 条)`);
    for (const p of paths) console.log(`  · ${p}`);
    if (APPLY) {
      // **锁内重算再写**(2026-09-01 盘点 #2)。上面那次 findMany 只用来**报告**要动什么;
      // 真写必须基于锁内刚读到的 config —— 这个脚本重写的是加密后的密钥,
      // 它一边跑、运营一边在后台改托管配置的话,事务外的整包写会把对方的改动盖掉。
      // 锁内重算还有个附带好处:抢锁期间别人若已经改过,这里算出的就是**当时**的真实情况。
      await updateTenantConfig(t.id, (cfg) => {
        const innerPaths: string[] = [];
        const fresh = rewrite(cfg, 'config', k, innerPaths, bad, true) as Record<string, unknown>;
        for (const key of Object.keys(cfg)) delete cfg[key];
        Object.assign(cfg, fresh);
        changed += innerPaths.length;
      });
    }
  }

  console.log(`\n发现 v1 旧密文 ${total} 条`);
  if (!APPLY) {
    if (bad.length) {
      console.log(`\n⚠️  其中 ${bad.length} 条**用当前密钥解不开** —— 钥匙不对,不是数据坏了。`);
      console.log('   要迁移它们,必须把能解开的那个值给到 CUSTODY_ENC_KEY_OLD(或 CUSTODY_ENC_KEY)。');
    }
    if (!total) {
      console.log('零条 v1 旧密文。');
      if (!k) console.log('→ 这个库里没有需要旧密钥才能解开的东西,**可以直接设一个全新的随机 CUSTODY_ENC_KEY**。');
    } else if (!k) {
      console.log(`→ 这 ${total} 条是用旧密钥加密的,**CUSTODY_ENC_KEY 必须取到能解开它们的那个值**;`);
      console.log('  取不到的话它们会永久解不开。带上密钥再跑一次本命令即可验证是否解得开。');
    } else {
      console.log(bad.length
        ? `这是**只看**模式,一个字节都没写。**先把钥匙配对再谈迁移** —— ${total - bad.length}/${total} 条解得开。`
        : '这是**只看**模式,一个字节都没写,且以上每条都已验证解得开。确认无误后加 --apply。');
    }
  } else {
    console.log(`已重加密 ${changed} 条。`);
    // 复查一遍:重新读库,确认真的零残留 —— 「跑完了」不等于「干成了」。
    const after = await prisma.tenant.findMany({ select: { slug: true, config: true } });
    let left = 0;
    for (const t of after) { const p: string[] = []; rewrite(t.config, 'config', k, p, [], APPLY); left += p.length; }
    console.log(left === 0 ? '复查:零残留 ✅' : `复查:仍有 ${left} 条没迁 ❌`);
    if (left) process.exitCode = 1;
  }
}

main()
  .catch((e) => { console.error('\n失败:', (e as Error).message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
