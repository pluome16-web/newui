'use client';
import type { ReactNode } from 'react';
import { Button, Typography } from 'antd';
import { AdminEmpty, AdminTable } from './index';
import { COL, COL_NAME, COL_NOTE } from '@/lib/adminColumnWidths';
import { excludedGameRows, type CatalogGame, type ExcludedGameRow } from '@/lib/excludedGamesSpec';

const { Text } = Typography;

/**
 * **排除名单的「当前名单」列表**(T101,2026-09-09 PO 实机提)。返水排除名单与
 * 打码排除名单两页共用 —— 两份名单是姊妹功能,运营会并排看,长得不一样比长得不好看更糟。
 * 形态照场馆页的「游戏例外」板块(那是先例)。
 *
 * 🔴 **行从 `codes`(值)来,不从 `games`(选项)来。** 改造前是靠多选下拉把值渲染成标签,
 * 而标签名字要去目录里查、目录又是点开下拉才加载的 —— ⚠️ **勘误(2026-09-09)**:这里原写
 * 「目录没加载或那款已下架时,那条排除在界面上就不存在了」,**实测是假的**(rc-select 会拿
 * 值本身当标签,显示成裸码)。真正的毛病是**那个裸码没有身份也没有说明**:「还没加载」与
 * 「已经不在目录里」长得一模一样,而后者要运营动手。完整取证与三条毛病见 `lib/excludedGamesSpec`
 * 的文件头。判定在那个纯层(无 IO、有单测),这里只把它画出来。
 *
 * **计数与行数同源**:那句「共 N 款」取的就是这张表的 `rows.length`,不是 `codes.length` ——
 * 各算一遍的形态正是 PO 撞到的观感(说 3 款、列 2 行)。
 *
 * **「被排除会怎样」由调用方给**(`effectNote`):返水与打码的语义不同(前者算流水不返水、
 * 后者返水照返不推打码),写成一句通用的话必然有一页是错的。
 */
export function ExcludedGamesList({ codes, games, effectNote, emptyText, onRemove }: {
  /** 排除名单此刻的值。**这就是行的来源。** */
  codes: readonly string[];
  /** 整份游戏目录;`null` = 还没加载(**不影响列几行**,只影响显不显示得出游戏名)。 */
  games: readonly CatalogGame[] | null;
  /** 这一页「被排除会怎样」的说明。两页各写各的,不许合并成一句。 */
  effectNote: ReactNode;
  /** 名单空着时说一句人话(这一页的排除名单是什么、空着意味着什么)。 */
  emptyText: string;
  onRemove: (code: string) => void;
}) {
  const rows = excludedGameRows(codes, games);

  // 列宽一律走档位(`adminColumnWidths`),`scroll.x` = 各列宽之和(admin-design)。
  const W = { game: COL_NAME, code: COL.shortId, note: COL_NOTE, ops: COL.ops(1) } as const;
  const scrollX = W.game + W.code + W.note + W.ops;

  const columns = [
    {
      // 恒定渲染一个元素(admin-design:一格里元素个数随数据变 = 行高逐行不同)。
      // 三档说的是三件不同的事,别合并:有名字 / 目录还没加载 / 目录里没有这个码。
      title: '游戏', key: 'game', width: W.game, ellipsis: true,
      render: (_: unknown, r: ExcludedGameRow) => {
        if (r.name !== null) return <span>{r.name}</span>;
        return r.catalogLoaded
          ? <Text type="warning">已不在游戏目录里</Text>
          : <Text type="secondary">游戏目录还没加载</Text>;
      },
    },
    {
      // 🔴 **游戏码这一格任何情况下都画得出来** —— 它不依赖目录。目录没加载、
      // 那款已下架时,运营能看到的就是它,而那条排除仍然在生效。
      title: '游戏码', key: 'code', width: W.code, ellipsis: true,
      render: (_: unknown, r: ExcludedGameRow) => <Text code>{r.code}</Text>,
    },
    {
      title: '被排除会怎样', key: 'note', width: W.note,
      render: (_: unknown, r: ExcludedGameRow) => (
        r.catalogLoaded && !r.inCatalog
          ? <Text type="warning">这个码已不在游戏目录里 —— 这条排除仍然留着,那款游戏一旦回到目录就立刻生效。要撤掉就点右边的移除。</Text>
          : effectNote
      ),
    },
    {
      title: '操作', key: 'ops', width: W.ops, fixed: 'right' as const,
      render: (_: unknown, r: ExcludedGameRow) => (
        <Button type="link" size="small" danger onClick={() => onRemove(r.code)}>移除</Button>
      ),
    },
  ];

  return (
    <>
      {/* 计数**独立成行**放在表格上方(它是这张表的说明,不是上一句提示的尾巴):
          行内跟在「加完记得保存」后面时,两句话会连成一串读不断。 */}
      <div style={{ marginBottom: 8 }}><Text type="secondary">共 {rows.length} 款</Text></div>
      <AdminTable<ExcludedGameRow>
        ghost rowKey="code" dataSource={rows} columns={columns}
        // 名单是几款到几十款,不分页 —— 翻页会让「共 N 款」与看得见的行对不上。
        pagination={false}
        scroll={{ x: scrollX }}
        locale={{ emptyText: <AdminEmpty text={emptyText} /> }}
      />
    </>
  );
}
