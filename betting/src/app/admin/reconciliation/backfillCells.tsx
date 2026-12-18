'use client';
import { Tooltip, Typography } from 'antd';
import type { ReconRunState } from '@/lib/reconRunsViewSpec';
import { backfillJobNote, type BackfillJobView } from '@/lib/reconBackfillSpec';

const { Text } = Typography;

// 「回补任务」抽屉里两处单元格(T9c 第③段,战役「对账优化」)。单独成文件、**只依赖 antd 与纯层**:
// `test/reconBackfillPage.test.ts` 直接渲染它们断言「失败那天与原因原样出现在页面上」—— 从 `@/components/admin`
// 出口取东西会连带加载 ProComponents,那条单测会从约 1 秒变成十几秒(同 `lottery/HeatCell.tsx` 的做法)。

/**
 * 「说明」列的一格:失败 → 「<失败那天> 失败:<原因原文>」,其余状态各一句(文案只在纯层 `backfillJobNote`)。
 * 单行截断 + 悬停看全(列上配 `ellipsis`);完整原因在行展开里再给一遍,不靠悬停。
 */
export function BackfillNoteCell({ job }: { job: BackfillJobView }) {
  const text = backfillJobNote(job);
  const body = job.status === 'FAILED' ? <Text type="danger">{text}</Text> : text;
  return (
    <Tooltip title={text}>
      <span data-backfill-note={job.status} style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{body}</span>
    </Tooltip>
  );
}

/** 「结论变了」列:变了几格;悬停看可比几格、首轮几格(接口 `diff`,纯层 `backfillCellDiff` 算)。 */
export function BackfillDiffCell({ job }: { job: BackfillJobView }) {
  const { changed, compared, first } = job.diff;
  const tip = `与该格上一轮结论相比:变了 ${changed} 格 · 可比 ${compared} 格 · 首轮 ${first} 格(之前没有结论)。展开这一行看是哪几格。`;
  return (
    <Tooltip title={tip}>
      <span data-backfill-diff={changed} style={{ fontVariantNumeric: 'tabular-nums' }}>
        {changed > 0 ? <Text type="warning">{changed} 格</Text> : `${changed} 格`}
      </span>
    </Tooltip>
  );
}

/**
 * 行展开:失败那天与原因全文 · 变了的是哪几格(窗口日 · 维度 · 前 → 后)。
 * 失败原因在这里**不截断、不靠悬停**(卡第 2 节第 11 条「失败那天与原因」)。
 * `stateText`:结论标签的中文由调用方传入(取自全后台登记表 `STATUS_TAGS` 经 `fiatRunsShared.RUN_TAG`,与结论表同一组词;
 * 这里不 import 那个出口,理由见文件头)。
 */
export function BackfillJobDetail({ job, stateText }: { job: BackfillJobView; stateText: Record<ReconRunState, string> }) {
  const { changes, changed, compared, first } = job.diff;
  return (
    <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
      {job.status === 'FAILED' && (
        <div data-backfill-failure>
          <Text strong>失败那天:</Text>{job.failedDay ?? '—'}
          <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}><Text type="danger">{job.error ?? '(没有记下原因)'}</Text></div>
        </div>
      )}
      <div>
        <Text strong>发起人:</Text>{job.requestedBy.label}
        <Text type="secondary" style={{ marginLeft: 16 }}>回补对象:{job.targetLabel}</Text>
      </div>
      <div>
        <Text strong>与上一轮结论不同:</Text>变了 {changed} 格 · 可比 {compared} 格 · 首轮 {first} 格
        <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>(格 = 一个窗口日的一项核对;「上一轮」= 回补之前这一格最新的那轮结论,任何轮次)</Text>
      </div>
      {changes.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 20 }}>
          {changes.map((c) => (
            <li key={`${c.windowDate}|${c.dimension}`} data-backfill-change>
              <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{c.windowDate} · {c.dimension}</span>
              :{stateText[c.before]} → {stateText[c.after]}
            </li>
          ))}
          {changed > changes.length && <li><Text type="secondary">其余 {changed - changes.length} 格不逐条列出</Text></li>}
        </ul>
      ) : (
        <Text type="secondary">{compared > 0 ? '可比的格子结论都没变。' : '还没有可比的格子(还没跑完一天,或这几天之前都没有结论)。'}</Text>
      )}
    </div>
  );
}
