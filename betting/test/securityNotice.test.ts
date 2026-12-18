import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';
import { SECURITY_NOTICES, type SecurityNoticeKind } from '../src/lib/securityNotice';

// ── 安全事件通知(2026-08-30 盘点 ④)────────────────────────────────────────
//
// 改之前:改登录密码 / 改支付密码 / 开关 2FA **一件都不通知玩家**;
// 密码重置只有「客服协助」那一条发站内信;异地登录提醒只走邮件,
// 而邮箱是选填的、还要租户配了邮件服务 —— 没配的租户里,任何人对某个账号做了什么,
// 那个玩家永远不会知道。
//
// 这类东西最容易漏:每个动作各写一遍,加第五个动作时必然忘一个,
// 而漏掉的表现是**什么都不发生**。所以清单收成一处,由这条守卫数落点。

const read = (p: string) => readFileSync(p, 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

/**
 * 全仓真正调用 `securityNotice(…)` 时用到的 kind 集合。
 *
 * ⚠️ **不能只认「左括号后面紧跟一个字符串字面量」**。装这条守卫时当场撞到:
 * 有两处写的是三元 —— `securityNotice(wasSet ? 'payment_pw_changed' : 'payment_pw_set', …)`,
 * 而那种写法本身完全正确。第一版正则漏掉它们,守卫报了 4 个"没有落点",全是误报。
 * 误报比不扫更糟:它会让人去"修"一段没有问题的代码,或者干脆把守卫关掉。
 *
 * 现在的做法是**取出第一个实参的整段表达式**(按括号深度找到那个逗号),
 * 再从里面捞所有字符串字面量 —— 三元、常量分支都能覆盖。
 */
function calledKinds(): Set<string> {
  const out = new Set<string>();
  for (const f of repoFiles(/^src\/.*\.tsx?$/)) {
    if (f === 'src/lib/securityNotice.ts') continue; // 它是定义处,不是落点
    const src = strip(read(f));
    for (const m of src.matchAll(/securityNotice\(/g)) {
      let i = m.index! + m[0].length, depth = 0;
      while (i < src.length) {
        const c = src[i];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth--; }
        else if (c === ',' && depth === 0) break;
        i++;
      }
      const firstArg = src.slice(m.index! + m[0].length, i);
      for (const lit of firstArg.matchAll(/'([a-z0-9_]+)'/gi)) out.add(lit[1]);
    }
  }
  return out;
}

test('清单里每个 kind 都有真实落点(登记了却没人发 = 那件事悄悄不通知了)', () => {
  const called = calledKinds();
  assert.ok(called.size >= 5, `只扫到 ${called.size} 处调用,守卫在空转 —— 扫描面可能塌了`);
  const missing = (Object.keys(SECURITY_NOTICES) as SecurityNoticeKind[]).filter((k) => !called.has(k));
  assert.deepEqual(missing, [],
    `这些安全事件登记了但没有任何地方发:${missing.join(', ')} —— 漏掉的表现是什么都不发生,不报错`);
});

test('没有人发一个没登记的 kind(那样文案与通道都无从定义)', () => {
  const known = new Set(Object.keys(SECURITY_NOTICES));
  const unknown = [...calledKinds()].filter((k) => !known.has(k));
  assert.deepEqual(unknown, [], `这些 kind 没在清单里:${unknown.join(', ')}`);
});

test('站内信是**无条件**发的,邮件才看租户配置', () => {
  // 这是这一批的核心判断:③-2 之后,没配邮件的租户里玩家根本不会有邮箱,
  // 如果通知也只走邮件,那些玩家就永远收不到任何安全提醒。
  // ⚠️ **只看函数体,不看整个文件**。第一版拿 `src.indexOf('isMailReady')` 当"邮件闸的位置",
  // 而那个名字在**文件顶部的 import 行**里就出现了 —— 位置比较永远成立,断言恒真。
  // 证伪时把邮件闸整个挪到站内信前面,守卫照样全绿(纪律:位置比较会被 import 行污染)。
  const whole = strip(read('src/lib/securityNotice.ts'));
  const body = regionFrom(whole, 'export async function securityNotice', 'void sendMail', '通知顺序守卫');
  assert.ok(body.length > 200, '切出来的片段太短,守卫在空转');
  const inApp = body.indexOf('sendToTenantUsers');
  assert.ok(inApp > 0, '函数体里没有发站内信');
  // 站内信之前**不许**出现任何与邮件配置有关的判断 —— 出现了就说明它被挡住了。
  assert.doesNotMatch(body.slice(0, inApp), /isMailReady|emailVerifiedAt|user\?\.email/,
    '站内信被邮件相关的条件挡住了 —— 那样没配邮件的租户会一条通知都收不到');
});

test('每条通知都能自己决定发不发邮件,且默认不是"都发"', () => {
  // 玩家自己刚做完、当场看得见结果的动作(一键下线)再发邮件只是噪音。
  assert.equal(SECURITY_NOTICES.sessions_revoked_all.mail, false, '一键下线还发邮件 —— 玩家自己刚点的');
  assert.equal(SECURITY_NOTICES.password_changed.mail, true, '改密码不发邮件 —— 那是最需要实时告警的一件');
});

test('通知正文里不许有 markdown 星号(玩家端会原样显示)', () => {
  for (const [kind, def] of Object.entries(SECURITY_NOTICES)) {
    const body = def.body({ email: 'a@b.c', count: '3', remaining: '5' });
    assert.doesNotMatch(body, /\*\*/, `${kind} 的正文里有 ** —— 玩家会看到字面星号`);
    assert.doesNotMatch(def.title, /\*\*/, `${kind} 的标题里有 **`);
  }
});
