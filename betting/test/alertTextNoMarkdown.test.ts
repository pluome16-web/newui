import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { secretHealthNotice } from '../src/lib/secretHealthSpec';
import { negativeBalanceAlertText } from '../src/lib/negativeBalanceSpec';
import { unanchoredCreditAlertText } from '../src/lib/unanchoredCreditSpec';
import { bonusLeakNote, voidedRoundCreditNote } from '../src/lib/risk';
import { MARKDOWN } from './degradedCorpus';
import { regionFrom } from './sliceAt';
import { withoutComments } from './markdownLiteralScan';

// 四处承重告警 / 页面的**真实产出**不带 markdown(T28,2026-09-14)。
//
// 全仓守卫(`noMarkdownLiterals.test`)扫的是源码字面量;这里喂输入真跑,断言的是运营真正
// 收到的那句话(纪律 ②ˣ:源码行干净证明不了产出干净)。每条同时要求**那半句关键话还在** ——
// 否则把整句删光也会显得「干净」。再各钉一条接线:文案函数写对、调用点没用它,故障形态一样(②⁗)。
//
//   ① 密文读不出来 → 平台服务状况页顶部提醒 + 看门狗告警
//   ② 玩家欠款 → 负余额告警
//   ③ 无锚入账超阈 → critical 告警
//   ④ 奖金已兑付后冲正 / 作废后对方又入账 → 发给租户运营的「风控告警」站内信

const ROOT = join(__dirname, '..');
const code = (rel: string) => withoutComments(rel, readFileSync(join(ROOT, rel), 'utf8'));

function clean(label: string, text: string, must: readonly RegExp[]): void {
  assert.doesNotMatch(text, MARKDOWN, `${label} 的产出里有 ** 或反引号 —— 那一处不解析 markdown,看到的是字面记号:${text}`);
  for (const m of must) assert.match(text, m, `${label} 的产出没说出「${m.source}」这半句(删光文字也会显得干净):${text}`);
}

// ── ① ────────────────────────────────────────────────────────────────────────

test('① 密文自检提醒:产出无 markdown,且说出「这些值已经废了」与排查命令', () => {
  const n = secretHealthNotice({ checked: 9, unreadable: 6, tenants: ['演示站'] });
  assert.ok(n, '6 条读不出来却没报 —— 输入没走到报警分支,下面在空转');
  clean('secretHealthNotice.title', n.title, [/6 条加密配置读不出来/]);
  clean('secretHealthNotice.detail', n.detail, [/这些值已经废了,必须在后台重新填一遍/, /npm run secrets:reencrypt/]);
});

test('① 接线:服务状况页与看门狗都用 secretHealthNotice 的产出', () => {
  assert.match(code('src/lib/serviceHealth.ts'), /const notice = secretHealthNotice\(scan\);\s*return notice \? \[\{ key: 'secrets\.unreadable', \.\.\.notice \}\]/,
    'serviceHealth 不再把 secretHealthNotice 的产出原样放进页面提醒');
  assert.match(code('src/lib/secretHealth.ts'), /const notice = secretHealthNotice\(scan\);/, 'secretHealth 看门狗不再用 secretHealthNotice 生成告警');
});

// ── ② ────────────────────────────────────────────────────────────────────────

test('② 负余额告警:产出无 markdown,且说出「提不了现也下不了注」「去追这笔钱」', () => {
  const t = negativeBalanceAlertText({ who: 'P10086', debtCents: 12_345n, thresholdCents: -1_000n, source: 'eh_refund', refKey: 'R-1' });
  clean('negativeBalanceAlertText.title', t.title, [/P10086 欠款 \$123\.45/]);
  clean('negativeBalanceAlertText.detail', t.detail, [/提不了现也下不了注/, /去追这笔钱/]);
});

test('② 接线:raiseNegativeBalanceFlag 把 negativeBalanceAlertText 的产出交给告警', () => {
  const body = regionFrom(code('src/lib/risk.ts'), 'export async function raiseNegativeBalanceFlag(', 'export async function clearNegativeBalanceAlert(', '负余额告警');
  assert.match(body, /const text = negativeBalanceAlertText\(\{/, 'raiseNegativeBalanceFlag 不再用 negativeBalanceAlertText');
  assert.match(body, /title: text\.title, detail: text\.detail/, 'raiseNegativeBalanceFlag 没把文案函数的产出交给 reportCondition');
});

// ── ③ ────────────────────────────────────────────────────────────────────────

test('③ 无锚入账告警:产出无 markdown,且说出「钱已照常入账」', () => {
  const t = unanchoredCreditAlertText({
    provider: 'elitehubz', who: 'P10086', amountCents: 80_000n, why: '超单笔上限',
    day: '2026-09-14', dayTotalCents: 90_000n, reason: 'promo', txRef: 'TX-1',
  });
  clean('unanchoredCreditAlertText.title', t.title, [/P10086 收到超额的无锚入账/]);
  clean('unanchoredCreditAlertText.detail', t.detail, [/钱已照常入账/, /入账 \$800\.00.超单笔上限./, /累计已达 \$900\.00/]);
});

test('③ 接线:noteUnanchoredCredit 把 unanchoredCreditAlertText 的产出交给 fireAlert', () => {
  const body = regionFrom(code('src/lib/unanchoredCredit.ts'), 'export async function noteUnanchoredCredit(', '\n}\n', '无锚入账留痕');
  assert.match(body, /const text = unanchoredCreditAlertText\(\{/, 'noteUnanchoredCredit 不再用 unanchoredCreditAlertText');
  assert.match(body, /title: text\.title,\s*detail: text\.detail,/, 'noteUnanchoredCredit 没把文案函数的产出交给 fireAlert');
});

// ── ④ ────────────────────────────────────────────────────────────────────────

test('④ 奖金已兑付后冲正(充值退单):产出无 markdown,且说出「此前已转为可提现真金 $X」', () => {
  clean('bonusLeakNote(deposit_reversal)', bonusLeakNote({ cents: 1_234n, source: 'deposit_reversal', refKey: 'D-1' }),
    [/此前已转为可提现真金 \$12\.34/, /充值单 D-1/]);
});

test('④ 奖金已兑付后冲正(注单回滚):产出无 markdown,且说出「打码额 $X」', () => {
  clean('bonusLeakNote(eh_refund)', bonusLeakNote({ cents: 1_234n, source: 'eh_refund', refKey: 'B-1' }),
    [/打码额 \$12\.34 所属奖金已转为可提现真金/, /来源 eh_refund/]);
});

test('④ 作废后对方又入账:产出无 markdown,且说出「已拒收,玩家没有多拿钱」', () => {
  clean('voidedRoundCreditNote', voidedRoundCreditNote({
    provider: 'elitehubz', gameCode: 'aviator', roundRef: 'RR-1', verb: 'win', cents: 500n, voidedAt: new Date('2026-09-14T00:00:00Z'),
  }), [/已拒收,玩家没有多拿钱/, /一笔 \$5\.00 的入账.win./]);
});

test('④ 接线:两个风控标记函数把文案函数的产出交给 notifyOperators,notifyOperators 原样拼进站内信正文', () => {
  const src = code('src/lib/risk.ts');
  const leak = regionFrom(src, 'export async function raiseBonusLeakFlag(', 'export async function raiseVoidedRoundCreditFlag(', '奖金兑付后冲正');
  assert.match(leak, /const body = bonusLeakNote\(args\);\s*await notifyOperators\(args\.tenantId, args\.userId, 'bonus_leak', 'HIGH', body\)/,
    'raiseBonusLeakFlag 没把 bonusLeakNote 的产出交给 notifyOperators');
  const voided = regionFrom(src, 'export async function raiseVoidedRoundCreditFlag(', 'export async function raiseNegativeBalanceFlag(', '作废后入账');
  assert.match(voided, /VOIDED_ROUND_CREDIT_FLAG, 'HIGH', voidedRoundCreditNote\(args\),/, 'raiseVoidedRoundCreditFlag 没把 voidedRoundCreditNote 的产出交给 notifyOperators');
  const notify = regionFrom(src, 'async function notifyOperators(', 'export async function markWithdrawalForReview(', '运营通知');
  assert.match(notify, /body: `用户 \$\{who\} 触发「\$\{label\}」。\$\{note\}`/, 'notifyOperators 不再把 note 原样拼进站内信正文');
});
