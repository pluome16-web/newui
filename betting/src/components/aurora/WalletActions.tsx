import Link from 'next/link';
import { ArrowDownOutlined } from '@/components/ui/icons';

// 顶栏行一的资金入口。**只留「存款」**(2026-07-26 用户定)——
// 取款不是高频动作,不值得占常驻位。删按钮前逐个数过它还有哪些门:
// 账户总览的余额卡、个人中心左菜单的余额卡、移动端底部「钱包」Tab,一处都没少。
//
// ⚠️ 这里是 `<Link>` 跳页,不是弹窗。阶段 2 已把存取款做成独立页(`/wallet/deposit`、
// `/wallet/withdraw`),设计文档也是这么写的,但**这个文件当时漏改**,一直还在 `openWallet()`
// 开弹窗 —— 文档说跳页、代码开弹窗,正是「文档变误导」那一类。2026-07-26 顺手接上。
// 弹窗形态现在只剩一个消费者:游戏中余额不足(跳走会打断牌局)。
export function WalletActions() {
  return (
    <Link href="/wallet/deposit" className="au-btn au-btn-sm shrink-0">
      <ArrowDownOutlined /> 存款
    </Link>
  );
}
