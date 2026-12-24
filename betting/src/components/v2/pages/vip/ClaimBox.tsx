'use client';

import type { ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { V2Button } from '../../common/V2Kit';
import type { useV2Claim } from './useV2Claim';

/** 领取卡的上半截:可领金额 + 按钮 + 按钮说明 + 领取结果(T05,返水与佣金共用)。处理中按钮一直禁用。 */
export function ClaimBox({ label, amount, can, button, hint, claim }: {
  label: string; amount: string; can: boolean; button: string; hint?: ReactNode;
  claim: Pick<ReturnType<typeof useV2Claim>, 'busy' | 'claim' | 'look' | 'note' | 'needsLook' | 'expired'>;
}) {
  const router = useRouter();
  const here = usePathname();
  return (
    <>
      <div className="v2s-claim">
        <div><span>{label}</span><strong>{amount}</strong></div>
        <V2Button busy={claim.busy} disabled={!can} onClick={claim.claim}>{claim.busy ? '领取中…' : button}</V2Button>
        {hint ? <p>{hint}</p> : null}
      </div>
      {claim.note ? (
        <div className="v2s-claim-note" data-tone={claim.note.tone} role={claim.note.tone === 'bad' ? 'alert' : 'status'}>
          <p>{claim.note.text}</p>
          {claim.needsLook ? <button type="button" className="v2s-link" disabled={claim.busy} onClick={claim.look}>重新查看</button> : null}
          {claim.expired ? <button type="button" className="v2s-link" onClick={() => router.push(v2LoginHref(here))}>去登录</button> : null}
        </div>
      ) : null}
    </>
  );
}
