import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { secretHealthNotice } from '../src/lib/secretHealthSpec';

// 2026-09-02 实撞:部署用的终端里 export 了一把和 `.env` 不同的 CUSTODY_ENC_KEY,
// shell 优先,于是新起的实例读不懂库里任何一条已有密文 —— 自动打款 500、日志刷
// AES 认证失败,排查花了近一小时。
//
// 关键在于:**这条自检当时就是对的**(拿实际数字喂判定函数会报 danger),
// 它只是画在 `/admin/services` 上等人去看,而没人会在打款不动的那一刻想到开那一页。
// 所以本文件守两件事:① 判定没退化 ② 它能**主动找到人**,而不是等人来找它。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('拿实撞当天的实际数字喂进去,必须报 danger', () => {
  const n = secretHealthNotice({ checked: 7, unreadable: 6, tenants: ['test1'] });
  assert.ok(n, '6 条解不开却不报 —— 判定退化了');
  assert.equal(n.level, 'danger');
  assert.match(n.title, /6/, '标题里没有条数,运维看不出规模');
  assert.match(n.title, /test1/, '标题里没有租户,运维不知道去哪重填');
});

test('全都读得开时绝不报 —— 一页里长亮的行等于没有这一行', () => {
  assert.equal(secretHealthNotice({ checked: 7, unreadable: 0, tenants: [] }), null);
  // 没有密文也不是问题
  assert.equal(secretHealthNotice({ checked: 0, unreadable: 0, tenants: [] }), null);
});

test('扫描只有一份实现:服务状况页与看门狗共用', () => {
  const page = strip(readFileSync('src/lib/serviceHealth.ts', 'utf8'));
  assert.match(page, /import \{ scanSecrets \} from '\.\/secretHealth'/,
    '服务状况页没走共用扫描');
  // 盯的是**结构**不是某个变量名:页面根本不该自己碰解密。
  // (第一版只盯 `isEncrypted(node)` 这一串,换个变量名就绕过去了 —— 证伪时抓到的。)
  for (const banned of ['decryptSecret', 'isEncrypted', 'secretBoxSpec', "from './secretBox'"]) {
    assert.ok(!page.includes(banned),
      `服务状况页又自己碰解密了(${banned}) —— 两份实现迟早给出互相矛盾的答案:`
      + '页面说 6 条读不出来,而告警一声不吭');
  }
  const wd = strip(readFileSync('src/lib/secretHealth.ts', 'utf8'));
  assert.match(wd, /export async function scanSecrets/, '共用扫描不在 secretHealth.ts 里');
});

test('看门狗挂在定时任务上 —— 不然它还是「等人去看」', () => {
  const sch = strip(readFileSync('src/lib/scheduler.ts', 'utf8'));
  assert.match(sch, /import \{ secretHealthWatchdog \} from '\.\/secretHealth'/);
  assert.match(sch, /key: 'secret-health'/, '没登记成定时任务');
  assert.match(sch, /run: \(\) => secretHealthWatchdog\(\)/, '登记了但没接到实现上');
});

test('用 reportCondition,不用 fireAlert —— 重填之后要能自动报恢复', () => {
  const wd = strip(readFileSync('src/lib/secretHealth.ts', 'utf8'));
  assert.match(wd, /reportCondition\(/, '没用 reportCondition');
  assert.ok(!/\bfireAlert\(/.test(wd),
    '直接用了 fireAlert —— 密钥重填之后告警会一直挂着,下次真出事被当成「上次那条还没消」');
  assert.match(wd, /notice !== null/, '报不报没有接在判定结果上');
});

// ── 部署闸:拦在停机之前 ────────────────────────────────────
test('部署前核对 shell 与 .env 的密钥,且拦在**停实例之前**', () => {
  const dep = readFileSync('scripts/deploy.mjs', 'utf8');
  const iCheck = dep.indexOf("step('密钥来源核对");
  const iStop = dep.indexOf("step('停止本机 next 实例')");
  assert.ok(iCheck > 0, '部署里没有密钥来源核对');
  assert.ok(iStop > 0, '前置断言:没找到停机那一步,守卫在空转');
  // 顺序是承重的:拦在停机之后 = 先把线上停了再说「不能部署」,那是把小毛病升级成停机
  assert.ok(iCheck < iStop, '密钥核对排在停实例之后 —— 拒绝的代价会变成一次停机');
});

test('部署闸只打指纹,绝不打印密钥本身', () => {
  const dep = strip(readFileSync('scripts/deploy.mjs', 'utf8'));
  const seg = dep.slice(dep.indexOf('密钥来源核对'), dep.indexOf("step('停止本机 next 实例')"));
  assert.match(seg, /createHash\('sha256'\)/, '没做指纹');
  assert.match(seg, /slice\(0, 8\)/, '指纹没截断');
  // 部署输出会进日志、会被贴进聊天 —— 打全值等于把密钥泄出去
  assert.ok(!/\$\{(shellVal|fileVal)\}/.test(seg), '把密钥原值拼进了输出');
});

test('部署闸没有逃生口 —— 有的话它会变成默认用法', () => {
  const dep = strip(readFileSync('scripts/deploy.mjs', 'utf8'));
  // 只截**这一闸**:后面两块闸(工作树干净、前置检查)各自合法地带着自己的逃生口。
  // 收尾锚原来写的是 `const skipChecks`,那会把中间整条工作树闸也圈进来 ——
  // 2026-09-05 那条闸一变长(判据收窄成「只拦进构建的脏」),这里的长度前置断言
  // 就红了,而密钥核对一个字节都没动。**锚要贴着被验对象的边界,别贴到下下个块上。**
  const seg = dep.slice(dep.indexOf('密钥来源核对'), dep.indexOf("step('工作树干净核对"));
  assert.ok(seg.length > 200 && seg.length < 2000, `前置断言:截出来 ${seg.length} 字符,范围不对`);
  assert.ok(!/DEPLOY_SKIP_CHECKS|DEPLOY_ALLOW_DIRTY/.test(seg),
    '密钥核对被塞进了别的闸的逃生口 —— 真要换钥就写进 .env,不该靠跳过');
});
