'use client';
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, App, Button, Card, Checkbox, Collapse, DatePicker, Descriptions, Form, Input, InputNumber,
  Modal, Radio, Select, Space, Switch, Tag, TimePicker, Typography,
} from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { AdminEmpty, centsToAmount, fmtUsd, MoneyAmountInput, useAdminTime } from '@/components/admin';
import { windowDays, windowFromDays } from '@/lib/promoWindowDays';
import { toMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { BET_TRIGGER_SCOPE_NOTE } from '@/lib/promoScopeCopy';
import {
  LANES, allBlockDefs, availability, blockDef, blockSummary, blocksIn, compileGraph,
  decompileSpec, defaultValues, emptyGraph, graphIssues, laneMeta, markAiStates,
  missingFields, paletteFor, pendingConfirmCount, suggestedPriority, triggerTypeOf,
  pathTarget, windowScheduleText, WEEKDAY_OPTIONS, capsSummaryOf,
  type Block, type BlockCtx, type BlockValue, type Globals, type GraphIssue, type LaneKey, type RuleGraph,
} from '@/lib/promoBlocks';
import { describeWithdrawalBlock } from '@/lib/promoWithdrawalSpec';
// 限领周期的档位**从事实源取,不在这里手抄**。手抄那一版停在三档,而 schema、
// 回读、AI 提示词早就有第四档「每月」—— 运营于是配不出月,AI 配出来的月在这个
// 下拉里显示成裸 `month`。`specFieldMeta` 是零依赖叶子,客户端可以直接引。
import { LIMIT_PERIOD_OPTIONS, LIMIT_SCOPE_OPTIONS, IDENTITY_SIGNAL_OPTIONS } from '@/lib/specFieldMeta';
import { DEFAULT_IDENTITY_SIGNALS } from '@/lib/promoLimitScope';
import { optInActivationWarning } from '@/lib/promoOptInSpec';
import { BlockEditor } from './BlockEditor';
import { AuditTrail, BuilderRail, budgetSummaryText } from './BuilderRail';
import { AiBar, type AiDraftPayload } from './AiBar';

const { Text, Paragraph } = Typography;

// 营销活动**积木台**(PRD `2026-09-11-promo-block-builder` 批 1)。
// 原型定稿件:`docs/prototypes/2026-09-11-promo-block-builder.html`。
//
// ── 它替掉了三样东西 ─────────────────────────────────────────────────────
//   · 四步向导(模板选择树 + 两页表单)—— 已退役
//   · 编辑抽屉里那份只读回读 + 原始 JSON 文本框 —— 已退役
//   · AI 对话面板(左对话右清单)—— 已退役
// 三条路现在是同一块画布:手工摆、AI 摆、打开既有活动看,都是同一张积木图。
//
// ── 判定一律在纯层 `promoBlocks` ────────────────────────────────────────
// 这个文件里**不许出现**「这块积木能不能放」「这条配置缺什么」「这块积木该显示哪几个字段」
// 的判断 —— 那些全在纯层,有单测喂真实值跑。界面只负责画和收输入。
// 各写一份的形态是:面板让你放进去,保存时才被弹回来。
//
// ── 文案一律纯文本 ───────────────────────────────────────────────────────
// antd <Text> 不解析 markdown,写星号就会在页面上显示成字面星号(守卫扫着)。

export interface BuilderRule {
  id: string;
  displayName: string;
  description: string | null;
  status: string;
  priority: number;
  visible: boolean;
  spec: unknown;
  version: number;
  contentHash?: string;
  minEventVersion?: number;
}

export interface BuilderBudget {
  configured: boolean;
  budgetCents: string | null;
}

export interface PromoBuilderProps {
  open: boolean;
  /** null = 新建。 */
  rule: BuilderRule | null;
  budget: BuilderBudget | null;
  /** 大模型配没配 —— 没配时 AI 那一行禁用并给配置入口,不让运营点一次白等。 */
  llmReady: boolean;
  /**
   * 本地暂存的隔离键(租户 + 操作员),由列表接口下发。
   *
   * **必须隔离**:同一台电脑换个人登录,不该看到别人没配完的活动草稿。
   * 前端拼不出这两个 id,所以由后端给。
   */
  draftScope: string;
  onClose: () => void;
  onSaved: () => void;
}

/** 发放语义只有草稿能改(与 `savePromoRuleSpec` 的 #228 那道闸同一条判据)。 */
const specEditable = (status: string | undefined) => status === undefined || status === 'DRAFT';

export function PromoBuilder({ open, rule, budget, llmReady, draftScope, onClose, onSaved }: PromoBuilderProps) {
  const { message, modal } = App.useApp();
  // 起止日的显示与存一律按**租户时区**(X21 §3.1 / §3.4),时区来源与 `TenantDateTimePicker` 同一个。
  const { tzOffsetMin } = useAdminTime();
  const [graph, setGraph] = useState<RuleGraph>(emptyGraph);
  const [decompileError, setDecompileError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [visible, setVisible] = useState(true);
  const [priority, setPriority] = useState(100);
  const [budgetLimited, setBudgetLimited] = useState(true);
  const [budgetAmt, setBudgetAmt] = useState('');
  const [editing, setEditing] = useState<Block | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragging, setDragging] = useState<LaneKey | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveIssue, setSaveIssue] = useState<string | null>(null);
  const [aiSource, setAiSource] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  /** 该租户上架的三方游戏(批 4a)。**打开时拉一次** —— 它是目录数据,不随这条规则变。
   *  拉失败就是空清单:游戏那一格显示不出选项,总比回落成自研清单好
   *  (回落会让运营在三方活动里选到一个永远不会触发它的自研游戏)。 */
  // 圈游戏范围的三张清单(三方游戏 / 分类 / 场馆)。**一次取齐** —— 分三条请求的形态是
  // 面板上三个下拉各自闪一下,而它们回答的是同一个问题:这条活动管哪些游戏。
  const [scopes, setScopes] = useState<BlockCtx>({});
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void fetch('/api/admin/promo-rules/scopes')
      .then((r) => r.json())
      .then((j) => {
        if (!alive || !j?.ok) return;
        setScopes({
          providerGames: j.data.options ?? [],
          categories: j.data.categories ?? [],
          venues: j.data.venues ?? [],
        });
      })
      .catch(() => { /* 空清单即可,不打断配置 */ });
    return () => { alive = false; };
  }, [open]);
  const laneRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const readOnly = !specEditable(rule?.status);

  /**
   * 本地暂存键。**按租户 + 操作员 + 这条活动**隔离 —— 换个人登录看不到别人的草稿,
   * 换一条活动也不会串。新建走 `new` 这一档。
   */
  const draftKey = `promo-builder:${draftScope}:${rule?.id ?? 'new'}`;

  // ── 打开时装载 ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!open) return;
    setSaveIssue(null); setEditing(null); setSettingsOpen(false); setAiSource(false);
    if (!rule) {
      // 上次没配完的草稿:**刷新一下全没了**是旧面板专门修过的痛点,别在重写时丢掉。
      const saved = loadDraft(draftKey);
      if (saved) {
        setGraph(saved.graph); setDecompileError(null);
        setName(saved.name); setDesc(saved.desc); setVisible(saved.visible); setPriority(saved.priority);
        setBudgetLimited(saved.budgetLimited); setBudgetAmt(saved.budgetAmt);
        return;
      }
      setGraph(emptyGraph()); setDecompileError(null);
      setName(''); setDesc(''); setVisible(true); setPriority(100);
      setBudgetLimited(true); setBudgetAmt(''); setPriorityTouched(false);
      return;
    }
    const d = decompileSpec(rule.spec);
    if (d.ok) { setGraph(d.graph); setDecompileError(null); } else { setGraph(emptyGraph()); setDecompileError(d.reason); }
    setName(rule.displayName); setDesc(rule.description ?? ''); setVisible(rule.visible); setPriority(rule.priority);
    setBudgetLimited(!budget?.configured || budget.budgetCents !== null);
    setBudgetAmt(budget?.budgetCents != null ? centsToAmount(budget.budgetCents) : '');
  }, [open, rule, budget]);

  // 每一次改动都写回本地暂存(只在新建时 —— 编辑既有活动的真相在库里,
  // 本地留一份反而会让「我明明改了」与「库里还是旧的」并存)。
  useEffect(() => {
    if (!open || rule) return;
    saveDraft(draftKey, { graph, name, desc, visible, priority, budgetLimited, budgetAmt });
  }, [open, rule, draftKey, graph, name, desc, visible, priority, budgetLimited, budgetAmt]);

  /**
   * **首充默认优先级更高**(200 vs 100)。引擎的充值互斥是全局的:按 priority 从大到小
   * 逐条试、发出一笔即停 —— **首充一辈子只有一次,被一条小额常规活动吃掉是永久损失**。
   * 这是旧模板层的默认值,模板退役时搬进了纯层 `suggestedPriority`。
   *
   * 只在**新建**且运营还没动过这个数时跟随,不覆盖他填过的值 ——
   * 替他改数字是另一种「系统替我做了决定」。
   */
  const [priorityTouched, setPriorityTouched] = useState(false);
  const suggested = suggestedPriority(graph);
  useEffect(() => {
    if (rule || priorityTouched) return;
    setPriority(suggested);
  }, [rule, priorityTouched, suggested]);

  const spec = useMemo(() => compileGraph(graph), [graph]);
  const issues = useMemo(() => graphIssues(graph), [graph]);
  const blocked = issues.some((i) => i.level === 'error');
  const pending = pendingConfirmCount(graph);
  const budgetMissing = budgetLimited && !/^\d+(\.\d{1,2})?$/.test(budgetAmt.trim());

  // ── 积木增删改 ────────────────────────────────────────────────────────────
  const addBlock = useCallback((type: string) => {
    setGraph((g) => {
      const av = availability(type, g);
      if (!av.ok) { message.warning(`「${blockDef(type)?.label ?? type}」现在放不进去:${av.why}`); return g; }
      const b: Block = { id: `b${Date.now()}${Math.random().toString(36).slice(2, 6)}`, type, values: defaultValues(type), state: 'filled', guessed: [] };
      return { ...g, blocks: [...g.blocks, b] };
    });
  }, [message]);

  const removeBlock = (id: string) => setGraph((g) => ({ ...g, blocks: g.blocks.filter((b) => b.id !== id) }));
  const patchBlock = (id: string, values: Record<string, BlockValue>) =>
    setGraph((g) => ({ ...g, blocks: g.blocks.map((b) => (b.id === id ? { ...b, values, state: 'filled', guessed: [] } : b)) }));
  const confirmBlock = (id: string) =>
    setGraph((g) => ({ ...g, blocks: g.blocks.map((b) => (b.id === id ? { ...b, state: 'filled' } : b)) }));

  // 换触发块时,已经放不下的积木要**当场删掉并说一句** —— 留在画布上是一颗定时炸弹:
  // 它保存时才被 zod 拒,而错误指向的是一个运营以为自己配好了的东西。
  const setTrigger = (type: string) => {
    setGraph((g) => {
      const next: RuleGraph = { ...g, blocks: [...g.blocks.filter((b) => blockDef(b.type)?.lane !== 'trigger')] };
      const b: Block = { id: `t${Date.now()}`, type, values: defaultValues(type), state: 'filled', guessed: [] };
      next.blocks = [b, ...next.blocks];
      const dropped: string[] = [];
      next.blocks = next.blocks.filter((x) => {
        if (blockDef(x.type)?.lane === 'trigger') return true;
        const av = availability(x.type, { blocks: [b], globals: next.globals });
        if (!av.ok) { dropped.push(blockDef(x.type)?.label ?? x.type); return false; }
        return true;
      });
      if (dropped.length > 0) message.info(`换了触发方式,这几块在新触发下用不了,已移走:${dropped.join('、')}`);
      return next;
    });
  };

  const onAiDraft = (payload: AiDraftPayload) => {
    const d = decompileSpec(payload.spec);
    if (!d.ok) { message.error(`AI 给的配置这边认不出来:${d.reason}`); return; }
    setGraph(markAiStates(d.graph, payload.statedPaths));
    if (payload.name) setName(payload.name);
    setAiSource(true);
    setDecompileError(null);
    message.success('AI 摆好了。绿色是你原话说过的,黄色是它替你补的 —— 黄的要你点一下头。');
  };

  const locate = (it: GraphIssue) => {
    const key = it.blockId ?? it.lane ?? 'globals';
    if (it.globalKey) { setSettingsOpen(true); return; }
    const el = laneRefs.current[key];
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlash(key);
    setTimeout(() => setFlash(null), 1200);
  };

  /**
   * 右栏「逐项核对」点某一行 → **回到画布上那块积木并打开它**(2026-09-12 用户提:
   * 「这里要点了后可以修改,用户自己确定后点按钮」)。
   *
   * **改值仍然发生在画布上,不在右栏**。右栏保持零输入控件 —— 旧版把编辑压进预览面,
   * 结果是操作面与预览面混成一团、步骤感消失(`test/specConfirm.test.ts` ⑤ 钉着这条)。
   * 所以这里做的是**导航**:把人送到那块积木,他在积木的编辑弹窗里改完点「保存」。
   *
   * 路由按**路径前缀**判,不按精确路径:回读那套路径(`amount.capCents`)与积木那套
   * (`actions.0.amount.capCents`)本来就是两套词汇,精确匹配要维护一张对照表,
   * 而那张表会随任何一边加字段而漂 —— 前缀判只依赖「哪条轨道管这一段」,那是结构事实。
   */
  const pickPath = (path: string) => {
    const t = pathTarget(path);
    if (!t) return;
    if (t.kind === 'settings') { setSettingsOpen(true); return; }
    const inLane = graph.blocks.filter((b) => blockDef(b.type)?.lane === t.lane);
    const target = t.blockType ? inLane.find((b) => b.type === t.blockType) : inLane[t.index ?? 0];
    if (!target) return;
    laneRefs.current[target.id]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlash(target.id);
    setTimeout(() => setFlash(null), 1200);
    setEditing(target);
  };

  // ── 保存 ─────────────────────────────────────────────────────────────────
  const doSave = async (withConfirm: boolean, hasWithdrawalConditions = false) => {
    if (!name.trim()) { setSaveIssue('活动还没有名字 —— 玩家在活动页上看到的就是它'); return; }
    setSaving(true); setSaveIssue(null);
    try {
      const confirm = withConfirm
        ? {
          // **确认的到底是什么**:没配出款条件时,他确认的是「参与者提现不额外稽核」;
          // 配了的时候,他确认的是那几条条件。两种回执分得开,审计里才查得出。
          ackNoReview: !hasWithdrawalConditions,
          aiGuessed: graph.blocks.filter((b) => b.state === 'guess').map((b) => blockDef(b.type)?.label ?? b.type),
        }
        : undefined;
      const display = {
        displayName: name.trim(),
        description: desc.trim() ? desc.trim() : null,
        visible,
        priority,
      };

      if (rule && readOnly) {
        // 生效中 / 已暂停:只写展示面与预算,不碰发放语义(与今天同一条路)。
        if (!(await saveBudget(rule.id))) return;
        const r = await fetch(`/api/admin/promo-rules/${rule.id}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'display', ...display }),
        });
        const j = await r.json();
        if (!r.ok) { setSaveIssue(j.error ?? '保存失败'); return; }
        message.success('已保存展示与预算设置(没有改动发放条件,版本不变)');
        onSaved(); onClose(); return;
      }

      if (rule) {
        if (!(await saveBudget(rule.id))) return;
        const r = await fetch(`/api/admin/promo-rules/${rule.id}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spec, ...display, confirm }),
        });
        const j = await r.json();
        if (!r.ok) { setSaveIssue(j.error ?? '保存失败'); return; }
        message.success(j.data.bumped ? `已保存,版本升到 v${j.data.rule.version}` : '已保存,内容未变,版本不变');
        onSaved(); onClose(); return;
      }

      const r = await fetch('/api/admin/promo-rules', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...display, spec,
          budget: budgetLimited ? budgetAmt.trim() : null,
          ...(aiSource ? { source: 'AI' as const } : {}),
          confirm,
        }),
      });
      const j = await r.json();
      if (!r.ok) { setSaveIssue(j.error ?? '保存失败'); return; }
      message.success('已保存为草稿。启用在列表页 —— 那一步才会真的开始发钱。');
      clearDraft(draftKey);
      onSaved(); onClose();
    } catch (e) {
      setSaveIssue(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  /** 预算先写、写不成就中断 —— 免得出现「名字改了、预算没改成」而人以为都存上了。 */
  const saveBudget = async (ruleId: string): Promise<boolean> => {
    if (!budget?.configured && !budgetLimited) return true;
    if (budgetLimited && budgetMissing) { setSaveIssue('活动预算填写有误:请填金额(最多两位小数),或选「不限额」'); return false; }
    const r = await fetch('/api/admin/reward-budgets', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'rule', ruleId, budget: budgetLimited ? budgetAmt.trim() : null }),
    });
    const j = await r.json();
    if (!r.ok) { setSaveIssue(j.error ?? '活动预算保存失败'); return false; }
    return true;
  };

  /**
   * 提交前二次确认(2026-09-11 用户要求,PRD D-19)。
   *
   * 第一行专门说**出款条件**:本批还没有出款积木,所以每一条新活动都是「不额外稽核」。
   * 运营按下「已知悉,提交」这个动作本身就是一个决定,它连同当时的配置一起进审计。
   */
  const askConfirm = async () => {
    // 出款条件那几句话由**纯层**产出,与配置同源 —— 界面自己再拼一遍的形态是
    // 「卡上说的与实际存下去的不一样」,而运营确认的就是卡上那几句。
    const withdrawLines = describeWithdrawalBlock(
      (spec as { withdrawal?: Parameters<typeof describeWithdrawalBlock>[0] }).withdrawal,
    );
    // **确认卡弹出之前先过一遍服务端校验**(与保存走的是同一道 zod)。
    // 本地预检说人话、口径可能比 zod 宽 —— 让运营点完「已知悉,提交」才被拒,
    // 等于让他为一份根本存不进去的配置做了一次决定。
    try {
      const v = await fetch('/api/admin/promo-rules/validate-spec', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec }),
      }).then((x) => x.json());
      if (v.ok && v.data?.ok === false) {
        setSaveIssue(`这份配置存不进去:${(v.data.issues ?? []).join(';')}`);
        return;
      }
    } catch { /* 校验端点挂了不该挡住保存 —— 真正的闸在保存那一刻 */ }
    // **给既有活动加报名 = 当场对所有没点过的人停发**,设计内,但运营必须当场看见(PRD §3.4)。
    // 判据是「这条活动以前就有」而不是「此刻生效中」—— 服务层不许直接改生效中的规则
    //(要先暂停再改),所以勾上这个框那一刻状态必然是草稿,照「生效中」判的话这行字
    // 一次都不会出现。判定单源纯层 `optInActivationWarning`,这里不自己拼条件。
    const prevSpec = rule?.spec as Record<string, unknown> | null | undefined;
    const optInWarning = optInActivationWarning({
      ruleExisted: !!rule,
      optInBefore: !!(prevSpec && typeof prevSpec === 'object' && prevSpec.optIn),
      optInAfter: graph.globals.optIn,
    });
    modal.confirm({
      title: '提交前确认 · 资金要点',
      width: 560,
      okText: '已知悉,提交',
      cancelText: '回去改',
      content: (
        <Space direction="vertical" size={10} style={{ width: '100%', marginTop: 8 }}>
          {/* **第一行专说出款条件**(D-19)。没配的时候是红的 —— 那不是提醒,是一个
              运营需要当场知道的事实:这条活动的参与者提现走平常的自动放行规则。 */}
          {withdrawLines.length > 0 ? (
            <Alert
              type="warning" showIcon
              message="本活动会给参与者留下出款条件"
              description={<Space direction="vertical" size={2}>{withdrawLines.map((l, i) => <Text key={i}>· {l}</Text>)}</Space>}
            />
          ) : (
            <Alert
              type="error" showIcon
              message="本活动参与者的提现不会额外稽核"
              description="他们的提现走平常的自动放行规则。要加条件的话,把「出款」轨道上的积木拖进去。"
            />
          )}
          {optInWarning ? (
            <Alert type="error" showIcon
              message="这条活动加上了「需要玩家自己参与」" description={optInWarning} />
          ) : null}
          <ConfirmRow k="发什么" v={rewardLine(graph)} />
          <ConfirmRow k="预算" v={budgetLimited ? (budgetMissing ? '未填' : `累计发满 ${fmtUsd(String(toMinorUnits(budgetAmt.trim(), ACCOUNT_CURRENCY)))} 即停`) : '不限额(已留痕)'} />
          <ConfirmRow k="限领" v={graph.globals.perUserMax == null ? '不限次数' : `每人 ${graph.globals.perUserMax} 次`} />
          <ConfirmRow k="要不要参与" v={graph.globals.optIn ? '要 —— 玩家在活动页点过「参与活动」才算' : '不用,符合条件自动发'} />
          {/* **审核这一项必须进确认页** —— 它决定「这条活动到底会不会自动发钱」,
              比限领重一个量级。`trigger.sweep` 之外的活动配不出它,所以只在配了时出。 */}
          {graph.globals.review ? (
            <ConfirmRow k="人工审核" v={graph.globals.reviewSelfApply
              ? '要 —— 玩家自己申请,再由两名运营先后批准才发'
              : '要 —— 系统算出名单,由两名运营先后批准才发'} />
          ) : null}
          <ConfirmRow k="给谁" v={audienceLine(graph)} />
          <ConfirmRow k="玩家页" v={visible ? '展示' : '不展示'} />
          <Text type="secondary" style={{ fontSize: 12 }}>
            这几项连同当前配置的内容指纹一起写进操作日志,以后能查到是谁在什么时候确认的。
          </Text>
        </Space>
      ),
      onOk: () => doSave(true, withdrawLines.length > 0),
    });
  };

  const trigger = triggerTypeOf(graph);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width="min(1560px, 96vw)"
      style={{ top: 16, paddingBottom: 16 }}
      // **整页一起滚,画布钉住不跑**(2026-09-12 用户定,第二版)。
      // 第一版改成了「三栏各滚各的」,它解决了「滚左边把画布带走」,但代价是画布自己
      // 多一个小滚动条 —— 用户明确不要那个。所以主体滚动还给整页,画布改用 sticky 钉在顶上:
      // 滚多远它都在原地,而整个弹窗仍然是一根滚动条。
      styles={{ body: { maxHeight: 'calc(100vh - 150px)', overflow: 'auto', paddingTop: 8 } }}
      destroyOnHidden
      title={
        <Space>
          <span>{rule ? `编辑活动 · ${rule.displayName}` : '新建活动'}</span>
          {rule ? <Tag>{`v${rule.version}`}</Tag> : null}
          {readOnly ? <Tag color="orange">发放条件已锁定</Tag> : null}
        </Space>
      }
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {readOnly
              ? '生效中的活动只能改展示与预算。要改发放条件,先在列表里把它暂停并退回草稿。'
              : pending > 0 ? `还有 ${pending} 块是 AI 补的,点一下头才能提交。`
                : blocked ? '右边红色的项补齐后才能提交。'
                  : '保存后是草稿,启用走原来的闸(预算未配会被拦)。'}
          </Text>
          <Space>
            <Button onClick={onClose}>取消</Button>
            {!readOnly ? (
              <Button loading={saving} disabled={blocked} onClick={() => void doSave(false)}>保存草稿</Button>
            ) : null}
            <Button
              type="primary" loading={saving}
              disabled={!readOnly && (blocked || pending > 0)}
              onClick={() => (readOnly ? void doSave(false) : void askConfirm())}
            >
              {readOnly ? '保存展示与预算' : '确认并保存'}
            </Button>
          </Space>
        </div>
      }
    >
      {decompileError ? (
        <Alert
          type="error" showIcon style={{ marginBottom: 12 }}
          message="这条活动的配置这边认不出来"
          description={`${decompileError}。为了不把它改坏,积木台不显示、也不允许保存 —— 请把这句话告诉技术。`}
        />
      ) : null}

      {!readOnly && !decompileError ? (
        <AiBar llmReady={llmReady} currentSpec={rule ? rule.spec : undefined} onDraft={onAiDraft} />
      ) : null}

      <div style={{
        display: 'grid', gridTemplateColumns: '218px minmax(0, 1fr) 340px', gap: 12,
        alignItems: 'start', marginTop: 12,
      }}>
        {/* ── 左:面板(自己滚,滚它不影响中间的画布)── */}
        <Card size="small" styles={{ body: { padding: 8 } }}>
          {/* **把「点一下也行」说出来**(2026-09-12 实机)。点击加积木一直是能用的
              (见下面每块的 `onClick`),但界面从没提过,于是运营只会去拖 ——
              而拖是这一栏里最难的那个动作:目标在另一栏,列表又长。
              一个能用但没人知道的入口,与没有这个入口是一回事。 */}
          {!readOnly ? (
            <div style={{
              fontSize: 12, color: 'rgba(0,0,0,.55)', lineHeight: 1.5,
              padding: '2px 4px 8px', borderBottom: '1px solid rgba(0,0,0,.06)', marginBottom: 8,
            }}>
              <b>点一下</b>就能放进对应轨道,也可以拖过去。
            </div>
          ) : null}
          {LANES.map((lane) => (
            <div key={lane.key} style={{ marginBottom: 10 }}>
              <div className="pb-pal-sub" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>{lane.label}</span>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: laneColor(lane.key) }} />
              </div>
              {paletteFor(lane.key).map((grp) => (
                <div key={grp.group ?? '-'}>
                  {grp.group ? <div className="pb-pal-sub">{grp.group}</div> : null}
                  {grp.items.map((def) => {
                    const av = availability(def.type, graph);
                    const disabled = readOnly || !av.ok;
                    return (
                      <div
                        key={def.type}
                        className="pb-pal-item"
                        aria-disabled={disabled}
                        draggable={!disabled}
                        onDragStart={(e) => {
                          if (disabled) { e.preventDefault(); return; }
                          e.dataTransfer.setData('text/plain', def.type);
                          setDragging(def.lane);
                        }}
                        onDragEnd={() => setDragging(null)}
                        onClick={() => {
                          if (readOnly) { message.info('生效中的活动不能改发放条件'); return; }
                          if (!av.ok) { message.info(`「${def.label}」现在放不进去:${av.why}`); return; }
                          if (def.lane === 'trigger') setTrigger(def.type); else addBlock(def.type);
                        }}
                      >
                        <span className="pb-pal-ic" style={{ background: disabled ? '#bfbfbf' : laneColor(def.lane) }}>{def.icon}</span>
                        <span className="pb-pal-nm">
                          <span style={{ color: disabled ? 'rgba(0,0,0,.45)' : undefined }}>{def.label}</span>
                          {/* **灰块就地写出为什么灰**(D-21):悬停才说的话,等于没说。 */}
                          {!av.ok && !readOnly ? <small className="pb-why">{av.why}</small> : null}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
        </Card>

        {/* ── 中:画布(自己滚;轨道始终在视野里,左边滚到底也拖得过来)── */}
        {/* **画布钉在顶上**:整页滚动时它不跑,所以左边列表滚到底去拿「出款」那几块时,
            落点一直在视野里。`maxHeight` 是**兜底**不是常态 —— 五条轨道的正常高度装得下,
            只有积木堆到超过一屏时才会出现内部滚动条(实测典型配置不会)。 */}
        <div
          className="pb-canvas"
          style={{ position: 'sticky', top: 0, maxHeight: 'calc(100vh - 170px)', overflowY: 'auto' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 12 }}>
            <span style={{ fontSize: 12, color: 'var(--pb-ink-2)', letterSpacing: '.06em' }}>一条活动 = 五条轨道</span>
            <div className="pb-legend">
              <span><i style={{ borderColor: 'var(--pb-filled)' }} />你填的</span>
              <span><i style={{ borderColor: 'var(--pb-stated)' }} />AI 摆的,核对到原话</span>
              <span><i style={{ borderColor: 'var(--pb-guess)', borderStyle: 'dashed' }} />AI 补的,要点头</span>
              <span><i style={{ borderColor: 'var(--pb-missing)' }} />缺值</span>
            </div>
          </div>

          <div className="pb-lanes">
            {LANES.map((lane, li) => {
              const items = blocksIn(graph, lane.key);
              const canDrop = dragging === lane.key;
              return (
                <div
                  key={lane.key} className="pb-lane"
                  style={{ ['--pb-c' as string]: laneColor(lane.key) }}
                  ref={(el) => { laneRefs.current[lane.key] = el; }}
                >
                  <div className="pb-lane-lab">
                    <span className="pb-node">{li + 1}</span>
                    <div>
                      <div className="pb-lane-t">{lane.label}</div>
                      <div className="pb-lane-r">{lane.rule}</div>
                    </div>
                  </div>
                  <div
                    className={`pb-track${canDrop ? ' pb-can' : ''}${dragging && !canDrop ? ' pb-no' : ''}`}
                    onDragOver={(e) => { if (canDrop) e.preventDefault(); }}
                    onDrop={(e) => {
                      e.preventDefault(); setDragging(null);
                      const type = e.dataTransfer.getData('text/plain');
                      if (!type || blockDef(type)?.lane !== lane.key) return;
                      if (lane.key === 'trigger') setTrigger(type); else addBlock(type);
                    }}
                  >
                    {items.map((b, i) => (
                      <div key={b.id} style={{ display: 'contents' }}>
                        {i > 0 ? <span className="pb-conn" /> : null}
                        <BlockFace
                          block={b} graph={graph} readOnly={readOnly}
                          flash={flash === b.id}
                          ref={(el) => { laneRefs.current[b.id] = el; }}
                          onOpen={() => setEditing(b)}
                          onConfirm={() => confirmBlock(b.id)}
                          onRemove={() => removeBlock(b.id)}
                        />
                      </div>
                    ))}
                    {lane.open ? (
                      <button
                        type="button" className="pb-slot"
                        onClick={() => message.info(`从左边「${lane.label}」那一组里挑一块,或者直接拖过来`)}
                      >
                        + {items.length ? '再加一块' : '拖到这里,或从左边点一下'}
                      </button>
                    ) : (
                      <div className="pb-slot" style={{ cursor: 'default' }}>{lane.rule}</div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* ── 底栏 ── */}
          <div className="pb-bar">
            <span className="pb-bar-lab">名称 · 时间 · 限领 · 预算 · 展示</span>
            <BarChip k="名称" v={name || undefined} onClick={() => setSettingsOpen(true)} />
            {/* 起止日按租户时区切、结束日 = 结束时刻减 1ms 那天(`windowDays`)。原来截 ISO 前 10 位 = 按 UTC 切日(X18 §4)。 */}
            <BarChip k="开始" v={windowDays(graph.globals, tzOffsetMin).startDay ?? '立即'} onClick={() => setSettingsOpen(true)} />
            <BarChip k="结束" v={windowDays(graph.globals, tzOffsetMin).endDay ?? '不自动结束'} onClick={() => setSettingsOpen(true)} />
            <BarChip k="时段" v={windowScheduleText(graph.globals) ?? '全天全周'} onClick={() => setSettingsOpen(true)} />
            <BarChip k="总量" v={capsSummaryOf(graph.globals) ?? '不限'} onClick={() => setSettingsOpen(true)} />
            <BarChip
              k="限领"
              v={graph.globals.perUserMax == null ? '不限' : `${graph.globals.perUserMax} 次 · ${periodWord(graph.globals.perUserPeriod)}`}
              onClick={() => setSettingsOpen(true)}
            />
            {/* 底栏这排是**配完之后常驻可见**的摘要,而「要不要报名」决定谁能拿到钱 ——
                不列出来的话,运营配完得重新点开设置弹窗才知道自己到底勾没勾
                (2026-09-13 PO 实机指出这一项不够醒目时一并补的)。
                **两态都出**,不只在勾上时出:只在勾上时出的话,「没勾」与「这个功能不存在」
                在底栏上长得一模一样,而那正是他这次没找到它的那种感觉。 */}
            <BarChip
              k="参与"
              v={graph.globals.optIn ? '要玩家自己点' : '不用 · 自动发'}
              onClick={() => setSettingsOpen(true)}
            />
            {/* 审核只在配了时出:只有周期结算类活动有这一项,别的活动出一个「不用」
                会让运营去找一个它们根本没有的开关。 */}
            {graph.globals.review ? (
              <BarChip
                k="审核"
                v={graph.globals.reviewSelfApply ? '玩家申请 + 人工批' : '人工批准后才发'}
                onClick={() => setSettingsOpen(true)}
              />
            ) : null}
            <BarChip
              k="预算"
              v={budgetLimited ? (budgetMissing ? undefined : `${budgetAmt} 美元`) : '不限额'}
              onClick={() => setSettingsOpen(true)}
            />
            {trigger === 'trigger.deposit'
              ? <BarChip k="优先级" v={String(priority)} onClick={() => setSettingsOpen(true)} />
              : null}
            <BarChip k="玩家页" v={visible ? '展示' : '不展示'} onClick={() => setSettingsOpen(true)} />
          </div>

          {trigger === 'trigger.bet' ? (
            <Alert
              type="info" showIcon style={{ marginTop: 12 }}
              message="这条活动只对自研游戏与六合彩生效" description={BET_TRIGGER_SCOPE_NOTE}
            />
          ) : null}
        </div>

        {/* ── 右:回读 / 缺什么 / 预演 / 玩家卡 / 日志(自己滚)── */}
        <Space
          direction="vertical" size={12}
          style={{ width: '100%' }}
        >
          {saveIssue ? <Alert type="error" showIcon message={saveIssue} /> : null}
          <BuilderRail
            graph={graph} spec={spec} displayName={name} ready={!blocked}
            onLocate={locate}
            onPick={readOnly ? undefined : pickPath}
            budgetText={budgetLimited
              ? (budgetMissing ? '未设置:启用了也一分不发' : `累计发满 ${budgetAmt} 美元即停`)
              : budgetSummaryText(null, true)}
            budgetMissing={budgetMissing}
          />
          <AuditTrail ruleId={rule?.id ?? null} />

          {/* ── 技术信息 ───────────────────────────────────────────────────────
              **内容指纹与最低事件版本对运营零可操作性,但删不得**:排查「这两条活动
              是不是同一份配置」时它们是唯一线索。所以判据是「只许出现在这个折叠区里」,
              谁把它们挪回主区,`e2e-promo-operability` 的文案守卫就会红。
              原始配置也收在这里,而且**只读**(PRD D-9:积木按构造覆盖全集,
              手改 JSON 今天是一半风险的来源 —— 多动作、认不出的条件都从那儿进)。 */}
          {rule ? (
            <Collapse
              size="small" ghost
              items={[{
                key: 'tech',
                label: <Text type="secondary" style={{ fontSize: 12 }}>技术信息</Text>,
                children: (
                  <Space direction="vertical" size={8} style={{ width: '100%' }}>
                    <Descriptions size="small" column={1}>
                      <Descriptions.Item label="内容指纹">{rule.contentHash?.slice(0, 16) ?? '—'}</Descriptions.Item>
                      <Descriptions.Item label="最低事件版本">{rule.minEventVersion ?? '—'}</Descriptions.Item>
                    </Descriptions>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      原始配置只读。要改发放条件请动上面的积木 —— 手改这段文本会配出积木台认不出来的形状。
                    </Text>
                    <Input.TextArea
                      value={JSON.stringify(spec, null, 2)} readOnly autoSize={{ minRows: 6, maxRows: 18 }}
                      style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11 }}
                    />
                  </Space>
                ),
              }]}
            />
          ) : null}
        </Space>
      </div>

      <BlockEditor
        block={editing} graph={graph} readOnly={readOnly}
        onCancel={() => setEditing(null)}
        onSave={(v) => { if (editing) patchBlock(editing.id, v); setEditing(null); }}
        onDelete={() => { if (editing) removeBlock(editing.id); setEditing(null); }}
        scopes={scopes}
      />

      <SettingsModal
        open={settingsOpen} onClose={() => setSettingsOpen(false)}
        readOnly={readOnly}
        showPriority={trigger === 'trigger.deposit'}
        manualTrigger={trigger === 'trigger.manual'}
        sweepTrigger={trigger === 'trigger.sweep'}
        sweepPeriod={trigger === 'trigger.sweep' ? String(blocksIn(graph, 'trigger')[0]?.values.period ?? '') : null}
        tzOffsetMin={tzOffsetMin}
        values={{ name, desc, visible, priority, budgetLimited, budgetAmt, globals: graph.globals }}
        onChange={(patch) => {
          if (patch.name !== undefined) setName(patch.name);
          if (patch.desc !== undefined) setDesc(patch.desc);
          if (patch.visible !== undefined) setVisible(patch.visible);
          if (patch.priority !== undefined) { setPriority(patch.priority); setPriorityTouched(true); }
          if (patch.budgetLimited !== undefined) setBudgetLimited(patch.budgetLimited);
          if (patch.budgetAmt !== undefined) setBudgetAmt(patch.budgetAmt);
          if (patch.globals) setGraph((g) => ({ ...g, globals: { ...g.globals, ...patch.globals } }));
        }}
      />
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

interface SavedDraft {
  graph: RuleGraph; name: string; desc: string; visible: boolean; priority: number;
  budgetLimited: boolean; budgetAmt: string;
}

/** 本地暂存。**读写都包 try** —— 隐私窗口 / 禁站点数据的浏览器会直接抛,
 *  而「暂存用不了」不该让整个积木台打不开。 */
function loadDraft(key: string): SavedDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as SavedDraft;
    return v && Array.isArray(v.graph?.blocks) ? v : null;
  } catch { return null; }
}
function saveDraft(key: string, v: SavedDraft): void {
  try { window.localStorage.setItem(key, JSON.stringify(v)); } catch { /* 存不下就算了 */ }
}
function clearDraft(key: string): void {
  try { window.localStorage.removeItem(key); } catch { /* 同上 */ }
}

const LANE_COLOR: Record<LaneKey, string> = {
  trigger: '#f5a524', cond: '#22c7c2', task: '#8b7dff', reward: '#34d399', withdraw: '#fb7185',
};
const laneColor = (k: LaneKey) => LANE_COLOR[k];

const STATE_COLOR: Record<string, string> = {
  filled: 'var(--pb-filled)', stated: 'var(--pb-stated)', guess: 'var(--pb-guess)', missing: 'var(--pb-missing)',
};

/** 画布上的一块积木。**颜色不是唯一编码** —— 黄块与红块都另带角标文字。 */
interface BlockFaceProps {
  block: Block; graph: RuleGraph; readOnly: boolean; flash: boolean;
  onOpen: () => void; onConfirm: () => void; onRemove: () => void;
}

const BlockFace = forwardRef<HTMLDivElement, BlockFaceProps>(function BlockFace(
  { block, graph, readOnly, flash, onOpen, onConfirm, onRemove }, ref,
) {
  const def = blockDef(block.type);
  const miss = missingFields(block, graph);
  // **「缺值」压过来历**:一块 AI 摆的积木只要还缺东西,它首先是红的 ——
  // 显示成绿的会让运营以为那一项已经定了。
  const state = miss.length > 0 ? 'missing' : block.state;
  const badge = state === 'stated' ? 'AI · 核对到原话'
    : state === 'guess' ? `AI 补的:${block.guessed.join('、') || '请核对'}`
      : state === 'missing' ? '缺值' : '';
  return (
    <div
      ref={ref}
      className="pb-blk"
      data-state={state}
      data-readonly={readOnly ? '1' : '0'}
      style={{
        ['--pb-c' as string]: laneColor(def?.lane ?? 'cond'),
        ['--pb-s' as string]: STATE_COLOR[state],
        outline: flash ? '2px solid var(--pb-missing)' : undefined,
      }}
      role="button" tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
    >
      <div className="pb-blk-t">
        <span className="pb-blk-ic">{def?.icon}</span>{def?.label}
        {/* **就地删**(2026-09-12 用户提):原来只能点进积木、在编辑弹窗里找「删除这块」——
            删一块要三步(点开 → 找按钮 → 关弹窗)。这里不加二次确认:
            这是**草稿态的编辑动作**,删错再拖回来就是了,而每删一块都弹一次窗会更烦。
            真正动钱的那道确认在提交时(资金要点卡),不在这里。 */}
        {!readOnly ? (
          <button
            type="button" className="pb-blk-x" title={`删掉「${def?.label ?? ''}」这块`}
            aria-label={`删掉「${def?.label ?? ''}」这块`}
            onClick={(e) => { e.stopPropagation(); onRemove(); }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            ×
          </button>
        ) : null}
      </div>
      <div className="pb-blk-v">{blockSummary(block, graph)}</div>
      {badge ? <span className="pb-blk-badge" title={badge}>{badge}</span> : null}
      {state === 'guess' && !readOnly ? (
        <button
          type="button" className="pb-blk-ok"
          onClick={(e) => { e.stopPropagation(); onConfirm(); }}
        >
          就这样 ✓
        </button>
      ) : null}
    </div>
  );
});

function BarChip({ k, v, onClick }: { k: string; v?: string; onClick: () => void }) {
  return (
    <button
      type="button" className="pb-chip" onClick={onClick}
      style={{ ['--pb-s' as string]: v === undefined ? 'var(--pb-missing)' : 'var(--pb-line-2)' }}
    >
      <span className="pb-chip-k">{k}</span>
      <span>{v ?? <span className="pb-chip-req">必填</span>}</span>
    </button>
  );
}

function ConfirmRow({ k, v }: { k: string; v: string }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '72px 1fr', gap: 10 }}>
      <Text type="secondary">{k}</Text><Text>{v}</Text>
    </div>
  );
}

const periodWord = (p: string | null) =>
  p === 'day' ? '每天重置' : p === 'week' ? '每周重置' : '终身累计';

function rewardLine(g: RuleGraph): string {
  const r = blocksIn(g, 'reward')[0];
  return r ? blockSummary(r, g) : '还没选奖励';
}
function audienceLine(g: RuleGraph): string {
  const t = blocksIn(g, 'trigger')[0];
  const cs = blocksIn(g, 'cond');
  const head = t ? blockSummary(t, g) : '还没选触发方式';
  return cs.length ? `${head};${cs.map((c) => blockSummary(c, g)).join(';')}` : `${head};所有玩家`;
}

// ─────────────────────────────────────────────────────────────────────────────

/** 分钟数 → dayjs(只给时间选择器用,日期部分不参与判定)。
 *  **锚在一个固定日期上,不用 `dayjs()`** —— 首渲染取「此刻」会让服务端与浏览器算出
 *  不同的值,React 丢掉服务端 HTML 整棵重画(#418/#425,本项目栽过)。 */
const minToDayjs = (m: number): Dayjs => dayjs('2000-01-01T00:00:00').add(m, 'minute');

interface SettingsValues {
  name: string; desc: string; visible: boolean; priority: number;
  budgetLimited: boolean; budgetAmt: string; globals: RuleGraph['globals'];
}

/**
 * 底栏那几项的编辑。**一张表,不是七个弹窗** —— 它们是同一件事的不同侧面
 * (这条活动对谁、多久、花多少),分七处只会让运营来回点。
 */
function SettingsModal({ open, onClose, readOnly, showPriority, manualTrigger, sweepTrigger, sweepPeriod, tzOffsetMin, values, onChange }: {
  open: boolean; onClose: () => void; readOnly: boolean; showPriority: boolean;
  /** 手动发放的活动**不许配报名**(zod 也拒)——玩家在活动页看不到这类活动,
   *  没有可点「参与」的地方,配了就是一条永远发不出的活动。这里把开关关掉并说明原因,
   *  而不是等他保存时吃一个报错。 */
  manualTrigger: boolean;
  /** 周期结算触发。**「按谁算」那个控件在它下面不给** —— 那条路径不读
   *  `limits.perUser`(一期一人一次),zod 也拒 identity 档。 */
  sweepTrigger: boolean;
  /** 周期结算的周期(DAILY / WEEKLY / MONTHLY);不是周期结算 = null。周 / 月结算要多一句起止提示(X21 §3.1)。 */
  sweepPeriod: string | null;
  /** 租户时区(`useAdminTime().tzOffsetMin`)。起止日按它存、按它显示。 */
  tzOffsetMin: number;
  values: SettingsValues;
  onChange: (patch: Partial<Omit<SettingsValues, 'globals'>> & { globals?: Partial<RuleGraph['globals']> }) => void;
}) {
  const g = values.globals;
  // **选择器只表达「哪一天」**(X21 · PRD §3.1):显示值由 `windowDays`(租户时区、结束减 1ms)得出,
  // 再画成浏览器本地的同一个日历日;`onChange` 只取选中格子的年月日数字,经 `windowFromDays` 存成
  // 「租户开始日 00:00 / 租户结束日次日 00:00」。不再经 dayjs 本地 `startOf` / `endOf` 产生时刻 ——
  // 那是运营电脑的时区,三台电脑存出三个值(X18 §1)。
  const days = windowDays(g, tzOffsetMin);
  const range: [Dayjs | null, Dayjs | null] = [
    days.startDay ? dayjs(days.startDay) : null,
    days.endDay ? dayjs(days.endDay) : null,
  ];
  const weeklyOrMonthly = sweepPeriod === 'WEEKLY' || sweepPeriod === 'MONTHLY';
  return (
    <Modal open={open} onCancel={onClose} onOk={onClose} okText="好了" cancelButtonProps={{ style: { display: 'none' } }} title="活动设置" width={520} destroyOnHidden>
      <Form layout="vertical" style={{ marginTop: 8 }}>
        <Form.Item label="活动名称(玩家在活动页上看到的就是它)" style={{ marginBottom: 12 }}>
          <Input value={values.name} maxLength={80} onChange={(e) => onChange({ name: e.target.value })} />
        </Form.Item>
        <Form.Item label="活动说明(留空则由系统按配置自动生成一句)" style={{ marginBottom: 12 }}>
          <Input.TextArea value={values.desc} maxLength={500} rows={2} onChange={(e) => onChange({ desc: e.target.value })} />
        </Form.Item>
        <Form.Item label="活动起止时间(按租户时区)" extra="留空 = 立即生效 / 不自动结束" style={{ marginBottom: 12 }}>
          <DatePicker.RangePicker
            style={{ width: '100%' }} disabled={readOnly}
            value={range[0] || range[1] ? range : null}
            onChange={(v) => onChange({
              globals: windowFromDays({
                startDay: v?.[0] ? v[0].format('YYYY-MM-DD') : null,
                endDay: v?.[1] ? v[1].format('YYYY-MM-DD') : null,
              }, tzOffsetMin),
            })}
          />
          {weeklyOrMonthly ? (
            <Text type="secondary" style={{ display: 'block', marginTop: 6, fontSize: 12 }}>
              每周 / 每月结算的活动,只发整期都在活动时间内的那几期;建议从周一 / 每月 1 日开始,否则第一期不发。
            </Text>
          ) : null}
        </Form.Item>
        <Form.Item
          label="每周哪几天发(不勾 = 每天都发)"
          style={{ marginBottom: 12 }}
        >
          <Checkbox.Group
            disabled={readOnly}
            value={(g.weekdays ?? []).map(String)}
            options={WEEKDAY_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(v) => onChange({
              // 空数组落成 null:配置里**不写这个键**,与「存量 spec 的形状」一致。
              // 空数组在判定侧同样视为「不限」,但写进去会让 contentHash 凭空变一次。
              globals: { weekdays: v.length ? (v.map(Number) as number[] as Globals['weekdays']) : null },
            })}
          />
        </Form.Item>
        <Form.Item
          label="每天哪个时段发(两个都留空 = 全天)"
          extra="止时间比起时间早就是跨夜,例如 22:00 → 02:00 表示当晚 10 点到次日凌晨 2 点。按租户时区算。"
          style={{ marginBottom: 12 }}
        >
          <Space>
            {/* **两个独立的时间选择器,不用 RangePicker** —— 区间选择器会把「止」限制在
                「起」之后,而跨夜(夜场加成)恰恰是这一项最常见的用法,用区间就配不出来。 */}
            <TimePicker
              format="HH:mm" minuteStep={15} disabled={readOnly} placeholder="起" style={{ width: 110 }}
              value={g.dailyFromMin == null ? null : minToDayjs(g.dailyFromMin)}
              onChange={(v) => onChange({ globals: { dailyFromMin: v ? v.hour() * 60 + v.minute() : null } })}
            />
            <Text type="secondary">到</Text>
            <TimePicker
              format="HH:mm" minuteStep={15} disabled={readOnly} placeholder="止" style={{ width: 110 }}
              value={g.dailyToMin == null ? null : minToDayjs(g.dailyToMin)}
              onChange={(v) => onChange({ globals: { dailyToMin: v ? v.hour() * 60 + v.minute() : null } })}
            />
            <Text type="secondary">{windowScheduleText(g) ?? '全天全周'}</Text>
          </Space>
        </Form.Item>
        {/* **周期结算下整块禁用**(2026-09-18,PO 方案②)。那条执行器不读 `limits.perUser`
            (`promoSweepExecutor` 里这个词一次都没出现),试算也不过这道闸 ——
            所以在它下面「设了等于没设」,zod 也会拒。
            ⚠️ **灰掉必须同时说出为什么**:灰着不说话的控件,运营的结论是「这个系统坏了」
            (2026-09-11 用户看原型第一句话就是这个)。 */}
        <Form.Item
          label="每人限领"
          style={{ marginBottom: 12 }}
          extra={sweepTrigger
            ? '周期结算本来就是一期一人一次,所以这一项在它下面不生效,也不许设。要限总量请用下面的「总人数 / 总笔数 / 每日发放上限」。'
            : undefined}
        >
          <Space wrap>
            <InputNumber
              min={0} max={999} precision={0} disabled={readOnly || sweepTrigger} style={{ width: 120 }}
              value={g.perUserMax ?? 0}
              onChange={(v) => {
                const n = Math.trunc(Number(v ?? 0));
                onChange({ globals: {
                  perUserMax: n > 0 ? n : null,
                  perUserPeriod: n > 0 ? (g.perUserPeriod ?? 'lifetime') : null,
                  // 限次清零时把「按谁算」一起清掉 —— 留着一个不限次活动上的
                  // 「按身份」是纯噪音,而且它会被写进配置(没人读)。
                  ...(n > 0 ? {} : { perUserScope: null, perUserIdentitySignals: null }),
                } });
              }}
              suffix="次"
            />
            <Select
              style={{ width: 140 }} disabled={readOnly || sweepTrigger || g.perUserMax == null}
              value={g.perUserPeriod ?? 'lifetime'}
              onChange={(v) => onChange({ globals: { perUserPeriod: v } })}
              options={LIMIT_PERIOD_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            />
            {/* **按谁算**(批 1)。周期结算的活动不给这个控件 —— 那条路径本来就是
                一期一人一次,`limits.perUser` 在它上面没有任何代码会读
                (zod 也拒)。给了再拒的形态是运营填完保存才被弹回来。 */}
            {/* ⚠️ **宽度是量出来的,不是估的**(2026-09-18 实机):最长那一项
                「按身份(关联账号合起来算一个人)」文字实测 192px,加上 antd 的内边距与
                箭头约 34px —— 210px 会把选中项截断成「…合起来算一…」,而它是一个
                **资金闸的档位**,运营必须一眼读全。这一行用的是 `Space wrap`,
                所以它宽到换行也没关系:换行后自己占一行,反而更清楚。
                **标签不许为了省宽度改短** —— 同一份标签还喂着确认页回读
                (`specReadback` 的「限领按谁算」),那里长一点正是需要的。 */}
            <Select
              style={{ width: 240 }}
              disabled={readOnly || g.perUserMax == null || sweepTrigger}
              value={g.perUserScope ?? 'account'}
              onChange={(v) => onChange({ globals: {
                perUserScope: v === 'identity' ? 'identity' : null,
                ...(v === 'identity' ? {} : { perUserIdentitySignals: null }),
              } })}
              options={LIMIT_SCOPE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            />
            <Text type="secondary">{sweepTrigger ? '周期结算不适用' : '0 = 不限次'}</Text>
          </Space>
          {/* 勾了按身份才问「认哪几条」。**默认只认提现地址**:它几乎不误伤;
              IP 被家庭宽带 / 网吧 / 移动网络共享,勾上会误伤真实玩家,
              而被误伤的人只看到「领不到」—— 所以它必须是运营显式勾的。 */}
          {g.perUserScope === 'identity' && (
            <div style={{ marginTop: 8 }}>
              <Checkbox.Group
                disabled={readOnly}
                value={[...(g.perUserIdentitySignals ?? DEFAULT_IDENTITY_SIGNALS)]}
                onChange={(v) => onChange({ globals: {
                  perUserIdentitySignals: (v as string[]).length > 0 ? (v as typeof DEFAULT_IDENTITY_SIGNALS) : null,
                } })}
                options={IDENTITY_SIGNAL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
              <div>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  「同一人」由风控的多账户关联检测判定,与风控页看到的是同一批关联账号。
                  只有这两条可用:本站没有手机号字段,设备也脱不开 IP。
                  一条都不勾 = 按默认(只认提现地址)。
                </Text>
              </div>
            </div>
          )}
        </Form.Item>
        <Form.Item
          label="要不要玩家自己参与"
          style={{ marginBottom: 12 }}
        >
          {/* **这一项刻意比旁边的表单项重**(2026-09-13 PO 实机反馈「根本就没有」,
              查下来是看了旧版本;但他同时指出这里该更醒目 —— 而他是对的:
              它与「每人限领几次」长得一样,而**它决定的是谁能不能拿到钱**,
              滚过去的代价比滚过限领大一个量级)。
              用 `Alert` 而不是自己写底色:它自带图标与留白、颜色走 antd 令牌,
              **不裸写品牌十六进制**(后台规范那条)。
              开了变黄、没开是蓝:让「这条活动现在到底要不要报名」一眼可见,
              而不是去看那个小方框有没有勾。 */}
          <Alert
            type={manualTrigger ? 'info' : g.optIn ? 'warning' : 'info'}
            showIcon
            message={
              <Checkbox
                disabled={readOnly || manualTrigger}
                checked={g.optIn}
                onChange={(e) => onChange({ globals: { optIn: e.target.checked } })}
              >
                <Text strong>需要玩家自己点「参与」才算数</Text>
              </Checkbox>
            }
            description={
              <Text type="secondary" style={{ fontSize: 12 }}>
                {manualTrigger
                  ? '手动发放的活动不能要求报名 —— 玩家在活动页上看不到这类活动,没有可点「参与」的地方。'
                  : g.optIn
                    ? '已开启:没在活动页点过「参与活动」的玩家一分不发;而且只有参与之后发生的充值 / 投注才算,之前的不补。周期类活动要在本期开始前就参与,期中参与从下一期算。'
                    : '不勾 = 符合条件就自动发(现在所有活动都是这样)。勾上之后:没在活动页点过「参与活动」的玩家一分不发;而且只有参与之后发生的充值 / 投注才算,之前的不补。'}
              </Text>
            }
          />
        </Form.Item>
        {/* ── 发放前人工审核 / 申请制(批 3,PRD 2026-09-18 §3.3C)──────────────────
            **只对周期结算类活动出**:别的触发方式本批没接审核(`promoRules` 的 zod 会拒)。
            出一个点得动但保存必被拒的框,比不出更糟 —— 运营会以为自己配好了。 */}
        {sweepTrigger ? (
          <Form.Item label="发放前要不要人工审核" style={{ marginBottom: 12 }}>
            <Alert
              type={g.review ? 'warning' : 'info'}
              showIcon
              message={
                <Checkbox
                  disabled={readOnly}
                  checked={g.review}
                  onChange={(e) => onChange({ globals: {
                    review: e.target.checked,
                    // 取消审核时把子选项一起清掉 —— 留着的话 spec 里不会写它(编译时已挡),
                    // 但界面上那个勾还亮着,下次打开会让人以为申请制还开着。
                    ...(e.target.checked ? {} : { reviewSelfApply: false }),
                  } })}
                >
                  <Text strong>算出来的钱要人工审核通过才发</Text>
                </Checkbox>
              }
              description={
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {g.review
                      ? '已开启:每到结算周期,系统把名单和金额算好挂进「活动审核」页,运营点「批准发放」之后,还要另一个人在「审批待办」里批准,钱才发出去。7 天没人审的会作废,不顺延、不自动放行。'
                      : '不勾 = 到了结算周期自动发(现在所有周期活动都是这样)。勾上之后钱不会自动到账,要人点过才发 —— 本租户至少要有 2 名持「审批待办」权限的在职操作员,否则保存会被拒(审批闸不允许批准自己提交的申请)。'}
                  </Text>
                  <Checkbox
                    disabled={readOnly || !g.review}
                    checked={g.reviewSelfApply}
                    onChange={(e) => onChange({ globals: { reviewSelfApply: e.target.checked } })}
                  >
                    <Text style={{ fontSize: 12 }}>由玩家自己在活动页点「申请领取」发起(申请制)</Text>
                  </Checkbox>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    不勾 = 由系统按周期算出名单发起,玩家什么都不用做。勾上 = 玩家不申请就没有这笔钱。
                  </Text>
                </Space>
              }
            />
          </Form.Item>
        ) : null}
        <Form.Item
          label="活动预算"
          extra="按累计毛发放额算,只增不减;没收或过期不退回额度。没设置的话,这条活动启用了也一分不发。"
          style={{ marginBottom: 12 }}
        >
          <Space direction="vertical" style={{ width: '100%' }}>
            <Radio.Group
              value={values.budgetLimited ? 'limited' : 'unlimited'}
              onChange={(e) => onChange({ budgetLimited: e.target.value === 'limited' })}
            >
              <Radio value="limited">设额度上限</Radio>
              <Radio value="unlimited">不限额</Radio>
            </Radio.Group>
            {values.budgetLimited ? (
              <Input
                prefix="$" style={{ width: 200 }} value={values.budgetAmt} placeholder="0.00"
                onChange={(e) => { const v = e.target.value.trim(); if (v && !/^\d+(\.\d{0,2})?$/.test(v)) return; onChange({ budgetAmt: v }); }}
              />
            ) : null}
          </Space>
        </Form.Item>
        <Form.Item
          label="总量上限(三项各自可留空 = 不限)"
          extra="每日上限到顶就停发、第二天零点按租户时区自动恢复;另外两项到顶不会恢复。人数满了之后新玩家不再进入,已参与的玩家仍可按每人限领继续领。"
          style={{ marginBottom: 12 }}
        >
          <Space wrap>
            {/* ⚠️ 与积木里的金额框同一个组件 —— 裸 `<Input value={格式化后的金额}>`
                会让这里只填得进个位数(理由写在 MoneyAmountInput 文件头)。 */}
            <MoneyAmountInput
              style={{ width: 160 }} disabled={readOnly}
              placeholder="每天最多发"
              cents={g.dailyCapCents}
              // **配置里存分**(与全 spec 同一条口径),这里只在展示层换算,
              // 绝不让金额以 number 的形态进状态(金额红线)。
              onChangeCents={(c) => onChange({ globals: { dailyCapCents: c === '' ? null : c } })}
            />
            {/* 每人每日上限(2026-09-20)。**紧挨活动级那个放**:两者只差三个字,
                隔开放的话运营更容易配错一个。两个框的 placeholder 刻意写成
                「每天最多发」vs「每人每天最多拿」—— 光看标签分不出来。 */}
            <MoneyAmountInput
              style={{ width: 190 }} disabled={readOnly}
              placeholder="每人每天最多拿"
              cents={g.perUserDailyCapCents}
              onChangeCents={(c) => onChange({ globals: { perUserDailyCapCents: c === '' ? null : c } })}
            />
            <InputNumber
              min={0} max={1_000_000} precision={0} disabled={readOnly} style={{ width: 150 }}
              placeholder="总人数" suffix="人"
              value={g.totalUsers ?? undefined}
              onChange={(v) => {
                const n = Math.trunc(Number(v ?? 0));
                onChange({ globals: { totalUsers: n > 0 ? n : null } });
              }}
            />
            <InputNumber
              min={0} max={1_000_000} precision={0} disabled={readOnly} style={{ width: 150 }}
              placeholder="总笔数" suffix="笔"
              value={g.totalGrants ?? undefined}
              onChange={(v) => {
                const n = Math.trunc(Number(v ?? 0));
                onChange({ globals: { totalGrants: n > 0 ? n : null } });
              }}
            />
          </Space>
        </Form.Item>
        {showPriority ? (
          <Form.Item
            label="可与其他活动叠加"
            extra="默认关:一笔充值只会命中一条活动(按下面的优先级取第一条)。打开之后这条活动变成「附加项」—— 玩家拿了主力奖励之后,这条照样发。渠道加赠、时段加赠这类小额加赠通常要打开它。"
            style={{ marginBottom: 12 }}
          >
            <Switch
              checked={g.stackable} disabled={readOnly}
              onChange={(v) => onChange({ globals: { stackable: v } })}
            />
          </Form.Item>
        ) : null}
        {/* ⚠️ 下面这句 extra 2026-09-20 改过:原写「发出一笔即停」,
            而叠加上线后那句话不再总是对的(可叠加的会继续往下试)。 */}
        {showPriority ? (
          <Form.Item label="匹配优先级" extra="按这个数从大到小逐条试。不可叠加的活动发出一笔就停;可叠加的会继续往下试,所以一笔充值可能同时拿到好几条。首充通常给 200。" style={{ marginBottom: 12 }}>
            <InputNumber min={0} max={10000} precision={0} value={values.priority} onChange={(v) => onChange({ priority: Math.trunc(Number(v ?? 0)) })} />
          </Form.Item>
        ) : null}
        <Form.Item label="在玩家活动页展示" style={{ marginBottom: 0 }}>
          <Switch checked={values.visible} onChange={(v) => onChange({ visible: v })} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
