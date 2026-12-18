'use client';
import { useCallback, useEffect, useState } from 'react';
import type { SavedAddr } from './fields';

// 收款地址簿的**唯一数据出入口**。提现表单里的地址选择器与独立的「收款地址」页
// 都用这个 hook —— 加/删/列的调用只有一处,不会出现"页面上删了、弹窗里还在"。
export function useAddressBook() {
  const [addresses, setAddresses] = useState<SavedAddr[]>([]);
  const [loading, setLoading] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/wallet/addresses', { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setAddresses(json.data.addresses ?? []);
      setReloadError(null);
    } catch {
      // 刷新失败时保留上一批，但必须给玩家信号；否则旧列表会伪装成“刚刷新成功”。
      setReloadError('收款地址暂时无法刷新，已保留上次看到的内容。');
    }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  /** 返回新增地址(成功)或错误文案(失败)—— 调用方决定怎么展示。 */
  const add = useCallback(async (input: { family: string; address: string; label?: string; paymentPassword?: string }): Promise<{ ok: true; address: string } | { ok: false; error: string; status?: number }> => {
    try {
      const res = await fetch('/api/wallet/addresses', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      const json = await res.json();
      if (!json.ok) return { ok: false, error: json.error || '添加失败', status: res.status };
      await reload();
      return { ok: true, address: json.data.address?.address ?? input.address };
    } catch {
      return { ok: false, error: '网络异常，请检查网络后重试' };
    }
  }, [reload]);

  // **失败原因要交回去**(2026-08-30)。原来是 `catch { /* ignore */ }` + 不看响应 ——
  // 删除加了支付密码闸之后,那种写法的表现是「点了删除,什么都没发生,也没有任何提示」。
  const remove = useCallback(async (id: string, paymentPassword?: string): Promise<{ ok: true } | { ok: false; error: string; needPin?: boolean; status?: number }> => {
    try {
      const res = await fetch('/api/wallet/addresses', {
        method: 'DELETE', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, ...(paymentPassword ? { paymentPassword } : {}) }),
      });
      const j = await res.json().catch(() => null);
      if (!j?.ok) return { ok: false, error: j?.error || '删除失败', needPin: res.status === 428, status: res.status };
      await reload();
      return { ok: true };
    } catch {
      return { ok: false, error: '网络异常,请重试' };
    }
  }, [reload]);

  return { addresses, loading, reloadError, reload, add, remove };
}
