// T09 E2E 证伪:把服务端读口改坏,对跑着的 dev 实例跑 e2e-lottery-draw-list,核「红 + 点名」,再按原字节恢复。
// 用法:在仓库根目录 DATABASE_URL=...betting_test BASE_URL=http://localhost:3109 node <本文件>
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const FILE = 'src/lib/lottery.ts';
const CASES = [
  { id: 'E1', what: '期次分页丢掉 skip(每一页都取到第一页)', from: 'skip: page.skip, take: page.take,', to: 'take: page.take,', expect: /逐页取完出现了重复的期次|对不上/ },
  { id: 'E2', what: '开奖管理待办只取 1 期', from: "where: { tenantId, lotteryCode, status: { in: [...REVIEW_QUEUE_STATUSES] } },\n    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],", to: "where: { tenantId, lotteryCode, status: { in: [...REVIEW_QUEUE_STATUSES] } },\n    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,", expect: /待办 view 给的期次与库里的待录号/ },
];
const base = process.env.BASE_URL;
const results = [];
for (const c of CASES) {
  const original = readFileSync(FILE);
  const text = original.toString('utf8');
  if (text.split(c.from).length !== 2) { results.push({ id: c.id, error: '锚点不唯一,未执行' }); continue; }
  let run;
  try {
    writeFileSync(FILE, text.replace(c.from, c.to));
    // 等热更新:打一次接口让 dev 实例重新编译这条路由
    spawnSync('curl', ['-s', '-o', '/dev/null', '--max-time', '300', `${base}/api/admin/lottery`]);
    run = spawnSync('npx', ['tsx', 'scripts/e2e-lottery-draw-list.ts'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: process.env });
  } finally {
    writeFileSync(FILE, original);
  }
  const restored = Buffer.compare(readFileSync(FILE), original) === 0;
  const out = `${run.stdout}\n${run.stderr}`;
  results.push({ id: c.id, what: c.what, exit: run.status, red: run.status !== 0, namesTarget: c.expect.test(out), restored,
    message: (out.match(/AssertionError[^\n]*\n[^\n]*|message: '[^']*'|✓[^\n]*\n(?![\s\S]*✓)[\s\S]{0,300}/) ?? [''])[0].slice(0, 400) });
}
spawnSync('curl', ['-s', '-o', '/dev/null', '--max-time', '300', `${base}/api/admin/lottery`]);
console.log(JSON.stringify(results, null, 2));
process.exit(results.every((r) => r.red && r.namesTarget && r.restored) ? 0 : 1);
