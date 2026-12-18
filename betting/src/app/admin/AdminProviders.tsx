'use client';
import { AntdRegistry } from '@ant-design/nextjs-registry';
import { ConfigProvider, App, theme as antdTheme } from 'antd';
import zhCN from 'antd/locale/zh_CN';

// 后台主题唯一入口(蓝图批 0)。改品牌色只改这一个常量 —— 页面里**不许**再出现
// 裸主色十六进制(admin-design 规则 + 守卫钉住)。
//
// **已定稿:极光紫 #6d5df6**(用户 2026-07-31 二选一拍板,与玩家端品牌同系;
// 落选候选为工具蓝 #2f6fed)。将来要换,只改下面这一行。
export const ADMIN_PRIMARY = '#6d5df6';

// ── 外壳配色(2026-09-06,外壳换成 ProLayout 时定)────────────────────────
// 顶栏与侧栏是**深色**(与截图对标的成熟后台一致:深色骨架托住浅色内容区,
// 眼睛一眼分得清「导航」与「工作区」)。这几个值**只在这里**,外壳里不许再裸写 ——
// 与 `ADMIN_PRIMARY` 同一条纪律:换配色只改一个文件。
// 选中态用主色 `ADMIN_PRIMARY`,所以不在这里重复。
export const ADMIN_SHELL = {
  /** 顶栏与侧栏的底色(深海军蓝,不是纯黑:纯黑与内容区对比过硬) */
  bg: '#1a2233',
  /** 深底上的正文字色 */
  text: 'rgba(255,255,255,0.78)',
  /** 深底上的次要字色(分组标题、时区说明) */
  textSecondary: 'rgba(255,255,255,0.5)',
  /** 深底上的悬停底色 */
  hover: 'rgba(255,255,255,0.08)',
  /** 内容区的底色(浅灰,让白色卡片浮起来) */
  bgLayout: '#f3f4f7',
} as const;

// ── 2026-08-09:token 从 4 个扩到成体系 ──────────────────────────────────────
//
// **为什么**:43 个页面、18000 行 tsx,原来只配了 4 个 token(主色/链接色/圆角/字号)。
// 剩下的每一个视觉决策 —— 间距、控件高度、卡片内边距、行高、字阶、语义色 ——
// 都是各页现拼 antd 默认值。同一个人在不同时间拼出来的"差不多",
// 累加成用户说的「整体 UI 很奇怪」。
//
// 玩家端不会这样,因为它有一整套 `--au-*` 令牌 + design-system.md 单一事实源;
// 后台此前只有一份「列表页照抄这几个值」的规范 —— 那管得住表格骨架,管不住调性。
//
// **这一层是最大的杠杆**:改这一个文件,43 页同时生效,零页面代码改动。
// 数值取自 Ant Design 官方设计规范(4 的倍数间距体系、密度优先的中后台档),
// 不是我随手调的。

export function AdminProviders({ children }: { children: React.ReactNode }) {
  return (
    <AntdRegistry>
      <ConfigProvider
        locale={zhCN}
        // **两个中文按钮之间不许自动插空格**。antd 对两字中文按钮默认加字间距,
        // 于是「通过」渲染成「通 过」、「保存」成「保 存」—— 实机截图里满屏都是。
        button={{ autoInsertSpace: false }}
        theme={{
          algorithm: antdTheme.defaultAlgorithm,
          token: {
            colorPrimary: ADMIN_PRIMARY,
            colorLink: ADMIN_PRIMARY,

            // ── 字阶 ──────────────────────────────────────────────────────
            // 后台信息密度优先:正文 13(默认 14 在宽表格里偏松)。
            // 标题按 antd 的比例关系跟着走,不各页自己写 style={{fontSize}}。
            fontSize: 13,
            fontSizeSM: 12,
            fontSizeLG: 15,
            fontSizeHeading1: 24,
            fontSizeHeading2: 20,
            fontSizeHeading3: 16,
            fontSizeHeading4: 14,
            fontSizeHeading5: 13,
            lineHeight: 1.5715,

            // ── 圆角:一套三档,别各处自己写 ────────────────────────────────
            borderRadius: 8,       // 卡片 / 弹窗 / 输入框
            borderRadiusSM: 6,     // 标签 / 小按钮
            borderRadiusLG: 10,    // 大容器
            borderRadiusXS: 4,

            // ── 控件高度:三档对齐,免得一行里按钮比输入框矮一截 ──────────────
            controlHeight: 32,
            controlHeightSM: 26,
            controlHeightLG: 38,

            // ── 间距刻度(4 的倍数)。页面里的 gap/margin 一律取这几个值 ──────
            padding: 16,
            paddingXS: 8,
            paddingSM: 12,
            paddingLG: 20,
            margin: 16,
            marginXS: 8,
            marginSM: 12,
            marginLG: 20,
            marginXXS: 4,

            // ── 语义色:与 StatusTag 注册表同源,别再各页自配 ────────────────
            colorSuccess: '#16a34a',
            colorWarning: '#d97706',
            colorError: '#dc2626',
            colorInfo: ADMIN_PRIMARY,

            // ── 中性色:偏一点点主色相,比纯灰"像被挑过的" ────────────────────
            colorBgLayout: '#f5f5f7',
            colorBorderSecondary: '#eceaf3',
            colorTextSecondary: '#5a5670',
            colorTextTertiary: '#8b87a0',

            // 数字与单号一律等宽 —— 金额、单号、哈希在列里能对齐
            fontFamilyCode: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          },
          components: {
            // 表格是后台的主界面,单独调密度
            Table: {
              headerBg: '#fafafa',
              headerColor: '#5a5670',
              cellPaddingBlock: 10,
              cellPaddingInline: 12,
              headerBorderRadius: 0,   // 表头贴着卡片边,不再切出两个圆角
              rowHoverBg: '#f7f6fc',
            },
            Card: { paddingLG: 20, headerHeight: 48, headerFontSize: 14 },
            // 标签:**统一降低视觉重量**。实机截图里一行数据挤了四种彩色标签
            // (档位 / 需审核 / 链名 / 状态),四个都在喊,眼睛不知道看哪。
            // 状态标签留色,其余靠字号与描边收敛。
            Tag: { defaultBg: '#f4f3f8', defaultColor: '#5a5670', borderRadiusSM: 6 },
            Modal: { titleFontSize: 16, headerBg: 'transparent' },
            Drawer: { footerPaddingBlock: 12 },
            Descriptions: { itemPaddingBottom: 10, titleMarginBottom: 12 },
            Form: { itemMarginBottom: 16, labelColor: '#5a5670' },
            Segmented: { itemSelectedBg: '#ffffff', trackBg: '#f0eff6' },
            Statistic: { titleFontSize: 12, contentFontSize: 20 },
            Alert: { withDescriptionPadding: '12px 16px' },
            Menu: { itemHeight: 38, itemMarginInline: 8, itemBorderRadius: 8 },
            Tabs: { horizontalItemPadding: '10px 0', titleFontSize: 13 },
          },
        }}
      >
        <App>{children}</App>
      </ConfigProvider>
    </AntdRegistry>
  );
}
