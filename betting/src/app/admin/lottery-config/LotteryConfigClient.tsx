'use client';
import { useCallback, useEffect, useState } from 'react';
import { App, Tabs } from 'antd';
import { AdminPageHeader } from '@/components/admin';
import type { Config } from '../lottery/LotteryShared';
import { OddsTab, SettingsTab } from './LotteryConfigTabs';
import { RulesTab } from './RulesTab';

// 六合彩配置(2026-07-31 批 4 拆页)。与「开奖管理」分开的理由是**使用频率差一个数量级**:
// 彩种开关、赔率模板、单注限额是上线时配一次的东西,而建期/录号是每天的运维。
// 两者原来是同一页的 6 个 Tab,运营每天进来都要先滑过一堆不会动的配置。
//
// **Tab 组件本身没有复制**:(2026-09-11 战役「六合彩修复」T14)两个 Tab 只有本页在用,
// 已从 `lottery/LotteryClient.tsx` 搬进同目录的 `LotteryConfigTabs.tsx`;
// 赔率编辑器与「期次管理」的本期赔率共用,留在 `../lottery/OddsEditor` 一份 ——
// 复制一份的话,赔率编辑器以后改一次要改两处,必然漂移。
export function LotteryConfigClient({ canManage }: { canManage: boolean }) {
  const { message } = App.useApp();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // 只要配置(T09):原来与期次页同一个请求,每次打开配置页都白拉 100 期并实时聚合注单。
      const j = await fetch('/api/admin/lottery?view=config').then((r) => r.json());
      if (!j.ok) throw new Error(j.error);
      setCfg(j.data.config);
    } catch (e) { message.error(e instanceof Error ? e.message : '加载失败'); }
    finally { setLoading(false); }
  }, [message]);
  useEffect(() => { void load(); }, [load]);

  return (
    <div>
      <AdminPageHeader
        title="六合彩配置"
        desc="彩种开关、默认赔率模板、每玩法单注限额与给玩家看的玩法规则。日常的建期在「期次管理」页,录号与审核在「开奖管理」页。"
      />
      <Tabs
        items={[
          { key: 'settings', label: '彩种与限额', children: <SettingsTab cfg={cfg} canManage={canManage} reload={load} /> },
          { key: 'odds', label: '默认赔率模板', children: <OddsTab cfg={cfg} canManage={canManage} reload={load} /> },
          // 玩法规则(T16)自己取数:原文另存一张表,不跟着配置一起读(PRD §3.2.2)
          { key: 'rules', label: '玩法规则', children: <RulesTab canManage={canManage} /> },
        ]}
      />
      {loading && !cfg && <div style={{ padding: 24 }}>加载中…</div>}
    </div>
  );
}
