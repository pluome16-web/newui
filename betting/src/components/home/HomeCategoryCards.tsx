import Link from 'next/link';
import { RightOutlined } from '@/components/ui/icons';
import { FloorIcon } from '@/components/lobby/FloorIcon';
import { floorGrad } from '@/components/lobby/FloorArt';
import { FloorIllu, hasFloorIllu } from '@/components/lobby/FloorIllu';
import type { HomeCategoryCard, HomeHalls } from '@/lib/homePageSpec';

/**
 * 手机首页「游戏大厅」入口(2026-09-21 NFGG,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html` 的 `catsHtml`)。
 * **只在手机出现**(页面用 `lg:hidden` 的容器包着)。
 *
 * 版面:区块头(`游戏大厅 · N 个厅 · 全部 M 款 ›`)+ 第 1 张竖长大卡(跨两行)+ 右边两张横卡 + 第 4 张起横滑 84px 小块。
 *
 * 勘误(2026-09-21,推翻 2026-09-20 晚那一版):原来是「玻璃卡 + 线稿插画」,PO 明确
 * **不能继续用不相关占位插画** —— 现在三张大块的底图是**该厅热度最高那款游戏的真实封面**(`coverUrl`,
 * 口径在纯层 `coverOf`);取不到封面才回落到分类渐变 + 半透明线稿图案。
 * 84px 小块**恒用渐变 + 图案**:图缩到 84px 只剩一团色块,四块并排糊成一片(设计稿原话)。
 *
 * 清单与尺寸由纯层 `categoryCards` 推出来,**这里不认识任何分类名**;渐变色表在 `lobby/FloorArt`
 * (它是内容,不随昼夜与换肤变;首页链里不许出现字面色值)。落点是分类页 `/games/category/<id>`(真实路由跳转)。
 */
export function HomeCategoryCards({ cards, halls }: { cards: HomeCategoryCard[]; halls: HomeHalls }) {
  if (cards.length === 0) return null;
  const big = cards.filter((c) => c.size !== 'small');
  const mini = cards.filter((c) => c.size === 'small');
  return (
    <section aria-label="游戏大厅" className="grid gap-[9px]">
      <div className="nfgg-sech">
        <h2>游戏大厅</h2>
        <span className="s">{halls.count} 个厅</span>
        <Link href="/games" className="more">
          全部 <span className="font-mono tabular-nums">{halls.total.toLocaleString('en-US')}</span> 款
          <RightOutlined aria-hidden />
        </Link>
      </div>

      <div className="nfgg-cats" data-n={big.length}>
        {big.map((c) => <Tile key={c.id} c={c} />)}
      </div>

      {mini.length > 0 && (
        <div className="nfgg-strip">
          {mini.map((c) => <Mini key={c.id} c={c} />)}
        </div>
      )}
    </section>
  );
}

const label = (c: HomeCategoryCard) => `${c.title},共 ${c.total} 款`;
const count = (n: number) => `${n.toLocaleString('en-US')} 款`;

function Tile({ c }: { c: HomeCategoryCard }) {
  // **有插画的厅一律出插画,不用那张自动挑的游戏封面**(2026-09-23,PO 定「和原型一模一样」)。
  // 判据不是「有没有图」,是「这张图是谁定的」:`coverUrl` 是服务端**按热度自动挑**的一款游戏缩略图
  // (`homePageSpec.coverOf`),**不是运营配的资产** —— 拿一张随机游戏截图盖掉专门画的厅插画,
  // 是用启发式换掉设计。设计稿的演示面板也印证了这点:封面那一档默认是「无运营图」,
  // 有图那一档标着「压测图(试白字遮罩)」。
  // 运营自建的分类没有插画,仍然吃那张自动封面 —— 那里图比一块纯渐变好。
  const img = !!c.coverUrl && !hasFloorIllu(c.iconKey);
  return (
    <Link
      href={c.href}
      className="nfgg-cat"
      data-size={c.size}
      data-img={img}
      aria-label={label(c)}
      // 有图用图,没图用这个厅的分类渐变(内容,不跟主题色走)
      style={img ? { backgroundImage: `url("${c.coverUrl}")` } : { background: floorGrad(c.iconKey, 150) }}
    >
      {/* 彩色插画与线性图标是**两套,不是替换**(设计稿原注):内置厅出插画,
          运营自建的分类没有 key、仍走线性图标当底纹 —— 版面照样成立。
          有运营上传的封面图时两套都不画(CSS 里 `[data-img="true"]` 管),图与插画叠起来发灰。 */}
      {hasFloorIllu(c.iconKey)
        ? <span className="nfgg-illu" aria-hidden><FloorIllu iconKey={c.iconKey} /></span>
        : <span className="nfgg-art" aria-hidden><FloorIcon iconKey={c.iconKey} /></span>}
      <span className="t">{c.title}</span>
      <span className="n">{count(c.total)}</span>
    </Link>
  );
}

function Mini({ c }: { c: HomeCategoryCard }) {
  return (
    <Link href={c.href} className="nfgg-mini" aria-label={label(c)} style={{ background: floorGrad(c.iconKey, 145) }}>
      {hasFloorIllu(c.iconKey)
        ? <span className="nfgg-illu" aria-hidden><FloorIllu iconKey={c.iconKey} /></span>
        : <span className="nfgg-art" aria-hidden><FloorIcon iconKey={c.iconKey} /></span>}
      <b>{c.title}</b>
      <span>{count(c.total)}</span>
    </Link>
  );
}
