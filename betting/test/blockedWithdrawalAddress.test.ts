import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeAddress, detectAddressFamily, validateBlockReason,
  BLOCKED_ADDRESS_PLAYER_MESSAGE, BLOCKED_ADDRESS_DUPLICATE_MESSAGE, BLOCK_REASON_MAX,
  BLOCK_AUDIT_ACTION, BLOCK_ATTEMPT_AUDIT_ACTION,
} from '../src/lib/blockedAddressSpec';
import { regionFrom, fnBody } from './sliceAt';
import { blankComments } from './riskEvalSites';
import { purgeCoveredModels } from '../scripts/tenantPurgeScope';
import { repoFiles } from './scanFiles';

// 收款地址黑名单(2026-09-21 T51,PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.2)。
//
// ── 这份文件钉什么 ─────────────────────────────────────────────────────────
// 黑名单的失败形态全是静默的(运营看着地址躺在列表里,玩家照样提得出去),所以按四类各自钉:
//   ① **口径**:规范化 · 网络识别 · 原因校验 · 话术 —— 纯层,喂真实数据形状跑一遍(不 grep 源码,纪律 ②ˣ);
//   ② **规范化只有一份**:写入与比对(提现闸 · 绑定门 · 移除)全走同一个函数;
//   ③ **位置与接线**:黑名单只出现在 `assertWithdrawalLimits` 与 `addAddress` 两处,闸序在冷静期之前;
//   ④ **隔离与权限**:新表的每一条查询带租户条件;后台接口每个方法都是 `settings.manage` + 仅租户侧。
// 「闸接在真实那几条路上」由 `scripts/e2e-withdrawal-address-block.ts` 证明(单测看不见接线,纪律 ②⁗)。

const read = (p: string) => readFileSync(p, 'utf8');
const LIB_WD = 'src/lib/withdrawals.ts';
const LIB_ADDR = 'src/lib/withdrawalAddresses.ts';
const LIB_BLK = 'src/lib/blockedWithdrawalAddresses.ts';
const SPEC = 'src/lib/blockedAddressSpec.ts';
const ROUTE_ADMIN = 'src/app/api/admin/withdrawal-rules/blocked-addresses/route.ts';
const ROUTE_WD = 'src/app/api/wallet/withdraw/route.ts';
const ROUTE_ADDR = 'src/app/api/wallet/addresses/route.ts';

const CHECKSUM = '0x52908400098527886E0F7030069857D2E4169EE7'; // EIP-55 官方测试向量
const TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

// ── ① 口径:规范化 ─────────────────────────────────────────────────────────

test('① EVM 规范化:全小写 / 全大写十六进制 / 首尾空白 / checksum 原样 → 同一个 checksum 形态', () => {
  const lower = CHECKSUM.toLowerCase();
  const upper = '0x' + CHECKSUM.slice(2).toUpperCase();
  for (const v of [CHECKSUM, lower, upper, `  ${lower}  `, `\t${CHECKSUM}\n`]) {
    const n = normalizeAddress('EVM', v);
    assert.ok(n.ok, `「${v}」应当规范化成功`);
    assert.equal(n.ok && n.address, CHECKSUM, `「${v}」没规范化成 checksum 形态 —— 写入与比对会各得各的`);
  }
});

test('① 规范化是幂等的:对已规范化的地址再来一遍得到同一个值(闸内部再规范化一次才安全)', () => {
  const once = normalizeAddress('EVM', CHECKSUM.toLowerCase());
  assert.ok(once.ok);
  const twice = normalizeAddress('EVM', once.ok ? once.address : '');
  assert.deepEqual(twice, once);
  const t1 = normalizeAddress('TRON', TRON);
  assert.deepEqual(normalizeAddress('TRON', t1.ok ? t1.address : ''), t1);
});

test('① 大小写混着写但 checksum 不对 → 拒绝(不会把一个写错的地址当成合法的拉黑)', () => {
  // 翻转第一个字母的大小写:结果仍是「既有大写又有小写」,但已不是这个地址的 EIP-55 形态
  const i = CHECKSUM.slice(2).search(/[a-fA-F]/) + 2;
  const c = CHECKSUM[i];
  const broken = CHECKSUM.slice(0, i) + (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()) + CHECKSUM.slice(i + 1);
  assert.notEqual(broken, CHECKSUM);
  assert.ok(/[A-F]/.test(broken.slice(2)) && /[a-f]/.test(broken.slice(2)), '构造出来的不是混合大小写,这条用例会空转');
  assert.equal(normalizeAddress('EVM', broken).ok, false);
});

test('① Tron 规范化:去空白,大小写有意义(不被小写化)', () => {
  const n = normalizeAddress('TRON', `  ${TRON}  `);
  assert.deepEqual(n, { ok: true, address: TRON });
  assert.equal(normalizeAddress('TRON', TRON.toLowerCase()).ok, false, 'base58 大小写有意义,小写化后校验和不对');
});

test('① 格式不对的消息与旧 `normalizeByFamily` 逐字一致(玩家端 / 既有守卫依赖它们)', () => {
  assert.deepEqual(normalizeAddress('EVM', 'not-an-address'), { ok: false, message: '无效的 EVM 地址' });
  assert.deepEqual(normalizeAddress('TRON', '0x123'), { ok: false, message: '无效的 Tron 地址' });
  assert.deepEqual(normalizeAddress('EVM', ''), { ok: false, message: '无效的 EVM 地址' });
  assert.deepEqual(normalizeAddress('EVM', undefined as unknown as string), { ok: false, message: '无效的 EVM 地址' });
});

test('① 链族不同 = 不同的地址:EVM 的地址喂给 Tron 规范化 / 反过来都不通过', () => {
  assert.equal(normalizeAddress('TRON', CHECKSUM).ok, false);
  assert.equal(normalizeAddress('EVM', TRON).ok, false);
});

// ── ① 口径:网络识别 ───────────────────────────────────────────────────────

test('① 网络由地址格式识别:0x… → EVM,T… → TRON,识别不了 → null(要求手选)', () => {
  assert.equal(detectAddressFamily(CHECKSUM), 'EVM');
  assert.equal(detectAddressFamily(CHECKSUM.toLowerCase()), 'EVM');
  assert.equal(detectAddressFamily(`  ${TRON} `), 'TRON');
  assert.equal(detectAddressFamily('not-an-address'), null);
  assert.equal(detectAddressFamily(''), null);
  assert.equal(detectAddressFamily('0x123'), null, '长度不对的十六进制不是地址');
  assert.equal(detectAddressFamily('T123'), null, '不是合法 base58check 的 T 开头串不是地址');
});

test('① 识别出来的网络 = 规范化一定成功(不会出现识别对、写入时才校验失败的中间态)', () => {
  for (const a of [CHECKSUM, CHECKSUM.toLowerCase(), TRON]) {
    const fam = detectAddressFamily(a);
    assert.ok(fam);
    assert.equal(normalizeAddress(fam, a).ok, true);
  }
});

// ── ① 口径:原因必填 ───────────────────────────────────────────────────────

test('① 原因必填:空 / 纯空白 / 非字符串一律拒绝,合法的去首尾空白', () => {
  for (const bad of ['', '   ', '\n\t ', undefined, null, 123, {}]) {
    assert.equal(validateBlockReason(bad).ok, false, `原因 ${JSON.stringify(bad)} 应当被拒`);
  }
  assert.deepEqual(validateBlockReason('  被盗币地址  '), { ok: true, reason: '被盗币地址' });
});

test('① 原因有长度上限,超长直接拒(不静默截断)', () => {
  assert.equal(validateBlockReason('字'.repeat(BLOCK_REASON_MAX)).ok, true);
  const over = validateBlockReason('字'.repeat(BLOCK_REASON_MAX + 1));
  assert.equal(over.ok, false);
  assert.match(over.ok ? '' : over.message, new RegExp(String(BLOCK_REASON_MAX)));
});

// ── ① 口径:话术与动作名 ───────────────────────────────────────────────────

test('① 玩家话术:不透露「黑名单」、说入口名字「在线客服」、不指方位、不写 markdown 记号', () => {
  assert.equal(BLOCKED_ADDRESS_PLAYER_MESSAGE, '该收款地址暂时无法使用,请联系在线客服');
  assert.doesNotMatch(BLOCKED_ADDRESS_PLAYER_MESSAGE, /黑名单|拉黑|风控/);
  assert.match(BLOCKED_ADDRESS_PLAYER_MESSAGE, /在线客服/);
  assert.doesNotMatch(BLOCKED_ADDRESS_PLAYER_MESSAGE, /右下角|左上角|右上角|左下角|上方|下方|点击/);
  assert.doesNotMatch(BLOCKED_ADDRESS_PLAYER_MESSAGE, /\*\*|`/);
});

test('① 运营话术:重复添加说「已在黑名单」(运营看得懂,这一句才可以说黑名单)', () => {
  assert.match(BLOCKED_ADDRESS_DUPLICATE_MESSAGE, /已在黑名单/);
});

test('① 审计动作名:添加 / 移除 / 被拦截的尝试(`.rejected` 由被拒审计 helper 追加,不重复写)', () => {
  assert.equal(BLOCK_AUDIT_ACTION.add, 'withdrawal.address_block.add');
  assert.equal(BLOCK_AUDIT_ACTION.remove, 'withdrawal.address_block.remove');
  assert.equal(BLOCK_ATTEMPT_AUDIT_ACTION, 'withdrawal.address_block.rejected');
  assert.equal(BLOCK_AUDIT_ACTION.attempt, 'withdrawal.address_block', '`attempt` 不许自己带 .rejected —— writeRejectionAudit 会再追加一次');
});

// ── ② 规范化只有一份 ──────────────────────────────────────────────────────

test('② `normalizeByFamily` 是 `normalizeAddress` 的薄包装,自己没有第二份算法', () => {
  const body = regionFrom(blankComments(read(LIB_ADDR)), 'export function normalizeByFamily', '\n}\n', '规范化只有一份');
  assert.match(body, /normalizeAddress\(family, address\)/, '地址簿的规范化不再走纯层那一个函数 —— 两份算法迟早分叉');
  assert.doesNotMatch(body, /ethers\.getAddress|normalizeTronAddress|isValidTronAddress/, '地址簿里又写了一遍规范化');
});

test('② 黑名单模块每个入口都先过 `normalizeAddress`,自己不写规范化', () => {
  const lib = blankComments(read(LIB_BLK));
  assert.doesNotMatch(lib, /ethers|getAddress|toLowerCase|toUpperCase|normalizeTronAddress/,
    '黑名单模块里自己动手规范化了 —— 规范化只许经 `normalizeAddress`');
  const find = fnBody(lib, 'findBlockedAddress', '查询入口规范化');
  assert.match(find, /normalizeAddress\(args\.family, args\.address\)/, '查询没先规范化 —— 玩家换个大小写就绕过去了');
  assert.ok(find.indexOf('normalizeAddress(') < find.indexOf('findUnique('), '规范化排在了查询之后');
  const add = fnBody(lib, 'addBlockedAddress', '写入入口规范化');
  assert.match(add, /normalizeAddress\(family, args\.address\)/, '写入没规范化 —— 存进去的是运营敲的样子,比对永远比不上');
  assert.ok(add.indexOf('normalizeAddress(') < add.indexOf('createMany('), '写入排在了规范化之前');
  // 规范化了还要**真的把规范化的值写进去 / 拿去查** —— 只断言「调过 normalizeAddress」,
  // 写入时改成存运营敲的原样照样绿(证伪 F3b 抓到的盲区)。
  assert.match(add, /tenantId: args\.tenantId, family, address: n\.address, reason: r\.reason/, '写入存的不是规范化之后的地址');
  assert.match(find, /family: args\.family, address: n\.address \} \}/, '查询用的不是规范化之后的地址');
});

// ── ③ 判定位置 · 闸序 ──────────────────────────────────────────────────────

test('③ 黑名单闸长在 `assertWithdrawalLimits` 里,拦住就抛 `WithdrawalError`(用共享话术)并留被拒审计', () => {
  const body = blankComments(fnBody(read(LIB_WD), 'assertWithdrawalLimits', '黑名单判定位置'));
  assert.match(body, /findBlockedAddress\(\{/, '黑名单没接进提现闸 —— 别处写一道的话,漏接的路径会静默放行');
  // **判定必须直接构成 if 条件、且命中后走审计再抛** —— 只断言 `findBlockedAddress(` 出现过,
  // `if (false && …)` 照样绿(纪律 ②ˣ;2026-09-21 证伪 F1 / F5 当场抓到这个盲区)。
  assert.match(body, /if \(args\.family && args\.address\) \{\s*const blocked = await findBlockedAddress\(\{/,
    '黑名单闸的入口条件被改过 —— 只许是「有链族和地址就查」,前面多一个 false && 之类的短路就等于整道闸没了');
  assert.match(body, /if \(blocked\) \{\s*await auditBlockedWithdrawalAttempt\(\{/,
    '被拦时不是直接留被拒审计 —— 审计被套上了永不成立的条件,运营查不到「谁试图提到黑名单地址」');
  assert.match(body, /throw new WithdrawalError\(BLOCKED_ADDRESS_PLAYER_MESSAGE\)/, '拦住了但没用共享话术');
  assert.match(body, /auditBlockedWithdrawalAttempt\(\{/, '被拦的尝试没留被拒审计 —— 运营查不到「谁试图提到黑名单地址」');
  assert.ok(body.indexOf('auditBlockedWithdrawalAttempt(') < body.indexOf('throw new WithdrawalError(BLOCKED_ADDRESS_PLAYER_MESSAGE)'),
    '审计写在了抛出之后 —— 永远走不到');
  assert.match(body, /tenantId: args\.tenant\.id, family: args\.family, address: args\.address, client: args\.client/,
    '查询没带租户 / 事务 client');
  assert.doesNotMatch(body, /riskFlag|markWithdrawalForReview|markRisk/, '黑名单拒绝落了风控标记 —— PO 选的是只拒绝并写审计');
});

test('③ 闸序:单笔限额 → 黑名单 → 新地址冷静期 → 日限额', () => {
  const body = blankComments(fnBody(read(LIB_WD), 'assertWithdrawalLimits', '闸序'));
  const iPerTx = body.indexOf('perTxLimitVerdict(');
  const iBlock = body.indexOf('findBlockedAddress(');
  const iCool = body.indexOf('addressCooldownVerdict(');
  const iDaily = body.indexOf('dailyLimitVerdict(');
  assert.ok(iPerTx >= 0 && iBlock >= 0 && iCool >= 0 && iDaily >= 0, `四道闸没都找到:${iPerTx}/${iBlock}/${iCool}/${iDaily}`);
  assert.ok(iPerTx < iBlock, '黑名单排到了单笔限额前面 —— 金额本身不合法时应当先说金额');
  assert.ok(iBlock < iCool, '黑名单排到了冷静期后面 —— 「既在黑名单又是全新地址」会先被告知等 24 小时,而且冷静期已把它记进了地址簿');
  assert.ok(iCool < iDaily, '冷静期排到了日限额后面');
});

test('③ 黑名单只在 `assertWithdrawalLimits` 与 `addAddress` 两处判 —— 别处不许有第二份判定', () => {
  const hits = repoFiles(/^src\/.*\.(ts|tsx)$/).filter((f) => f !== LIB_BLK && /\bfindBlockedAddress\(/.test(blankComments(read(f))));
  assert.deepEqual(hits.sort(), [LIB_ADDR, LIB_WD].sort(), `黑名单查询出现在了别处:${hits.join('、')}`);
  const msgUsers = repoFiles(/^src\/.*\.(ts|tsx)$/).filter((f) => f !== SPEC && /\bBLOCKED_ADDRESS_PLAYER_MESSAGE\b/.test(blankComments(read(f))));
  assert.deepEqual(msgUsers.sort(), [LIB_ADDR, LIB_WD].sort(), `玩家话术出现在了别处:${msgUsers.join('、')}`);
  // 两条路由自己不判(路由里的第二份判定 = 两套口径)
  for (const route of [ROUTE_WD, ROUTE_ADDR]) {
    assert.doesNotMatch(blankComments(read(route)), /findBlockedAddress|BlockedAddress|blocked/i, `${route} 里出现了黑名单判定`);
  }
});

test('③ `addAddress` 的绑定门:排在规范化与内部充值地址门之后、写库之前,共用同一句话术', () => {
  const body = blankComments(fnBody(read(LIB_ADDR), 'addAddress', '绑定门'));
  const iNorm = body.indexOf('normalizeByFamily(');
  const iInternal = body.indexOf('internalDepositAddressReason(');
  const iBlock = body.indexOf('findBlockedAddress(');
  const iCreate = body.indexOf('prisma.withdrawalAddress.create(');
  assert.ok(iNorm >= 0 && iInternal >= 0 && iBlock >= 0 && iCreate >= 0, `锚点没找到:${iNorm}/${iInternal}/${iBlock}/${iCreate}`);
  assert.ok(iNorm < iBlock && iInternal < iBlock && iBlock < iCreate, '绑定门的位置不对');
  assert.match(body, /throw new AddressError\(BLOCKED_ADDRESS_PLAYER_MESSAGE\)/, '拦住了但没用共享话术');
  assert.match(body, /if \(await findBlockedAddress\(\{[^}]*\}\)\) \{\s*throw new AddressError\(BLOCKED_ADDRESS_PLAYER_MESSAGE\);/,
    '绑定门的判定没有直接构成 if 条件(`if (false && …)` 之类的短路)—— 绑定黑名单地址会静默放行');
  assert.match(body, /tenantId: args\.tenantId, family: args\.family, address\b/, '绑定门的查询没带租户');
});

test('③ 类型层:`family` / `address` 仍是必填(黑名单闸靠它兜底,不许改回可选)', () => {
  const head = regionFrom(read(LIB_WD), 'export async function assertWithdrawalLimits(args: {', '}): Promise<void> {', '类型层必填');
  assert.match(head, /family: AddressFamily \| null;/);
  assert.match(head, /address: string \| null;/);
  assert.doesNotMatch(head, /family\?:|address\?:/, '`family` / `address` 被改回了可选 —— 缺参 = 静默跳过黑名单与冷静期');
});

// ── ④ 隔离 · 权限 · 留痕 ───────────────────────────────────────────────────

test('④ 新表的每一条查询都带租户条件(写在查询点上)', () => {
  const lib = blankComments(read(LIB_BLK));
  const calls = [...lib.matchAll(/blockedWithdrawalAddress\.(findUnique|findFirst|findMany|createMany|deleteMany)\(/g)];
  assert.ok(calls.length >= 5, `只找到 ${calls.length} 处对新表的调用,扫描面塌了`);
  for (const m of calls) {
    const start = m.index ?? 0;
    // 取这一次调用的参数(到下一处 `;` 或 `)\n` 之前的一小段),必须出现 tenantId
    const seg = lib.slice(start, start + 420);
    assert.match(seg, /tenantId/, `第 ${lib.slice(0, start).split('\n').length} 行的 ${m[1]} 没带租户条件`);
  }
  const list = fnBody(lib, 'listBlockedAddresses', '列表读侧');
  assert.match(list, /operator\.findMany\(\{\s*where: \{ tenantId,/, '操作员展示名的查询没按租户收窄');
});

test('④ 添加:幂等写(`createMany + skipDuplicates`,不用 create 再捕获唯一冲突),审计与写行同一事务', () => {
  const add = blankComments(fnBody(read(LIB_BLK), 'addBlockedAddress', '添加'));
  assert.match(add, /createMany\(\{[\s\S]*?skipDuplicates: true/, '重复添加靠唯一键幂等,不能 create() 再 catch');
  assert.doesNotMatch(add, /blockedWithdrawalAddress\.create\(/, '用了 create() —— 事务内唯一冲突会把整个事务置为 aborted');
  assert.match(add, /created\.count === 0\) throw new BlockedAddressError\(BLOCKED_ADDRESS_DUPLICATE_MESSAGE\)/, '重复添加没给「已在黑名单」的提示');
  assert.match(add, /validateBlockReason\(args\.reason\)/, '服务端没判原因必填');
  assert.match(add, /writeAudit\(\{[\s\S]*?action: BLOCK_AUDIT_ACTION\.add[\s\S]*?\btx,\s*\}\)/, '添加的审计没有和写行同一个事务');
  assert.match(add, /createdById: args\.operatorId/, '没记加黑名单的操作员');
  assert.match(add, /if \(!row\) throw new BlockedAddressError\([^)]*\);\s*await writeAudit\(\{/, '添加的审计不是无条件执行的');
});

test('④ 移除:删行(不是改状态),按租户 + id 删,留审计且与删行同一事务;不走放松审批', () => {
  const rm = blankComments(fnBody(read(LIB_BLK), 'removeBlockedAddress', '移除'));
  assert.match(rm, /deleteMany\(\{ where: \{ id: row\.id, tenantId: args\.tenantId \} \}\)/, '移除没按租户 + id 删');
  assert.match(rm, /writeAudit\(\{[\s\S]*?action: BLOCK_AUDIT_ACTION\.remove[\s\S]*?\btx,\s*\}\)/, '移除的审计没有和删行同一个事务 —— 删了但没留痕');
  assert.doesNotMatch(rm, /requestApproval|submitApproval|approvals|weaken/i, '移除走了审批 —— PO 选的是不走放松审批,只留审计');
  assert.match(rm, /del\.count === 0\) throw new BlockedAddressError\([^)]*\);\s*await writeAudit\(\{/,
    '移除的审计不是无条件执行的(被套了永不成立的条件)—— 删了行却没有痕迹,而这条路没有放松审批,留痕是唯一的控制');
});

test('④ 后台接口:三个方法各自 `settings.manage` + 仅租户侧;租户只信会话,不读请求体', () => {
  const route = blankComments(read(ROUTE_ADMIN));
  const scopes = [...route.matchAll(/adminScope\('settings\.manage', \{ tenantOnly: true \}\)/g)];
  assert.equal(scopes.length, 3, `GET / POST / DELETE 三个方法应各有一次 adminScope,实际 ${scopes.length} 处`);
  for (const m of ['GET', 'POST', 'DELETE']) {
    const body = regionFrom(route, `export async function ${m}(`, '\n}\n', `后台接口 ${m}`);
    assert.match(body, /adminScope\('settings\.manage', \{ tenantOnly: true \}\)/, `${m} 没有权限闸`);
    assert.match(body, /operator\.tenantId!/, `${m} 的租户不是取自会话里的操作员`);
  }
  assert.doesNotMatch(regionFrom(route, 'const addSchema', '});', '请求体 schema'), /tenantId/, '请求体里允许传 tenantId —— 租户来源只许是会话');
  assert.doesNotMatch(route, /isSuper/, '用 isSuper 判平台了 —— 判平台一律是 `tenantId === null`');
});

test('④ 后台页:「提现地址黑名单」独立页首屏服务端直出黑名单,「提现规则」页不再管它(2026-09-22 拆页)', () => {
  const page = blankComments(read('src/app/admin/withdrawal-blacklist/page.tsx'));
  assert.match(page, /listBlockedAddresses\(op\.tenantId \?\? ''\)/, '页面没在服务端取黑名单首屏');
  assert.match(page, /<BlockedAddressesSection initialItems=\{blocked\} \/>/, '页面没渲染黑名单一节 —— 后台点不到');
  const rulesPage = blankComments(read('src/app/admin/withdrawal-rules/page.tsx'));
  assert.doesNotMatch(rulesPage, /listBlockedAddresses|BlockedAddressesSection/, '「提现规则」页不该再管黑名单——已拆到独立页,两处各管一份会漂');
  const form = blankComments(read('src/app/admin/withdrawals/WithdrawalRulesForm.tsx'));
  assert.doesNotMatch(form, /BlockedAddressesSection/, '「提现规则」表单不该再渲染黑名单一节——已拆到独立页');
  const section = blankComments(read('src/app/admin/withdrawals/BlockedAddressesSection.tsx'));
  for (const url of ['/api/admin/withdrawal-rules/blocked-addresses']) {
    assert.ok(section.includes(url), `黑名单一节没接 ${url}`);
  }
  assert.match(section, /method: 'DELETE'/, '没有移除按钮背后的 DELETE');
  assert.match(section, /<Popconfirm/, '移除没有二次确认');
  assert.match(section, /<AdminEmpty text=/, '空态不是 AdminEmpty');
  assert.match(section, /Tooltip key="ok"[\s\S]{0,200}请先填写/, '「加入黑名单」置灰时没说为什么');
  // 服务端口径不在客户端重抄:规范化要 node:crypto,客户端引不动(clientBundleSafety)
  assert.doesNotMatch(section, /blockedAddressSpec|normalizeAddress|detectAddressFamily/, '客户端自己引了规范化 —— 会把 node:crypto 打进浏览器包');
});

test('④ 后台一节的列:每列写 width、取自档位常量,scroll.x = 各列宽之和,列数 ≤ 8', () => {
  const section = blankComments(read('src/app/admin/withdrawals/BlockedAddressesSection.tsx'));
  const cols = regionFrom(section, 'const columns = [', 'const scrollX', '列定义');
  const titles = [...cols.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(titles.length >= 5 && titles.length <= 8, `列数 ${titles.length}:${titles.join('、')}`);
  const widths = [...cols.matchAll(/width: ([A-Za-z_.()0-9]+)/g)].map((m) => m[1]);
  assert.equal(widths.length, titles.length, '有列没写 width');
  for (const w of widths) assert.match(w, /^(COL_TEXT|COL_ADDRESS|COL_NAME|COL\.\w+(\(\d+\))?)$/, `列宽「${w}」不是档位常量`);
  const sumExpr = regionFrom(section, 'const scrollX =', ';', 'scroll.x').replace(/\s+/g, '');
  for (const w of widths) assert.ok(sumExpr.includes(w), `scroll.x 没把 ${w} 算进去`);
  assert.equal(sumExpr.split('+').length, widths.length, 'scroll.x 的项数与列数不等');
});

// ── 连带:E2E 夹具清理 / 过渡断言 ──────────────────────────────────────────

// 2026-09-27:`purge-tenants` 不再手写逐表删除,改走共享删除面(按 DMMF 枚举全部带 tenantId 的模型)。
// 「新表被删到」这半句的上游判据是 `test/tenantPurgeScope.test.ts`(schema 里每个带 tenantId 的模型
// 都必须被覆盖);这里只钉本表确实在那份删除面里,不再断言某一行手写的 deleteMany。
test('连带:`purge-tenants` 删得到新表,TS1 留的过渡类型断言已经换掉', () => {
  const src = blankComments(read('scripts/purge-tenants.ts'));
  assert.ok(purgeCoveredModels().has('BlockedWithdrawalAddress'), '删租户的删除面里没有新表');
  assert.match(src, /await purgeTenants\(ids\b/, 'purge-tenants 没有走共享删除面');
  assert.doesNotMatch(src, /as unknown as\s*\n?\s*Record<'blockedWithdrawalAddress'/, '过渡期的类型断言还在');
});
