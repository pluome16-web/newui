// T99 后台控制台全量扫描:程序化签发两条会话(平台超管 + 租户超管),供 CDP 探针使用。
//
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),
// **全程不涉及密码**。
//
// 两条纪律,都由 operations.md 的实撞换来:
// ① **不新建算子/角色** —— 复用 `betting_test` 里已有的两个超管,DB 足迹只剩两行会话;
// ② **收尾只按 tokenHash 精确删自己那两条**(W-5:按 operatorId 一把清会踢掉并行会话的人)。
//    tokenHash 写进 --state 指定的文件,`--clean` 只认这个文件里的两条。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t99-console-session.ts --state <file.json>
//   DATABASE_URL=…betting_test npx tsx scripts/t99-console-session.ts --state <file.json> --clean
import crypto from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const PLATFORM_EMAIL = 'super@demo.com';
const TENANT_EMAIL = 'gp-accept@example.com';

function argOf(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const state = argOf('--state');
  if (!state) throw new Error('必须给 --state <file.json>');

  if (process.argv.includes('--clean')) {
    if (!existsSync(state)) { console.log('没有 state 文件,无事可清'); await prisma.$disconnect(); return; }
    const s = JSON.parse(readFileSync(state, 'utf8')) as { sessions: { tokenHash: string }[] };
    const r = await prisma.operatorSession.deleteMany({
      where: { tokenHash: { in: s.sessions.map((x) => x.tokenHash) } },
    });
    rmSync(state);
    console.log(`已删自己铸的会话 ${r.count} 条(登记 ${s.sessions.length} 条)`);
    await prisma.$disconnect();
    return;
  }

  const out: { role: string; email: string; operatorId: string; token: string; tokenHash: string }[] = [];
  for (const [role, email] of [['platform', PLATFORM_EMAIL], ['tenant', TENANT_EMAIL]] as const) {
    const op = await prisma.operator.findUniqueOrThrow({ where: { email } });
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    await prisma.operatorSession.create({
      data: { operatorId: op.id, tokenHash, expiresAt: new Date(Date.now() + 6 * 3600_000), userAgent: 't99-console-sweep' },
    });
    out.push({ role, email, operatorId: op.id, token, tokenHash });
  }
  writeFileSync(state, JSON.stringify({ sessions: out }, null, 2), { mode: 0o600 });
  for (const s of out) console.log(`${s.role}\t${s.email}\t${s.token}`);
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
