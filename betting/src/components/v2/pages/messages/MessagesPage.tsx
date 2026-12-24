'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { senderText, withRead } from '@/app/(member)/notifications/inboxView';
import { v2Announcements, v2MarkRead, v2Notifications, type V2Announcement, type V2Notifications } from '@/lib/v2/api';
import type { V2LoadPage } from '@/lib/v2/loader';
import { useV2Surfaces } from '../../common/V2Surfaces';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Card, V2Empty, V2Failed, V2Filters, V2Loading, useV2Confirm } from '../../common/V2Kit';
import { useV2List } from '../../common/useV2Data';
import { V2_UNREAD_EVENT, type V2UnreadDetail } from '../../shell/PcFrame';

type Mail = V2Notifications['items'][number];
type Tab = 'inbox' | 'notices';

/**
 * 消息与公告(T03)。与旧站消息页同两个接口、同一份显示口径(`(member)/notifications/inboxView`);正文是纯文本,照原样换行。
 * 页签写在地址里(`?tab=notices`),所以首页「消息」「公告」两个入口各落到自己的页签。公告没有已读。
 */
export function MessagesPage() {
  const tab: Tab = useSearchParams()?.get('tab') === 'notices' ? 'notices' : 'inbox';
  const { member, notice } = useV2Surfaces();
  const confirm = useV2Confirm();
  const [unread, setUnread] = useState(0);
  const [read, setRead] = useState<readonly string[]>([]); // 本页标过的:重取没回来、或回来的是旧的,都仍显示已读
  const [busy, setBusy] = useState(false);
  const marking = useRef(false); // 连点只发一次(`busy` 要等下一次渲染才禁用按钮)
  const seq = useRef(0); // 未读数只认最后一次请求的答案(取列表与标已读都会给)

  const loadInbox = useCallback<V2LoadPage<Mail, never>>(async () => {
    const mine = ++seq.current;
    const r = await v2Notifications();
    if (!r.ok) return r;
    if (mine === seq.current) setUnread(r.data.unread);
    return { ok: true, data: { items: r.data.items, next: null } };
  }, []);
  const loadNotices = useCallback<V2LoadPage<V2Announcement, never>>(async () => {
    const r = await v2Announcements();
    return r.ok ? { ok: true, data: { items: r.data.announcements, next: null } } : r;
  }, []);
  const inbox = useV2List(loadInbox);
  const notices = useV2List(loadNotices);
  const mails = useMemo(() => withRead(inbox.items, read), [inbox.items, read]);

  async function markRead(what: string | 'all') {
    if (marking.current) return;
    marking.current = true;
    setBusy(true);
    const shown = what === 'all' ? mails.map((m) => m.id) : [what];
    const r = await v2MarkRead(what);
    marking.current = false;
    setBusy(false);
    if (!r.ok) { notice(`没有标记成功:${r.message}`); return; }
    seq.current += 1;
    setUnread(r.data.unread);
    setRead((old) => [...old, ...shown]);
    if (member) window.dispatchEvent(new CustomEvent<V2UnreadDetail>(V2_UNREAD_EVENT, { detail: { username: member.username, unread: r.data.unread } })); // 宽屏侧栏跟着变
    notice(what === 'all' ? '全部消息已读' : '已标记为已读');
    inbox.refresh();
  }

  const list = tab === 'inbox' ? inbox : notices;
  return (
    <V2Subpage title="消息">
      <div className="v2s-msg-bar">
        <V2Filters<Tab> label="消息分类" value={tab}
          items={[{ v: 'inbox', l: unread > 0 ? `消息 ${unread > 99 ? '99+' : unread}` : '消息' }, { v: 'notices', l: '公告' }]}
          onChange={(v) => window.history.replaceState(null, '', v === 'notices' ? '?tab=notices' : window.location.pathname)} />
        {tab === 'inbox' && unread > 0 ? (
          <button type="button" className="v2s-link" disabled={busy}
            onClick={() => confirm({ title: '全部已读', body: `把 ${unread} 条未读消息都标为已读?`, confirmText: '全部已读', onConfirm: () => { void markRead('all'); } })}>
            {busy ? '处理中…' : '全部已读'}
          </button>
        ) : null}
      </div>
      <V2Card>
        {list.phase === 'loading' ? <V2Loading />
          : list.phase === 'failed' ? <V2Failed error={list.error} onRetry={list.retry} />
            : list.items.length === 0 ? (tab === 'inbox'
              ? <V2Empty title="还没有站内信" text="提现到账、礼金发放、安全提醒都会发到这里。" />
              : <V2Empty title="暂无公告" text="本站发布的公告会显示在这里。" />
            ) : (
              <ul className="v2s-msgs">
                {tab === 'inbox'
                  ? mails.map((m) => <MailRow key={m.id} m={m} busy={busy} onRead={() => { void markRead(m.id); }} />)
                  : notices.items.map((a) => <NoticeRow key={a.id} a={a} />)}
              </ul>
            )}
      </V2Card>
    </V2Subpage>
  );
}

function MailRow({ m, busy, onRead }: { m: Mail; busy: boolean; onRead: () => void }) {
  const t = useSiteTime();
  return (
    <li className="v2s-msg" data-id={m.id} data-unread={!m.read || undefined}>
      <b>{m.read ? null : <i role="img" aria-label="未读" />}{m.title}</b>
      <time>{t.dateTime(m.createdAt)}</time>
      <p>{m.body}</p>
      <span>来自 {senderText(m)}</span>
      {m.read ? null : <button type="button" className="v2s-link" disabled={busy} onClick={onRead}>标为已读</button>}
    </li>
  );
}

function NoticeRow({ a }: { a: V2Announcement }) {
  const t = useSiteTime();
  return (
    <li className="v2s-msg" data-id={a.id}>
      <b>{a.pinned ? <em>置顶</em> : null}{a.title}</b>
      <time>{t.dateTime(a.createdAt)}</time>
      <p>{a.body}</p>
    </li>
  );
}
