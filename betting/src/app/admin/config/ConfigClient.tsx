'use client';
import { Tabs } from 'antd';
import { AdminPageHeader } from '@/components/admin';
import { SettingsForm } from '../settings/SettingsForm';
import { MailForm } from './MailForm';
import { LoginAlertForm } from './LoginAlertForm';

// 租户级站点参数。
//
// ── 这一页的历史,以及它为什么又长回来了(2026-08-10)──────────────────────
// 它原本有 8 个 Tab。2026-07-31 批 4 把 VIP / 签到 / 提现规则 / 风控规则 / 返佣设置 /
// 营销预算六块拆成了一级菜单,理由是**归类错了**:运营找它们时想的是「我要改签到奖励」,
// 而不是「签到在系统配置的第几个 Tab」。拆完只剩一块,于是 Tabs 容器也一并删掉
// (「只剩一个页签的页签栏是纯噪音」)。
//
// **但此后又陆续往这一页上堆了三块**:邮件服务、登录提醒、AI 客服接入。
// 到 2026-08-10 已经是四块干瘪地竖排 —— 不是老毛病复发,是**堆积的速度超过了拆分**。
// 用户当场指出后按同一条判据重新分了一次:
//
//   **「一块完整的业务配置」→ 独立页;站点级零散参数 → 留在这里用 Tab 分**
//
//  - **AI 客服接入 → 拆成 `/admin/support` 独立页**(与 `/admin/llm` 同型):
//    它是玩家唯一的客服入口,且配置动作跨系统(一半要去 AI 客服后台做);
//  - ~~风险与额度 → 单独一个 Tab~~ **勘误(2026-08-31 用户拍板):已提为独立页
//    `/admin/limits`「资金限额」,挂在风控组**。当时判断"它是资金护栏、不该和外观设置
//    一起提交"是对的,错在只拆到 Tab 就停了 —— 按本段那条判据(**一块完整的业务配置
//    → 独立页**)它本来就该是独立页,而且归属是**风控**不是"系统配置"。
//    真实代价:同一批维度的报警线在风控组、拒绝线在这里,运营去风控改完
//    「大额投注告警」以为拦住了,实际只是多收了一堆告警;
//  - 邮件服务与登录提醒各占一个 Tab,顺序相邻 —— 登录提醒的**真实覆盖率取决于邮箱**
//    (站内信发进的是可能已被接管的账号,只有邮件是带外通道),挨着放的话
//    运营配提醒时会顺手看到"我还没配邮件"。
//
// 加 Tab 之后**不要再往任何一个 Tab 里堆第二块业务配置** —— 那正是这一页两次走偏的方式。
export function ConfigClient({ v2HiddenHalls }: { v2HiddenHalls: readonly string[] }) {
  return (
    <div>
      <AdminPageHeader
        title="系统配置"
        desc="品牌外观、结算时区与站点级通知参数。资金限额在「资金限额」页;AI 客服在「AI 客服」页;收款与出款在「资金托管」页;业务配置(VIP / 签到 / 提现规则 / 风控规则 / 返佣设置 / 营销预算)各自有独立菜单项。"
      />
      <Tabs
        defaultActiveKey="basic"
        items={[
          { key: 'basic', label: '站点基础', children: <SettingsForm v2HiddenHalls={v2HiddenHalls} /> },
          { key: 'mail', label: '邮件服务', children: <MailForm /> },
          { key: 'loginAlert', label: '登录提醒', children: <LoginAlertForm /> },
        ]}
      />
    </div>
  );
}
