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
