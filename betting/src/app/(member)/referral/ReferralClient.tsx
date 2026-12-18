'use client';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Alert } from '@/components/ui/Alert';
import { copyText } from '@/components/ui/clipboard';
import { TeamOutlined } from '@/components/ui/icons';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { formatUsd, formatUsdCents } from '@/lib/money';
import { EXAMPLE_TURNOVER_CENTS, referralRateExample } from '@/lib/referralRateDisplaySpec';
import type { RateLine } from '@/lib/referralRateDisplaySpec';
// 接口形状抽进 `referralView` —— 手机那一版也读它。两份 interface 的形态是
// 「接口加了个字段,只有一端读得到」,而 typecheck 不会响(见那个文件的头注释)。
import type { ReferralView } from './referralView';
import { ReferralMobile } from './ReferralMobile';

// ── 电脑端(≥1024)按 NFGG PC 原型「推广分销」重排(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 15 条)──
// 4 格统计 · 推广链接 + 二维码 · 分层比例 · 里程碑 · 邀请记录(层级 · 无佣金列)· 佣金明细。
// 数据、领取、翻页全部沿用本文件原来那一套(同一个 `data`、同一个 `claim` / `loadMore`),只换排版;
// 样式在 `src/styles/pc/account.css`(`pc-ac-*`,整份包在 min-width:1024 里)。手机那一版是 `ReferralMobile`,不受影响。

const SUB = { color: 'var(--au-sub)' };
const INK = { color: 'var(--au-ink)' };

/** 原型 `.card`:标题行(h3)+ 右侧小字说明。 */
function Card({ title, extra, children }: { title: string; extra?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="pc-ac-card">
      <h3>{title}{extra && <small>{extra}</small>}</h3>
      {children}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="pc-ac-empty2">{text}</p>;
}

/** 「加载更多」。真按钮 —— 本页没有自动续页,翻到哪由玩家决定。 */
function MoreButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={busy} className="pc-ac-ghostbtn pc-ac-sm">
      {busy ? '加载中…' : '加载更多'}
    </button>
  );
}

/** 原型那颗「复制」:描边小按钮,复制失败要说出来(与全站 CopyButton 同一条口径)。 */
function PcCopy({ value }: { value: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <button
      type="button"
      className="pc-ac-ghostbtn"
      onClick={async () => {
        const ok = await copyText(value);
        setState(ok ? 'copied' : 'failed');
        setTimeout(() => setState('idle'), ok ? 1500 : 2500);
      }}
    >
      {state === 'copied' ? '已复制' : state === 'failed' ? '请手动复制' : '复制'}
    </button>
  );
}

/** 每一级是谁。比例卡上方的层级切换用,层数最多三级(`MAX_REFERRAL_LEVELS`)。 */
const LEVEL_WHO = ['你邀请的好友', '好友邀请的人', '再往下一层'];

/**
 * 比例格名字前的 emoji,照原型那一组(PO 2026-09-23 定电脑端小图标照原型用 emoji)。按分类的稳定 key 取,
 * 名字仍是真实的分类名;原型没画过的分类给 🎮,单独设定的场馆一律 🎰(原型 PG 那一格)。
 */
const RATE_EMOJI: Record<string, string> = {
  live: '🃏', egame: '🎰', sports: '⚽', boardcard: '🀄', fishing: '🐟', lottery: '🎯', inhouse: '🚀', cryptoindex: '📈',
};

/** 比例格的一格:名字 + 当前选中那一级的比例。单独设定的场馆按原型在名字后标「单独设定」。 */
function RateRow({ row, level, venue = false }: { row: RateLine; level: number; venue?: boolean }) {
  return (
    <div>
      <span>{venue ? '🎰' : (RATE_EMOJI[row.key] ?? '🎮')} {row.label}{venue ? '（单独设定）' : ''}</span>
      <b>{row.levels[level] ?? '—'}</b>
    </div>
  );
}

/**
 * 佣金比例卡的正文:**每个游戏分类各占一格、写自己在所选层级的比例**,单独设定过的场馆跟在后面,最后一行说明 + 算例。
 *
 * ⚠️ 勘误(2026-09-17 当日,PO 指出):第一版把分类比例聚合成「默认一组(三个大数字)+ 比例不同的例外」。
 * **各分类的比例在后台本来就可以各配各的**,当时全一样只是恰好配成了一样 —— 聚合会把
 * 「大多数分类的比例」说成「你的比例」。**不许再合并同值的分类,也不许挑一组「默认」**
 * (`test/referralDailyWiring.test.ts` ⑳′ 钉着)。
 * 电脑端原型把「各级」从表格列改成了顶上的层级切换(一次看一级),每个分类仍然各占一格。
 */
function RateTable({ categories, venues, boostActive }: { categories: RateLine[]; venues: RateLine[]; boostActive: boolean }) {
  const n = Math.min(3, Math.max(1, ...categories.map((c) => c.levels.length), ...venues.map((v) => v.levels.length)));
  const example = referralRateExample(categories);
  const [level, setLevel] = useState(0);
  return (
    <>
      <div className="pc-ac-segs" style={{ marginBottom: 10 }}>
        {LEVEL_WHO.slice(0, n).map((who, i) => (
          <button key={who} type="button" className={level === i ? 'pc-ac-on' : ''} onClick={() => setLevel(i)}>{who}</button>
        ))}
      </div>
      <div className="pc-ac-tiers2">
        {categories.map((r) => <RateRow key={r.key} row={r} level={level} />)}
        {venues.map((r) => <RateRow key={r.key} row={r} level={level} venue />)}
      </div>
      <p className="pc-ac-note" style={{ marginTop: 10 }}>
        按好友每天的<b style={INK}>有效投注</b>计,不看输赢。
        {venues.length > 0 && <>以下场馆单独设定,不按所属分类的比例算:{venues.map((v) => v.label).join('、')}。</>}
        {boostActive && <b style={{ color: 'var(--au-tag)' }}>活动加成中,已按加成后的比例显示。</b>}
        {example && (
          <>
            {' '}例:1 级好友某天在「{example.label}」有效投注 <span className="font-mono tabular-nums" style={INK}>{formatUsdCents(EXAMPLE_TURNOVER_CENTS)}</span>
            {' '}→ 次日你得 <b className="font-mono tabular-nums" style={{ color: 'var(--au-amt)' }}>{formatUsdCents(example.cents)}</b>
          </>
        )}
      </p>
    </>
  );
}

export function ReferralClient() {
  const t = useSiteTime();
  const [data, setData] = useState<ReferralView | null>(null);
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [msg, setMsg] = useState<{ text: string; variant: 'success' | 'error' } | null>(null);
  const [moreBusy, setMoreBusy] = useState<'earnings' | 'invitees' | null>(null);
  const [moreErr, setMoreErr] = useState<string | null>(null);
  const [openDay, setOpenDay] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account/referrals', { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) throw new Error();
      setData(json.data);
      setLink(`${window.location.origin}/register?ref=${json.data.referralCode}`);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function claim() {
    if (claiming || !data?.claimable) return;
    setClaiming(true);
    setMsg(null);
    try {
      const res = await fetch('/api/account/referrals/claim', { method: 'POST' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '领取失败');
      const got = (json.data.claimed ?? []).map((c: { amount: string; currency: string }) => formatUsd(c.amount)).join('、');
      setMsg({ text: `已领取 ${got || '佣金'} 到余额`, variant: 'success' });
      await load();
      window.dispatchEvent(new CustomEvent('wallet:changed'));
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : '领取失败', variant: 'error' });
    } finally {
      setClaiming(false);
    }
  }

  // 两张明细表各自往后翻一页(返佣盘点 #6)。读侧与首屏同一份实现(`referralPlayerLists`)。
  async function loadMore(kind: 'earnings' | 'invitees') {
    if (!data || moreBusy) return;
    const cursor = kind === 'earnings' ? data.earningsNext : data.referralsNext;
    if (!cursor) return;
    setMoreBusy(kind);
    setMoreErr(null);
    try {
      const res = await fetch(`/api/account/referrals/list?kind=${kind}&cursor=${encodeURIComponent(cursor)}`, { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setData((d) => {
        if (!d) return d;
        return kind === 'earnings'
          ? { ...d, earnings: [...d.earnings, ...json.data.items], earningsNext: json.data.nextCursor }
          : { ...d, referrals: [...d.referrals, ...json.data.items], referralsNext: json.data.nextCursor };
      });
    } catch (e) {
      setMoreErr(e instanceof Error ? e.message : '加载失败');
    } finally {
      setMoreBusy(null);
    }
  }

  if (failed) return <Alert msg="无法加载推广信息,请稍后重试。" variant="error" />;
  if (!data) {
    return (
      <div className="space-y-3">
        <div className="au-skel h-40 rounded-3xl" />
        <div className="au-skel h-64 rounded-3xl" />
      </div>
    );
  }

  // **从没配过推广计划**(返佣盘点 #2):这个站点没有推广返佣。菜单入口已经藏了
  // (`referralEntryVisible`),这里是直接输地址进来的兜底页 —— 不许再摆出推广链接招揽。
  if (data.programState === 'unconfigured') {
    return (
      <div className="glass rounded-3xl p-6 text-center sm:p-8">
        <span className="text-3xl" style={SUB} aria-hidden><TeamOutlined /></span>
        <p className="mt-3 text-base font-extrabold" style={INK}>本站暂未开放推广返佣</p>
        <p className="mt-1.5 text-sm" style={SUB}>目前邀请好友注册不会产生佣金。开放后,这里会显示你的推广链接与收益。</p>
      </div>
    );
  }

  // **已暂停**(运营关了总开关):不再产生新佣金与里程碑奖金,已算出的佣金照常领取。
  // 推广链接、比例与里程碑收起来 —— 此刻拉人不会产生任何收益,留着它们就是在招揽。
  const paused = data.programState === 'off';

  return (
    <>
      {/* 手机是**另一套排版**(四个页内标签),桌面保持原来那一长条。
          共用的是数据与口径(同一个 `data`、同一套 `formatUsd` 与比例算例),
          刻意不同的是排版 —— 理由与「什么条件下收敛」写在 `ReferralMobile` 的文件头。 */}
      <ReferralMobile
        data={data}
        link={link}
        claiming={claiming}
        msg={msg}
        moreBusy={moreBusy}
        moreErr={moreErr}
        openDay={openDay}
        setOpenDay={setOpenDay}
        onClaim={claim}
        onMore={loadMore}
        fmtDate={t.date}
      />
    <div className="hidden space-y-3 lg:block">
      <div className="pc-ac-ref">
      {paused && (
        <p className="pc-ac-note pc-ac-warn" style={{ marginBottom: 14 }}>
          <b>推广返佣已暂停</b>:好友下注不再产生新的佣金,里程碑奖金也暂停发放。已经算出来的佣金不受影响,满门槛照常领取。
        </p>
      )}

      {/* 4 格统计(原型 `.refstats`):待结算(可领取)· 累计返佣 · 累计邀请 · 待冲抵。四个数都是接口给的真数。 */}
      <div className="pc-ac-refstats">
        <div className="pc-ac-main">
          <small>待结算佣金</small>
          <b>{formatUsd(data.pendingUsd)}</b>
          <button onClick={claim} disabled={!data.claimable || claiming} className="pc-ac-bigbtn">
            {claiming ? '领取中…' : data.claimable ? '领取到余额' : `未达门槛(${formatUsd(data.minClaim)})`}
          </button>
        </div>
        {/* 累计返佣 —— **全量数据库求和**,不是下方明细的合计(三处口径已收成一份,2026-08-07)。 */}
        <div>
          <small>累计返佣</small>
          <b>{data.earningsTotals.length === 0 ? formatUsd('0') : data.earningsTotals.map((t) => <span key={t.currency}>{formatUsd(t.total)}</span>)}</b>
          <small>全部历史佣金合计(含已领取的)</small>
        </div>
        <div>
          <small>累计邀请</small>
          <b>{data.total} 人</b>
          <small>有效邀请 {data.effectiveInvites} 人</small>
        </div>
        {/* 待冲抵:有欠款时必须说清楚(2026-08-08 补)。否则玩家只看到佣金好几天纹丝不动,无从判断原因。 */}
        <div>
          <small>待冲抵</small>
          <b>{formatUsd(data.owedUsd)}</b>
          {Number(data.owedUsd) > 0 ? (
            <small>
              有 <b className="pc-ac-inl">{formatUsd(data.owedUsd)}</b> 待冲抵:之前有下线的注单被撤销,
              那部分佣金你已经领走了。新产生的佣金会先抵扣这笔,抵完后重新开始累计。
            </small>
          ) : <small>下线注单撤销时先抵扣</small>}
        </div>
      </div>
      {msg && (
        <p className={`pc-ac-note ${msg.variant === 'success' ? 'pc-ac-good' : 'pc-ac-bad'}`} style={{ marginTop: 10 }}>{msg.text}</p>
      )}

      <div style={{ marginTop: 14 }}>
      {/* 推广链接 + 二维码(已暂停时不摆) */}
      {!paused && (
        <Card title="我的推广链接">
          <div className="pc-ac-link">
            {/* 二维码必须白底黑码才可扫,不随昼夜变 —— 这是内容,不是主题色 */}
            <div className="pc-ac-qr" title="扫码注册 · 好友扫码即可通过你的链接注册">
              {link && <QRCodeSVG value={link} size={92} level="M" />}
            </div>
            <div className="pc-ac-lk">
              <div className="pc-ac-fld2">
                <span className="pc-ac-al">推广码</span>
                <div className="pc-ac-row"><span className="pc-ac-fld"><input value={data.referralCode} readOnly aria-label="推广码" /></span><PcCopy value={data.referralCode} /></div>
              </div>
              <div className="pc-ac-fld2">
                <span className="pc-ac-al">专属注册链接</span>
                <div className="pc-ac-row"><span className="pc-ac-fld"><input value={link} readOnly aria-label="专属注册链接" /></span><PcCopy value={link} /></div>
              </div>
              <small className="pc-ac-ah">扫码注册 · 好友扫码即可通过你的链接注册</small>
            </div>
          </div>
        </Card>
      )}

      {/* 佣金比例(2026-09-17 PO 定:从「我的推广链接」挪出来单独成卡)。已暂停时不摆 —— 与推广链接同一理由。
          规则调整中:不列比例,说清旧佣金照常能领(PRD 2026-09-17 §3.8)。只配了里程碑、没配比例的站点整卡不出。
          每个分类各占一格、不合并(勘误见 `RateTable`);算例口径在 `referralRateDisplaySpec`,页面不另算。 */}
      {!paused && (data.ruleState === 'adjusting' || data.ratesByCategory.length > 0) && (
        <Card title="佣金比例" extra="按好友每天的有效投注 · 次日结算到待结算佣金">
          {data.ruleState === 'adjusting' ? (
            <p className="pc-ac-note pc-ac-warn">
              推广佣金规则调整中,暂不产生新的佣金;已经算出来的佣金可照常领取。
            </p>
          ) : data.ratesByCategory.length > 0 && <RateTable categories={data.ratesByCategory} venues={data.venueRates} boostActive={data.boostActive} />}
        </Card>
      )}

      {/* 里程碑(已暂停时不摆:暂停期间不发放,进度会让人以为还在发) */}
      {!paused && data.milestones.length > 0 && (
        <Card
          title="推广里程碑"
          extra={data.milestoneWagering > 0 ? '达成后发放为奖金,完成流水后可提现' : '达成后自动发放到可提现余额,无需打码'}
        >
          <div className="pc-ac-ms">
            {data.milestones.map((m) => {
              const reached = data.effectiveInvites >= m.invites;
              return (
                <div key={m.invites} className={m.awarded ? 'pc-ac-done' : undefined}>
                  有效邀请 {m.invites} 人
                  <b>{formatUsd(m.reward)}</b>
                  {m.awarded ? (data.milestoneWagering > 0 ? '已发放(奖金)' : '已发放到余额') : reached ? '已达成,发放中' : `${data.effectiveInvites} / ${m.invites}`}
                </div>
              );
            })}
          </div>
          {/* **这句原来无条件写「无需打码」,而默认打码倍数是 1** —— 文案必须跟着真实配置走,
              有效期也一样(盘点 #4,不许写死天数)。 */}
          <p className="pc-ac-note" style={{ marginTop: 10 }}>
            有效邀请 = 累计充值与累计有效投注都达到本站门槛的好友。有效投注按天结算,好友当天的下注次日计入。
            {data.milestoneWagering > 0
              ? `达成后发放为奖金,需完成 ${data.milestoneWagering} 倍流水才可提现,${data.milestoneExpiryDays} 天内未完成将过期收回。`
              : '达成后自动发放到可提现余额,无需打码。'}
          </p>
        </Card>
      )}

      {/* 邀请记录(原型:用户 · 层级 · 加入时间 · 累计投注)。能一页页翻到底(盘点 #6)。
          「层级」恒为「1 级」是**真值**:这张列表本来就只列直接下线(`referralPlayerLists`),PO 2026-09-23 定不扩大可见范围;
          原型的「佣金」列按 PRD §-1 第 10 条去掉(接口没有逐人佣金,不编)。 */}
      <Card title="邀请记录" extra={`${data.total} 人`}>
        {data.referrals.length === 0 ? (
          <div className="pc-ac-empty2">
            <span style={{ fontSize: 28 }} aria-hidden><TeamOutlined /></span>
            还没有邀请记录,把链接分享给好友吧。
          </div>
        ) : (
          <>
            <table className="pc-ac-tbl">
              <thead>
                <tr><th>用户</th><th>层级</th><th>加入时间</th><th className="pc-ac-num">累计投注</th></tr>
              </thead>
              <tbody>
                {data.referrals.map((r) => (
                  <tr key={r.id}>
                    <td>{r.username}</td>
                    <td>1 级</td>
                    <td className="pc-ac-mut">{t.date(r.joinedAt)}</td>
                    <td className="pc-ac-num">{formatUsd(r.wageredUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="pc-ac-pager">
              <span>显示 {data.referrals.length} / {data.total}</span>
              {data.referralsNext && <MoreButton onClick={() => loadMore('invitees')} busy={moreBusy === 'invitees'} />}
            </div>
          </>
        )}
      </Card>

      {/* 佣金明细:按天一行,点开看各游戏大类(PO 2026-09-17 选 9A)。能一页页翻到底(盘点 #6)。 */}
      <Card title="佣金明细" extra="好友的投注次日结算后会出现在这里">
        {data.earnings.length === 0 ? (
          <Empty text="暂无佣金记录。好友的投注次日结算后会出现在这里。" />
        ) : (
          <>
            <table className="pc-ac-tbl">
              <tbody>
                {data.earnings.map((e) => {
                  const open = openDay === e.dateKey;
                  return (
                    <Fragment key={e.dateKey}>
                      <tr className="pc-ac-rowbtn" onClick={() => setOpenDay(open ? null : e.dateKey)}>
                        <td className="pc-ac-mut">{e.dateKey}</td>
                        <td>
                          <button type="button" aria-expanded={open} onClick={(ev) => { ev.stopPropagation(); setOpenDay(open ? null : e.dateKey); }}>
                            下线有效投注 {formatUsd(e.turnoverUsd)} · {open ? '收起' : '按游戏大类展开'}
                          </button>
                        </td>
                        <td className="pc-ac-num pc-ac-up">+{formatUsd(e.amount)}</td>
                      </tr>
                      {open && (
                        <tr className="pc-ac-sub">
                          <td />
                          <td colSpan={2}>
                            <div className="pc-ac-cats">
                              {e.byCategory.map((c) => (
                                <span key={c.key}>{c.label} <b className="font-mono tabular-nums" style={INK}>+{formatUsd(c.amount)}</b></span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            <div className="pc-ac-pager"><span />{data.earningsNext && <MoreButton onClick={() => loadMore('earnings')} busy={moreBusy === 'earnings'} />}</div>
          </>
        )}
      </Card>
      </div>

      {moreErr && <p className="pc-ac-note pc-ac-bad" style={{ marginTop: 14 }}>加载更多失败:{moreErr}</p>}
      </div>
    </div>
    </>
  );
}
