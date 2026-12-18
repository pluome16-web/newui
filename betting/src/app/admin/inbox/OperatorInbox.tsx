'use client';
import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, List, Tag } from 'antd';
import { AdminEmpty, AdminPageHeader, useAdminTime } from '@/components/admin';
import { INBOX_CHANGED_EVENT } from '@/lib/adminInboxSpec';

interface Notif { id: string; title: string; body: string; senderType: string; senderLabel: string; createdAt: string; read: boolean }
interface Initial { items: Notif[]; unread: number }

// 「我的通知」:发给**这个账号**的通知(账号安全提醒 · 审批结果 · 风控与支付通道提醒 · 平台通知)。
// 原来是「消息中心」里的「平台通知」页签(2026-09-21 TW3 搬出来,组件只搬不抄):消息中心的准入是
// 发站内信 / 公告的权限,而收这些通知的人不一定有它 —— 页面都进不去,红点也就没有意义。
export function OperatorInbox({ initial }: { initial?: Initial }) {
  const T = useAdminTime();
  const { message } = App.useApp();
  // 首屏由服务端直出(`page.tsx` 调的就是列表接口那个读侧函数),用它播种 —— 首屏那一帧就有内容,挂载时不再拉一次。
  const [items, setItems] = useState<Notif[]>(initial?.items ?? []);
  const [unread, setUnread] = useState(initial?.unread ?? 0);
  const [loading, setLoading] = useState(!initial);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/notifications');
      const json = await res.json();
      if (json.ok) { setItems(json.data.items); setUnread(json.data.unread); }
      else message.error(json.error || '通知加载失败');
    } catch {
      message.error('通知加载失败,请稍后重试');
    } finally {
      setLoading(false);
    }
  }, [message]);
  useEffect(() => { if (!initial) void load(); }, [initial, load]);

  async function read(ids: string[] | 'all') {
    try {
      const res = await fetch('/api/admin/notifications/read', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ids === 'all' ? { all: true } : { ids }),
      });
      const json = await res.json();
      if (!json.ok) { message.error(json.error || '标记已读失败'); return; }
    } catch {
      message.error('标记已读失败,请稍后重试');
      return;
    }
    await load();
    // 通知外壳当场重取一次未读数(头像红点 / 菜单项 / 顶栏那一项),不等下一轮轮询。
    window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
  }

  return (
    <div>
      <AdminPageHeader
        title="我的通知"
        desc="发给你这个账号的通知:账号安全提醒、审批结果、风控与支付通道提醒,以及平台发来的通知。点一条可标为已读。"
      />
      <Card
        title={`最近的通知${unread > 0 ? ` · ${unread} 条未读` : ''}`}
        extra={unread > 0 && <Button size="small" onClick={() => read('all')}>全部已读</Button>}
      >
        <List
          loading={loading}
          locale={{ emptyText: <AdminEmpty text="还没有发给你这个账号的通知。账号被锁、新设备登录、审批结果这类提醒会出现在这里。" /> }}
          dataSource={items}
          renderItem={(n) => (
            <List.Item onClick={() => !n.read && read([n.id])} style={{ cursor: n.read ? 'default' : 'pointer' }}>
              <List.Item.Meta
                title={<span>{!n.read && <Tag color="red">未读</Tag>}{n.title}</span>}
                description={<><div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>{T.cell(n.createdAt)}</>}
              />
            </List.Item>
          )}
        />
      </Card>
    </div>
  );
}
