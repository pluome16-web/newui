'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  NfggCheckOutlined,
  NfggInboxOutlined,
  NfggMegaphoneOutlined,
  NfggPinOutlined,
  NfggWarningOutlined,
} from '@/components/ui/icons';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { showMobileToast } from '@/components/aurora/MobileFeedback';
import { openSupport } from '@/lib/openSupport';

interface Notif {
  id: string;
  title: string;
  body: string;
  senderType: string;
  senderLabel: string;
  createdAt: string;
  read: boolean;
}
interface Ann {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  createdAt: string;
}

type Tab = 'inbox' | 'ann';
type LoadError = { status: number | 'network'; retryAt: number | null; attempts: number };

const AUTO_RETRY_MS = [1000, 2000, 4000] as const;

const SUB = { color: 'var(--au-sub)' };
const INK = { color: 'var(--au-ink)' };



function Empty({ kind }: { kind: 'inbox' | 'ann' }) {
  const inbox = kind === 'inbox';
  return (
    <>
      <div className="glass flex flex-col items-center gap-2 rounded-3xl px-5 py-11 text-center lg:hidden">
        <span className="grid h-[52px] w-[52px] place-items-center rounded-full text-2xl" style={{ color: 'var(--au-sub)', background: 'var(--au-chip)' }} aria-hidden>
          {inbox ? <NfggInboxOutlined /> : <NfggMegaphoneOutlined />}
        </span>
        <p className="text-[13px] leading-relaxed" style={SUB}>
          {inbox ? <>还没有站内信。<br />提现到账、礼金发放、安全提醒都会发到这里。</> : '暂无公告。'}
        </p>
        {inbox && <Link href="/promotions" className="au-ghost au-btn-sm mt-1">去看看活动</Link>}
      </div>
    </>
  );
}

function errorOf(status: number | 'network', retryAfter: string | null = null, attempts = 0): LoadError {
  const seconds = status === 429 ? Math.max(5, Math.min(60, Number(retryAfter) || 10)) : 0;
  return { status, retryAt: seconds > 0 ? Date.now() + seconds * 1000 : null, attempts };
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function loadJson<T>(url: string): Promise<{ data: T; error?: never } | { data?: never; error: LoadError }> {
  let attempts = 0;
  while (true) {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      const json = await response.json().catch(() => null) as { ok?: boolean; data?: T } | null;
      if (response.ok && json?.ok && json.data !== undefined) return { data: json.data };
      const status = response.ok ? 500 : response.status;
      if (status >= 500 && attempts < AUTO_RETRY_MS.length) {
        await wait(AUTO_RETRY_MS[attempts]);
        attempts++;
        continue;
      }
      return { error: errorOf(status, response.headers.get('retry-after'), attempts) };
    } catch {
      if (attempts < AUTO_RETRY_MS.length) {
        await wait(AUTO_RETRY_MS[attempts]);
        attempts++;
        continue;
      }
      return { error: errorOf('network', null, attempts) };
    }
  }
}

function LoadFailure({
  what, error, onRetry, supportEnabled, preserveContent = false,
}: {
  what: '站内信' | '公告';
  error: LoadError;
  onRetry: () => void;
  supportEnabled: boolean;
  preserveContent?: boolean;
}) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const current = Date.now();
    setNow(current);
    if (!error.retryAt || error.retryAt <= current) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [error.retryAt]);
  const wait = error.retryAt ? Math.max(0, Math.ceil((error.retryAt - (now || Date.now())) / 1000)) : 0;
  const auth = error.status === 401;
  const forbidden = error.status === 403;
  const limited = error.status === 429;
  const otherClientError = typeof error.status === 'number' && error.status >= 400 && error.status < 500 && !auth && !forbidden && !limited;
  const retryable = error.status === 'network' || (typeof error.status === 'number' && error.status >= 500) || limited;
  const intact = what === '站内信' ? '公告' : '站内信';
  const contact = supportEnabled ? '请联系在线客服。' : '请联系站点运营。';
  const description = auth
    ? '登录状态已失效，重新登录后即可继续查看。'
    : forbidden
      ? `这一项当前不对你的账号开放，重复刷新不会改变结果，${contact}`
      : limited
        ? '请求太频繁，' + (wait > 0 ? String(wait) + ' 秒后可以重试。' : '现在可以重试。')
        : otherClientError
          ? `请求没有被服务端接受，重复刷新不会改变结果，${contact}`
          : '网络或服务暂时不稳定；已加载的内容不会被清空。';
  const attempts = error.attempts > 0 ? ` 已自动重试 ${error.attempts} 次，之后不再自动重试。` : '';

  return (
    <>
      <div className={`${preserveContent ? 'flex items-center gap-2.5 px-3 py-2.5 text-left' : 'grid justify-items-center gap-2 px-4 py-4 text-center'} rounded-2xl border border-dashed lg:hidden`} role="alert" style={{ borderColor: 'color-mix(in srgb, var(--au-down) 34%, transparent)', background: 'color-mix(in srgb, var(--au-down) 6%, transparent)' }}>
        <span className="text-xl" style={{ color: 'var(--au-down)' }} aria-hidden><NfggWarningOutlined /></span>
        <div className={preserveContent ? 'min-w-0 flex-1' : 'contents'}>
          <b className="text-[12.5px]">{auth ? '登录已过期' : forbidden ? '没有访问权限' : limited ? '请求太频繁' : otherClientError ? '请求未被接受' : error.status === 'network' ? '网络没连上' : '服务端开了小差'}</b>
          <p className={`${preserveContent ? 'mt-0.5' : 'max-w-[260px]'} text-[11px] leading-[1.65]`} style={SUB}>
            <b>{what}</b>没能加载出来。<b>{intact}不受影响。</b>{description}{attempts}
          </p>
        </div>
        {auth ? (
          <Link href="/login" className="au-ghost au-btn-sm">去登录</Link>
        ) : (forbidden || otherClientError) && supportEnabled ? (
          <button type="button" className="au-ghost au-btn-sm" onClick={openSupport}>联系在线客服</button>
        ) : retryable ? (
          <button type="button" className="au-ghost au-btn-sm" onClick={onRetry} disabled={wait > 0}>
            {wait > 0 ? `${wait} 秒后可重试` : '重试'}
          </button>
        ) : null}
      </div>

      <div className="glass hidden items-start gap-3 rounded-2xl p-4 lg:flex" role="alert" style={{ borderColor: 'color-mix(in srgb, var(--au-down) 42%, transparent)' }}>
        <span className="nfgg-mobile-state-icon shrink-0" data-tone="error" aria-hidden>!</span>
        <div className="min-w-0 flex-1">
          <b className="text-sm">{what}暂时无法显示</b>
          <p className="mt-1 text-xs leading-relaxed" style={SUB}>{description}</p>
        </div>
        {auth ? (
          <Link href="/login" className="au-ghost au-btn-sm shrink-0">去登录</Link>
        ) : forbidden || otherClientError ? null : (
          <button type="button" className="au-ghost au-btn-sm shrink-0" onClick={onRetry} disabled={wait > 0}>
            {wait > 0 ? `${wait}s` : '重试'}
          </button>
        )}
      </div>
    </>
  );
}

function FoldBody({ children }: { children: string }) {
  const foldedRef = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  useLayoutEffect(() => {
    const el = foldedRef.current;
    if (!el) return;
    const sync = () => setOverflowing(el.scrollHeight > el.clientHeight + 1);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children]);

  return (
    <>
      <div className="lg:hidden">
        <p
          ref={foldedRef}
          className="mt-1.5 whitespace-pre-wrap break-words text-[12.5px] leading-[1.7]"
          style={open ? SUB : { ...SUB, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 4, overflow: 'hidden' }}
        >{children}</p>
        {(overflowing || open) && (
          <button type="button" className="mt-1.5 text-xs font-bold" style={{ color: 'var(--au-tag)' }} onClick={() => setOpen((value) => !value)}>
            {open ? '收起' : '展开全文'}
          </button>
        )}
      </div>
    </>
  );
}

export function NotificationsClient({ supportEnabled = false }: { supportEnabled?: boolean }) {
  const [tab, setTab] = useState<Tab>('inbox');
  const [items, setItems] = useState<Notif[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [anns, setAnns] = useState<Ann[] | null>(null);
  const [inboxError, setInboxError] = useState<LoadError | null>(null);
  const [annError, setAnnError] = useState<LoadError | null>(null);
  const [busy, setBusy] = useState(false);

  const loadInbox = useCallback(async () => {
    const result = await loadJson<{ items: Notif[]; unread: number }>('/api/notifications');
    if (result.error) {
      setInboxError(result.error);
      return;
    }
    setItems(result.data.items);
    setUnread(result.data.unread);
    setInboxError(null);
  }, []);

  const loadAnnouncements = useCallback(async () => {
    const result = await loadJson<{ announcements: Ann[] }>('/api/announcements');
    if (result.error) {
      setAnnError(result.error);
      return;
    }
    setAnns(result.data.announcements);
    setAnnError(null);
  }, []);

  const load = useCallback(async () => {
    await Promise.allSettled([loadInbox(), loadAnnouncements()]);
  }, [loadAnnouncements, loadInbox]);

  useEffect(() => { load(); }, [load]);

  async function markRead(ids: string[] | 'all') {
    setBusy(true);
    try {
      const response = await fetch('/api/notifications', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ids === 'all' ? { all: true } : { ids }),
      });
      const json = await response.json().catch(() => null) as { ok?: boolean; error?: string; data?: { unread?: number } } | null;
      if (!response.ok || !json?.ok) throw new Error(json?.error || '标记已读失败');
      // POST 已经成功时先把当前画面同步成已读。随后 GET 若恰好失败，玩家仍会看到
      // 「已读 + 刷新失败窄条」，不会一边弹成功、一边卡片仍挂着未读圆点。
      setItems((current) => current?.map((item) => (
        ids === 'all' || ids.includes(item.id) ? { ...item, read: true } : item
      )) ?? current);
      if (typeof json.data?.unread === 'number') setUnread(json.data.unread);
      // 顶栏铃铛监听这个事件刷新未读数
      window.dispatchEvent(new Event('notifications:changed'));
      showMobileToast({ tone: 'success', title: ids === 'all' ? '全部消息已读' : '已标记为已读' });
      await loadInbox();
    } catch (error) {
      showMobileToast({ tone: 'error', title: '没有标记成功', message: error instanceof Error ? error.message : '请稍后再试' });
    } finally {
      setBusy(false);
    }
  }

  const loading = tab === 'inbox' ? items === null && !inboxError : anns === null && !annError;
  const currentError = tab === 'inbox' ? inboxError : annError;
  const hasCachedContent = tab === 'inbox' ? items !== null : anns !== null;
  const retryCurrent = tab === 'inbox' ? loadInbox : loadAnnouncements;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-[7px] lg:hidden" aria-label="消息分类">
        <button onClick={() => setTab('inbox')} className="au-seg flex h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-bold" data-active={tab === 'inbox'} aria-pressed={tab === 'inbox'}>
          <NfggInboxOutlined className="h-3.5 w-3.5" />站内信
          {unread > 0 && <span className="grid min-w-[17px] place-items-center rounded-full px-1 text-[10px] font-extrabold text-white" style={{ height: 17, background: tab === 'inbox' ? 'color-mix(in srgb, var(--au-onacc) 28%, transparent)' : 'var(--au-down)' }}>{unread > 99 ? '99+' : unread}</span>}
        </button>
        <button onClick={() => setTab('ann')} className="au-seg flex h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-bold" data-active={tab === 'ann'} aria-pressed={tab === 'ann'}>
          <NfggMegaphoneOutlined className="h-3.5 w-3.5" />公告
        </button>
        {tab === 'inbox' && unread > 0 && (
          <button onClick={() => markRead('all')} disabled={busy} className="au-ghost au-btn-sm ml-auto flex shrink-0 items-center gap-1">
            <NfggCheckOutlined className="h-3 w-3" />{busy ? '处理中…' : '全部已读'}
          </button>
        )}
      </div>


      {currentError && (
        <LoadFailure
          what={tab === 'inbox' ? '站内信' : '公告'}
          error={currentError}
          onRetry={retryCurrent}
          supportEnabled={supportEnabled}
          preserveContent={hasCachedContent}
        />
      )}

      {(!currentError || hasCachedContent) && (
        <div className="lg:hidden">
          {loading ? (
            <div className="space-y-2.5">
              {[0, 1, 2].map((i) => <div key={i} className="au-skel h-[104px] rounded-2xl lg:h-24 lg:rounded-3xl" />)}
            </div>
          ) : tab === 'inbox' ? (
            (items ?? []).length === 0 ? <Empty kind="inbox" /> : (
              <div className="space-y-2.5">
                {(items ?? []).map((n) => <InboxCard key={n.id} n={n} busy={busy} onRead={() => markRead([n.id])} />)}
                <div className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-[11px] leading-relaxed lg:hidden" style={{ color: 'var(--au-sub)', background: 'color-mix(in srgb, var(--au-acc-from) 9%, transparent)', border: '1px solid color-mix(in srgb, var(--au-acc-from) 24%, transparent)' }}>
                  <NfggWarningOutlined className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>时间一律是<b style={INK}>站点时区</b>，不跟手机本地时区走；玩家和客服看到的是同一个时间。</span>
                </div>
              </div>
            )
          ) : (
            (anns ?? []).length === 0 ? <Empty kind="ann" /> : (
              <div className="space-y-2.5">
                {(anns ?? []).map((a) => <AnnCard key={a.id} a={a} />)}
              </div>
            )
          )}
        </div>
      )}

      {/* ════ 电脑端(≥1024px):原型 NFGG-PC-通知中心 —— 左 340 列表(站内信 / 公告切换 · 未读数 · 全部已读)+ 右详情 ════
          数据、已读动作、失败信号全用上面同一份 state(items / anns / unread / markRead);只换版面。
          手机那份卡片流(上面)在电脑端整块 `lg:hidden`。原型详情里的 CTA 按钮没有数据来源,不做。 */}
      <PcMessages
        tab={tab}
        setTab={setTab}
        items={items}
        anns={anns}
        unread={unread}
        busy={busy}
        loading={loading}
        failed={!!currentError && !hasCachedContent}
        onRead={(id) => markRead([id])}
        onReadAll={() => markRead('all')}
      />
    </div>
  );
}

function PcMessages({
  tab, setTab, items, anns, unread, busy, loading, failed, onRead, onReadAll,
}: {
  tab: Tab; setTab: (t: Tab) => void; items: Notif[] | null; anns: Ann[] | null; unread: number; busy: boolean;
  loading: boolean; failed: boolean; onRead: (id: string) => void; onReadAll: () => void;
}) {
  const t = useSiteTime();
  const [sel, setSel] = useState<string | null>(null);
  // 置顶公告排在最前(原型 `sort(pin)`);稳定排序,其余保持接口给的顺序。
  const rows: { id: string; title: string; body: string; createdAt: string; unread: boolean; pinned: boolean; src: string }[] = tab === 'inbox'
    ? (items ?? []).map((n) => ({ id: n.id, title: n.title, body: n.body, createdAt: n.createdAt, unread: !n.read, pinned: false, src: n.senderType === 'PLATFORM' ? '平台' : n.senderLabel }))
    : [...(anns ?? [])].sort((a, b) => Number(b.pinned) - Number(a.pinned))
      .map((a) => ({ id: a.id, title: a.title, body: a.body, createdAt: a.createdAt, unread: false, pinned: a.pinned, src: '公告' }));
  const cur = rows.find((r) => r.id === sel) ?? rows[0] ?? null;
  // 小图标照原型用 emoji(PO 2026-09-23 拍板电脑端小图标照原型):站内信 ✉️ · 公告 📢。
  // 原型按消息主题换图(⬆️ / 🎁 / 👑 …),而站内信没有「主题」字段,按标题猜就是新造口径 —— 所以只按分类给。
  const ic = tab === 'inbox' ? '✉️' : '📢';

  function switchTab(next: Tab) { setTab(next); setSel(null); }

  return (
    <div className="pc-msgwrap hidden lg:grid">
      <div className="pc-mem-card pc-mlist">
        <div className="pc-mlist-h">
          <div className="pc-mem-segs" role="tablist" aria-label="消息分类">
            <button type="button" role="tab" aria-selected={tab === 'inbox'} data-on={tab === 'inbox'} onClick={() => switchTab('inbox')}>
              站内信{unread > 0 && <span className="pc-unread">{unread > 99 ? '99+' : unread}</span>}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'ann'} data-on={tab === 'ann'} onClick={() => switchTab('ann')}>公告</button>
          </div>
          {tab === 'inbox' && unread > 0 && (
            <button type="button" onClick={onReadAll} disabled={busy}>{busy ? '处理中…' : '全部已读'}</button>
          )}
        </div>
        {loading ? (
          <div className="space-y-2 p-1.5"><div className="pc-mem-skel h-14" /><div className="pc-mem-skel h-14" /><div className="pc-mem-skel h-14" /></div>
        ) : failed ? (
          <div className="pc-mem-empty"><span className="pc-eg">⚠️</span>{tab === 'inbox' ? '站内信' : '公告'}暂时无法显示</div>
        ) : rows.length === 0 ? (
          <div className="pc-mem-empty"><span className="pc-eg">📭</span>{tab === 'inbox' ? '暂无站内信' : '暂无公告'}</div>
        ) : (
          rows.map((r) => (
            <button type="button" key={r.id} className="pc-mi2" data-on={cur?.id === r.id} data-read={!r.unread}
              onClick={() => { setSel(r.id); if (r.unread && !busy) onRead(r.id); }}>
              <span className="pc-ic" aria-hidden>{ic}{r.unread && <i />}</span>
              <span className="pc-bd2">
                <b>{r.pinned && <span className="pc-pin">置顶</span>}<span className="pc-t">{r.title}</span><span className="pc-src">{r.src}</span></b>
                <p>{r.body}</p>
                <small>{t.short(r.createdAt)}{r.unread ? ' · 未读 · 点击标记为已读' : ''}</small>
              </span>
            </button>
          ))
        )}
      </div>

      <div className="pc-mem-card pc-mdet">
        {cur ? (
          <>
            <div className="pc-mdet-h">
              <span className="pc-ic" aria-hidden>{ic}</span>
              <div className="min-w-0"><h2>{cur.title}</h2><small>{cur.src} · {t.dateTime(cur.createdAt)}</small></div>
              {tab === 'inbox'
                ? <span className="pc-mem-st" data-tone={cur.unread ? 'bad' : 'mut'}>{cur.unread ? '未读' : '已读'}</span>
                : cur.pinned ? <span className="pc-mem-st" data-tone="wait">置顶</span> : null}
            </div>
            <div className="pc-mdet-body">{cur.body}</div>
          </>
        ) : (
          <div className="pc-mem-empty"><span className="pc-eg">💬</span>{loading ? '加载中…' : '选择一条消息查看'}</div>
        )}
      </div>
    </div>
  );
}

// 手机按原型把卡片保持为可选中文字的 article，只让明确的按钮执行已读。
// 电脑端不再渲染这些卡片(2026-09-23 PC 原型):列表 + 详情由 `PcMessages` 负责,点列表项即标为已读(与旧的整卡点击同一个动作)。
function InboxCard({ n, busy, onRead }: { n: Notif; busy: boolean; onRead: () => void }) {
  const t = useSiteTime();
  return (
    <>
      <article
        className="glass relative overflow-hidden rounded-2xl px-[13px] py-3 lg:hidden"
        data-nfgg-unread={!n.read}
        style={{ opacity: n.read ? 0.72 : 1, paddingLeft: n.read ? 13 : 15 }}
      >
        {!n.read && <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: 'linear-gradient(180deg,var(--au-acc-from),var(--au-acc-to))' }} aria-hidden />}
        <div className="flex items-start gap-2.5">
          <h3 className="min-w-0 flex-1 text-sm font-extrabold leading-[1.35]" style={INK}>
            {!n.read && <span aria-label="未读" className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: 'var(--au-down)' }} />}
            {n.title}
          </h3>
          <span className="shrink-0 pt-0.5 font-mono text-[10.5px] tabular-nums" style={SUB}>{t.dateTime(n.createdAt)}</span>
        </div>
        <FoldBody>{n.body}</FoldBody>
        <div className="mt-2 flex items-center gap-2">
          <span className="flex min-w-0 items-center gap-1 text-[10.5px]" style={SUB}>来自
            <span className="rounded-lg px-2 py-0.5 text-[9.5px] font-extrabold" style={n.senderType === 'PLATFORM'
              ? { color: 'var(--au-tag)', background: 'color-mix(in srgb, var(--au-acc-from) 14%, transparent)' }
              : { color: 'var(--au-sub)', background: 'var(--au-chip)' }}>
              {n.senderType === 'PLATFORM' ? '平台' : n.senderLabel}
            </span>
          </span>
          {!n.read && (
            <button type="button" onClick={onRead} disabled={busy} className="ml-auto flex h-7 shrink-0 items-center gap-1 rounded-full px-3 text-[11.5px] font-bold" style={{ color: 'var(--au-tag)', background: 'color-mix(in srgb,var(--au-acc-from) 11%,transparent)', border: '1px solid color-mix(in srgb,var(--au-acc-from) 30%,transparent)' }}>
              <NfggCheckOutlined className="h-3 w-3" />{busy ? '处理中…' : '标为已读'}
            </button>
          )}
        </div>
      </article>
    </>
  );
}

function AnnCard({ a }: { a: Ann }) {
  const t = useSiteTime();
  return (
    <>
      <article className="glass rounded-2xl px-[13px] py-3 lg:hidden">
        <div className="flex items-start gap-2.5">
          <h3 className="min-w-0 flex-1 text-sm font-extrabold leading-[1.35]" style={INK}>{a.title}</h3>
          <span className="shrink-0 pt-0.5 font-mono text-[10.5px] tabular-nums" style={SUB}>{t.dateTime(a.createdAt)}</span>
        </div>
        {a.pinned && <span className="mt-1.5 inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[9.5px] font-extrabold" style={{ background: 'color-mix(in srgb,var(--au-gold) 18%,transparent)', color: 'var(--au-gold)' }}><NfggPinOutlined className="h-2.5 w-2.5" />置顶</span>}
        <FoldBody>{a.body}</FoldBody>
      </article>
    </>
  );
}
