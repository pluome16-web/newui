export type AddressFamilyKey = 'EVM' | 'TRON';

export type AddressSubmitIssue =
  | 'missingPin'
  | 'setupPin'
  | 'wrongPin'
  | 'rateLimited'
  | 'invalidAddress'
  | 'duplicateAddress'
  | 'internalAddress'
  | 'generic';

/** 只识别“完整且明显属于另一条链”的输入；模糊/未输完的地址继续交给服务端最终校验。 */
export function visibleAddressFamily(raw: string): AddressFamilyKey | null {
  const value = raw.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(value)) return 'EVM';
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value)) return 'TRON';
  return null;
}

export function classifyAddressSubmitIssue(status: number | undefined, error: string): AddressSubmitIssue {
  if (status === 429) return 'rateLimited';
  if (status === 428) return /账户安全|设置支付密码/.test(error) ? 'setupPin' : 'missingPin';
  if (status === 401) return 'wrongPin';
  if (/已在地址簿|重复/.test(error)) return 'duplicateAddress';
  if (/本站.*充值地址|0\s*号派生地址|未来玩家的充值地址/.test(error)) return 'internalAddress';
  if (/无效的\s*(EVM|Tron)\s*地址|参数错误/.test(error)) return 'invalidAddress';
  return 'generic';
}

// ── 两套外观共用的话与归位 ────────────────────────────────────────────────

export type AddressIssue = { kind: AddressSubmitIssue; text: string };

export const ADDRESS_FAMILIES: { key: AddressFamilyKey; label: string; short: string; hint: string; placeholder: string }[] = [
  { key: 'EVM', label: 'EVM 链', short: 'EVM', hint: '以太坊 / BSC / Polygon 等共用同一个地址', placeholder: '0x…' },
  { key: 'TRON', label: 'Tron 链', short: 'Tron', hint: 'TRC20 · 地址以 T 开头', placeholder: 'T…' },
];
export const familyOfAddress = (family: string) => ADDRESS_FAMILIES.find((f) => f.key === family) ?? ADDRESS_FAMILIES[0];

/** 添加失败的话写在哪:地址框下 / 支付密码下 / 单独一块。一次只有一处有值。`located` = 已在列表里找到重复的那一条。 */
export function addressIssueView(issue: AddressIssue | null, located: boolean): { address?: string; pin?: string; card?: { title: string; description: string } } {
  switch (issue?.kind) {
    case 'invalidAddress': return { address: `${issue.text}，请核对后重试。` };
    case 'duplicateAddress': return { address: `这个地址已经绑定过。${located ? '已为你定位到上方记录。' : '请刷新上方列表确认。'}` };
    case 'missingPin': return { pin: '请输入 6 位支付密码后再保存。' };
    case 'wrongPin': return { pin: '支付密码不正确，已清空，请重新输入。' };
    case 'setupPin': return { card: { title: '还没有支付密码', description: '本站要求先设置支付密码，完成后才能绑定收款地址。' } };
    case 'rateLimited': return { card: { title: '操作暂时受限', description: '尝试次数过多，请稍后再试；修改输入后可重新提交。' } };
    case 'internalAddress': return { card: { title: '不能绑定本站充值地址', description: '转到该地址会被系统当成一笔新充值，可能形成资金循环，因此不能作为你的提现收款地址。' } };
    case 'generic': return { card: { title: '地址保存失败', description: issue.text } };
    default: return {};
  }
}

export const ADDRESS_TEXT = {
  emptyTitle: '还没有绑定任何收款地址。',
  emptyText: '在下方添加一个,提现时就能直接选。',
  warn: '⚠️ 请填对应链的地址,转错链/错址不可追回。',
  /** 后面接服务端给的 `coolingLabel`。 */
  addedCooling: '这个新地址需等待冷静期后才能提现到它 —— ',
} as const;
export const wrongFamilyText = (family: AddressFamilyKey): string => `检测到这是 ${familyOfAddress(family).short} 地址，当前选错链了。`;
export const switchFamilyText = (family: AddressFamilyKey): string => `切到 ${familyOfAddress(family).short} 链`;
/** 接在「支付密码」后面。 */
export const pinHint = (paymentPasswordSet: boolean): string => (paymentPasswordSet ? '' : '(若已设置)');

/**
 * 删除确认的说明。按新定义写(2026-09-20 T53):判据从「绑了多久」换成「有没有成功提到过它」,
 * 所以「重新添加还要重新过冷静期」这句原话只对一半 —— 已经提过的地址删了再加回来仍然直接可用。两种情况分开说。
 */
export function removeNote(whitelistOnly: boolean): string {
  return '删除后这个地址不再出现在提现页。已经用它提现过的地址,删掉再加回来仍可直接提现; 从没提现成功过的地址,删掉后再提现会重新开始计算新地址冷静期。'
    + (whitelistOnly ? ' 本站开启了提现白名单 —— 删掉之后不再绑回来就不能提现到这个地址。' : '');
}

// 这两句旧站有加粗、各写在自己的版面里;字必须与这里一样(`test/addressBookFlow.test.ts` 把两边渲染出来比)。
/** 白名单提示。`cooldownHours` 是租户配的小时数,只用来写这一句;某个地址现在冷不冷静一律看服务端给的整句。 */
export const whitelistNotice = (cooldownHours: number): string =>
  `本站开启了提现地址白名单:只能提现到这里绑定过的地址。${cooldownHours > 0 ? `新地址绑定后需经过 ${cooldownHours} 小时冷静期。` : ''}建议提前绑好,免得要提现时才发现绑不上。`;
export const SETUP_PIN_NOTICE = '添加地址前需要先设置支付密码。 这是本站的提现授权要求，设置完成后再回来绑定。';
