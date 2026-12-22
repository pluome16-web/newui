'use client';
import { useState } from 'react';
import { Alert, App, Button, Card, Input, Space, Tag, Typography } from 'antd';
import Link from 'next/link';
import { useAdminTime } from '@/components/admin';
import { confirmItems, type StatedClaim } from '@/lib/specConfirm';
import type { ReadbackSpec } from '@/lib/specReadback';

const { Text, Paragraph } = Typography;

// 「说一句话,AI 把积木摆好」(PRD `2026-09-11-promo-block-builder` §3.2)。
//
// ── 这一条替掉了整个 AI 对话面板 ─────────────────────────────────────────
// 旧版是左对话 + 右逐项确认清单。清单那一半现在长在画布上:模型补的那几项就是黄积木,
// 运营点一下头。**判据一个字没改**(2026-08-09 定的「原话没说过的不算他定的」),
// 换的是载体 —— 清单要逐行看,黄积木在他正看着的那块配置上。
//
// ── 三条铁律原样继承 ─────────────────────────────────────────────────────
//   ① **模型给的选项永远不渲染**:追问要什么控件由字段元数据说了算(见积木的编辑卡)。
//   ② **被丢弃的字段必须显示**:AI 给了但没被采纳的,带原因摆出来,不许静默。
//   ③ **「做不到」不是失败**:不显示成红色报错,原样把话给运营看,它进需求台账。
//
// ── 「运营到底说没说过」这件事不在这里判 ─────────────────────────────────
// 模型会声称某几项是运营说的,而系统拿**运营真实输入**去核对(`confirmItems`:
// 原话必须真的出现过、同一句话不能论证两项、一句话最多定下一半配置)。
// 核不上的一律仍要点头。这一层在这里调用,判定本身在纯层,有单测喂真实值跑。

export interface AiDraftPayload {
  spec: unknown;
  name: string;
  /** 经核对**确实**来自运营原话的那些字段路径 —— 积木据它上绿色。 */
  statedPaths: string[];
}

interface DraftResult {
  spec: unknown;
  name: string;
  visible: boolean;
  questions: Array<{ path: string | null; question: string }>;
  notes: Array<{ path: string; reason: string }>;
  stated: StatedClaim[];
}

const EXAMPLES = [
  '新用户首充送 100%,最高 100 美元,打码 10 倍,7 天有效,每人一次',
  '每周按净亏损返 8% 现金,单期最高 200 美元,VIP 3 以上才参与',
  '骰子连赢 5 把送 20 美元锁定奖金,每天最多 3 次',
];

export function AiBar({ llmReady, currentSpec, onDraft }: {
  llmReady: boolean;
  /** 改既有活动时带上它当前的配置(模型据它做增量修改)。 */
  currentSpec?: unknown;
  onDraft: (p: AiDraftPayload) => void;
}) {
  const { message } = App.useApp();
  const { tzOffsetMin } = useAdminTime();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  /**
   * **本次会话已调用模型几次**。常驻显示,不藏。
   *
   * 自修那一轮(模型产出过不了校验时服务端会让它再试)**同样花租户的钱**,
   * 藏起来就是让运营的账单对不上界面 —— 所以累加的是接口回的 `rounds`,不是点击次数。
   */
  const [calls, setCalls] = useState(0);
  const [history, setHistory] = useState<Array<{ question: string; answer: string }>>([]);
  const [ask, setAsk] = useState<Array<{ path: string | null; question: string }> | null>(null);
  const [answer, setAnswer] = useState('');
  const [note, setNote] = useState<{ kind: 'info' | 'warn' | 'err'; text: string; lines?: string[] } | null>(null);
  const [dropped, setDropped] = useState<Array<{ path: string; reason: string }>>([]);

  const run = async (description: string, hist: Array<{ question: string; answer: string }>) => {
    setBusy(true); setNote(null); setDropped([]);
    try {
      const r = await fetch('/api/admin/promo-rules/ai-draft', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description, history: hist, ...(currentSpec !== undefined ? { currentSpec } : {}) }),
      }).then((x) => x.json());
      if (!r.ok) { setNote({ kind: 'err', text: r.error ?? '这次没能生成' }); return; }
      const d = r.data as {
        rounds?: number;
        draft: DraftResult | null;
        ask: { questions: Array<{ path: string | null; question: string }>; name: string } | null;
        cantDo: string | null;
        redline: { reason: string; issues: string[] } | null;
        failure: { kind: string; message: string } | null;
      };
      setCalls((n) => n + (d.rounds ?? 1));

      if (d.failure) { setNote({ kind: 'err', text: d.failure.message }); return; }
      // 「做不到」是一等公民:不是红色报错,原样把话给运营看。
      if (d.cantDo) { setNote({ kind: 'info', text: d.cantDo }); return; }
      if (d.redline) { setNote({ kind: 'warn', text: d.redline.reason, lines: d.redline.issues }); return; }
      // 模型在问运营 —— 那是对的,不是失败。
      if (d.ask) { setAsk(d.ask.questions); setAnswer(''); return; }
      if (!d.draft) { setNote({ kind: 'err', text: '这次没拿到可用的配置,换个说法再试一次' }); return; }

      // ── 核对「哪几项是运营真说过的」────────────────────────────────────
      // 判定在 `confirmItems`(纯层):原话必须真的出现过、同一句话不能论证两项、
      // 一句话最多定下一半配置。模型声称的一律要过这三关。
      const operatorText = [description, ...hist.map((h) => h.answer)].join('\n');
      const items = confirmItems({
        spec: d.draft.spec as ReadbackSpec,
        name: d.draft.name,
        visible: d.draft.visible,
        stated: d.draft.stated ?? [],
        operatorText,
        tzOffsetMin,
      });
      const statedPaths = items.filter((i) => i.stated).map((i) => i.path);
      setDropped(d.draft.notes ?? []);
      setAsk(null);
      setHistory(hist);
      onDraft({ spec: d.draft.spec, name: d.draft.name, statedPaths });
    } catch (e) {
      setNote({ kind: 'err', text: e instanceof Error ? e.message : '这次没能生成' });
    } finally {
      setBusy(false);
    }
  };

  const go = () => {
    const v = text.trim();
    if (!v) { message.info('先说一句你想做什么活动'); return; }
    void run(v, []);
  };

  if (!llmReady) {
    return (
      <Alert
        type="info" showIcon
        message="还没配大模型,用不了「AI 摆积木」"
        description={<span>配好之后,说一句话就能让它把积木摆上去。<Link href="/admin/llm">去配置大模型</Link></span>}
      />
    );
  }

  return (
    <Card size="small" styles={{ body: { padding: 12 } }}>
      <Space direction="vertical" size={8} style={{ width: '100%' }}>
        <Space.Compact style={{ width: '100%' }}>
          <Input
            value={text} onChange={(e) => setText(e.target.value)} onPressEnter={go}
            disabled={busy} maxLength={500}
            placeholder={currentSpec !== undefined ? '说一句要怎么改这条活动,比如:打码倍数改成 5 倍' : '说一句你想做的活动,AI 把积木摆好,你只管核对'}
          />
          <Button type="primary" loading={busy} onClick={go}>让 AI 摆好</Button>
        </Space.Compact>

        <Space size={6} wrap>
          <Text type="secondary" style={{ fontSize: 12 }}>试试:</Text>
          {EXAMPLES.map((e) => (
            <Tag
              key={e} style={{ cursor: busy ? 'default' : 'pointer' }}
              onClick={() => { if (!busy) { setText(e); void run(e, []); } }}
            >
              {e.length > 22 ? `${e.slice(0, 22)}…` : e}
            </Tag>
          ))}
        </Space>

        <Space size={10} wrap>
          <Text type="secondary" style={{ fontSize: 12 }}>
            摆好之后:绿色是你原话说过的,黄色是 AI 替你补的 —— 黄的要你点一下头才能提交。活动预算它不猜,要你自己填。
          </Text>
          {calls > 0 ? <Tag>本次会话已调用模型 {calls} 次</Tag> : null}
        </Space>

        {/* 模型在问运营。**选项不渲染模型编的那些** —— 它给的选项运营点了也用不了。 */}
        {ask ? (
          <Alert
            type="info" showIcon
            message="AI 要问你几句"
            description={
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                {ask.map((q, i) => <Text key={i}>· {q.question}</Text>)}
                <Space.Compact style={{ width: '100%' }}>
                  <Input
                    value={answer} onChange={(e) => setAnswer(e.target.value)} disabled={busy}
                    placeholder="在这里回答,它会接着摆"
                    onPressEnter={() => {
                      if (!answer.trim()) return;
                      void run(text.trim(), [...history, { question: ask.map((q) => q.question).join(' / '), answer: answer.trim() }]);
                    }}
                  />
                  <Button
                    loading={busy} disabled={!answer.trim()}
                    onClick={() => void run(text.trim(), [...history, { question: ask.map((q) => q.question).join(' / '), answer: answer.trim() }])}
                  >
                    回答
                  </Button>
                </Space.Compact>
              </Space>
            }
          />
        ) : null}

        {/* 被丢弃的字段必须显示,不许静默。 */}
        {dropped.length > 0 ? (
          <Alert
            type="warning" showIcon
            message="AI 给了这几项,但系统没采纳"
            description={<Space direction="vertical" size={2}>{dropped.map((n, i) => <Text key={i} style={{ fontSize: 12 }}>· {n.path}:{n.reason}</Text>)}</Space>}
          />
        ) : null}

        {note ? (
          <Alert
            type={note.kind === 'err' ? 'error' : note.kind === 'warn' ? 'warning' : 'info'}
            showIcon
            message={note.kind === 'info' ? 'AI 说这件事它做不到' : note.kind === 'warn' ? '这条活动撞到了产品红线' : '这次没能生成'}
            description={
              <Space direction="vertical" size={2} style={{ width: '100%' }}>
                <Paragraph style={{ marginBottom: 0 }}>{note.text}</Paragraph>
                {note.lines?.map((l, i) => <Text key={i} style={{ fontSize: 12 }}>· {l}</Text>)}
              </Space>
            }
          />
        ) : null}
      </Space>
    </Card>
  );
}
