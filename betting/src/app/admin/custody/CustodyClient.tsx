'use client';
import { AdminPageHeader } from '@/components/admin';
import { CustodyForm } from '../config/CustodyForm';

// 资金托管(2026-07-31 批 4 拆页)。从「系统配置」的一个 Tab 提为独立页 ——
// 判据是**动钱的配置不该藏在 Tab 里**:这一页配的是收款 xpub、启用哪些链、
// 出款签名器密钥,配错的后果是收不到钱或钱追不回来,它值一个自己的菜单项。
export function CustodyClient() {
  return (
    <div>
      <AdminPageHeader
        title="资金托管"
        desc="分四块:充值(收款 xpub、开放哪些链、节点)· 提现(出款签名器、国库地址)· 归集(地址清单与怎么跑)· 法币支付(SGPay 通道与牌价)。配错会导致收不到钱或钱追不回来"
      />
      {/* 归集清单**已挪进 `CustodyForm` 的「归集」Tab**(2026-09-01 用户拍板分三个 Tab)。
          原来它接在整页最下面 —— 判据没变(它读的就是这一页配的 xpub 派生出来的地址,
          不该分到别处),只是从「同一页的最下面」变成了「同一页的归集 Tab 里」,
          与归集需要的另外两样(鉴权密钥、国库地址)挨在一起。 */}
      <CustodyForm />
    </div>
  );
}
