// T15 实机验收:临时把 betting_test 的 EliteHubz 接入行配上并开启,验完原样放回。
//
// 为什么必须开:上架页的**供应商四态闸排在币种闸前面**(PRD R7 有意如此)——
// 连接是关的时候整批标「供应商未启用」、开关本来就点不动,币种闸在页面上就看不见了。
// 所以验收要让供应商这一档是「已启用」,币种闸才是当前唯一在起作用的那道。
//
// 这一行是**平台级单例**(全库一行、没有 tenantId),所以纪律是「进门拍快照、出门原样放回」。
// 快照落在 scratchpad 的 JSON 里而不是内存里 —— 浏览器验收要跨好几条命令,进程早退了。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t15-verify-integration.ts on  <快照文件>
//   DATABASE_URL=…betting_test npx tsx scripts/t15-verify-integration.ts off <快照文件>
import { readFileSync, writeFileSync } from 'node:fs';
import { prisma } from '../src/lib/prisma';
import { ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import { updateProviderIntegration } from '../src/lib/providerIntegration';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

async function main() {
  const [mode, snapPath] = process.argv.slice(2);
  if (!snapPath) throw new Error('要给快照文件路径');

  if (mode === 'on') {
    const row = await prisma.providerIntegration.findUnique({ where: { provider: ELITEHUBZ_PROVIDER } });
    writeFileSync(snapPath, JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? String(v) : v), 2));
    // 写走 `updateProviderIntegration`(生产同一条路)—— **密钥项必须经它加密**,
    // 裸写会让 `apiKey` 是明文、`providerConfigured()` 解不开 → 四态停在「缺必填项」,
    // 而那一档的「供应商未启用」标记**排在币种闸前面**(PRD R7),币种闸在页面上就看不见了。
    // 第一版就是裸写漏了 apiKey,实机上整列显示「供应商未启用」——
    // 验收看到的是**另一道闸**,差点把它当成本单的成果。
    // 复原不走这条路(它会改 configSource/updatedAt),见 off 分支。
    await updateProviderIntegration(ELITEHUBZ_PROVIDER, (draft) => {
      draft.config.apiUrl = 'http://127.0.0.1:1/verify-only';
      draft.config.siteCode = 't15verify';
      draft.config.apiKey = 't15-verify-not-a-real-key';
      draft.config.currency = 'USD';
      draft.enabled = true;
      draft.disabledReason = null;
    }, 't15-verify');
    console.log(`已开启并配上 currency=USD;快照 → ${snapPath}`);
  } else if (mode === 'off') {
    const snap = JSON.parse(readFileSync(snapPath, 'utf8')) as {
      enabled: boolean; disabledReason: string | null; config: unknown;
      configSource: string; updatedAt: string; updatedBy: string | null;
    } | null;
    if (!snap) throw new Error('快照是 null —— 原来没有这一行,请手工确认');
    await prisma.providerIntegration.update({
      where: { provider: ELITEHUBZ_PROVIDER },
      data: {
        enabled: snap.enabled, disabledReason: snap.disabledReason,
        config: snap.config as object,
        configSource: snap.configSource, updatedAt: new Date(snap.updatedAt), updatedBy: snap.updatedBy,
      },
    });
    console.log('已原样放回');
  } else throw new Error('mode 只能是 on / off');
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
