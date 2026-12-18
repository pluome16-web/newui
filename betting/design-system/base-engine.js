/* ============================================================
   FGG · base-engine.js  —  公共基座 · 通用脚本层
   依赖 base-tokens.css / base-components.css。
   模块化 + 存在性守卫：页面有什么元素就启用什么模块，
   普通内容页无需 #stage 也能获得 主题/光雾/进场/计数/弹窗/Toast。
   用法：<script src="base/base-engine.js" defer></script>
   ============================================================ */
(function(){
'use strict';
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>[...r.querySelectorAll(s)];
const root=document.documentElement;
const RM=matchMedia('(prefers-reduced-motion:reduce)').matches;
const readC=n=>getComputedStyle(root).getPropertyValue(n).trim();

/* ============ 主题切换（皮肤 / 日夜） ============ */
$$('.sw').forEach(b=>b.addEventListener('click',()=>{
  root.dataset.scheme=b.dataset.scheme;
  $$('.sw').forEach(x=>x.classList.toggle('on',x===b));
  setTimeout(refreshMesh,50);
}));
const modeBtn=$('#modeBtn');
if(modeBtn)modeBtn.addEventListener('click',()=>{
  const n=root.dataset.mode==='night';root.dataset.mode=n?'day':'night';
  modeBtn.textContent=n?'☀️':'🌙';setTimeout(refreshMesh,50);
});

/* ============ 反应式光雾（存在 #mesh 才启用） ============ */
let refreshMesh=()=>{};
const cv=$('#mesh');
if(cv){
  const cx=cv.getContext('2d');let W,H,DPR,cols=[];
  let blobs=[
    {x:.15,y:.60,r:.42,sx:.00006,sy:.00005,px:0.4,py:1.1,c:1},
    {x:.84,y:.66,r:.46,sx:.00005,sy:.00006,px:2.2,py:0.3,c:0},
    {x:.55,y:.92,r:.40,sx:.00006,sy:.00005,px:4.0,py:2.5,c:2},
    {x:.72,y:.44,r:.30,sx:.00005,sy:.00007,px:1.2,py:3.4,c:2},
    {x:.30,y:.40,r:.26,sx:.00006,sy:.00005,px:5.1,py:0.8,c:1},
  ];
  const sizeC=()=>{DPR=Math.min(devicePixelRatio||1,2);W=cv.width=innerWidth*DPR;H=cv.height=innerHeight*DPR;
    cv.style.width=innerWidth+'px';cv.style.height=innerHeight+'px';};
  refreshMesh=()=>{cols=[readC('--g1'),readC('--g2'),readC('--g3')];};
  sizeC();refreshMesh();
  let mx=.5,my=.5,tmx=.5,tmy=.5,t0=0;
  addEventListener('mousemove',e=>{tmx=e.clientX/innerWidth;tmy=e.clientY/innerHeight;});
  const draw=t=>{const dt=t-t0;t0=t;mx+=(tmx-mx)*.05;my+=(tmy-my)*.05;
    cx.clearRect(0,0,W,H);cx.globalCompositeOperation='lighter';
    blobs.forEach(b=>{b.px+=b.sx*dt;b.py+=b.sy*dt;
      const bx=(b.x+Math.sin(b.px)*.16+(mx-.5)*.06)*W;
      const by=(b.y+Math.cos(b.py)*.16+(my-.5)*.06)*H;
      const rr=b.r*Math.min(W,H);const g=cx.createRadialGradient(bx,by,0,bx,by,rr);
      const col=cols[b.c]||'#4060ff';
      g.addColorStop(0,col+'cc');g.addColorStop(.5,col+'44');g.addColorStop(1,col+'00');
      cx.fillStyle=g;cx.beginPath();cx.arc(bx,by,rr,0,6.2832);cx.fill();});
    requestAnimationFrame(draw);};
  if(!RM)requestAnimationFrame(draw);else draw(0);
  addEventListener('resize',()=>{sizeC();if(window.__fggMeasure)window.__fggMeasure();});
}

/* ============ 磁吸按钮 ============ */
if(matchMedia('(hover:hover)').matches)$$('.mag').forEach(b=>{
  b.addEventListener('mousemove',e=>{const r=b.getBoundingClientRect();
    b.style.transform=`translate(${(e.clientX-r.left-r.width/2)*.25}px,${(e.clientY-r.top-r.height/2)*.35}px)`;});
  b.addEventListener('mouseleave',()=>b.style.transform='');
});

/* ============ 进场（常规页 .reveal） ============ */
if('IntersectionObserver' in window){
  const io=new IntersectionObserver(es=>es.forEach(e=>{
    if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target);}}),{threshold:.14});
  $$('.reveal').forEach(el=>io.observe(el));
}

/* ============ 数字滚动 [data-c] ============ */
function runCounter(el){
  if(el._done)return;el._done=1;
  const end=parseFloat(el.dataset.c),dec=+(el.dataset.dec||0),suf=el.dataset.suf||'',t0=performance.now();
  const hasEm=el.querySelector('em');
  (function step(t){const p=Math.min((t-t0)/1500,1),e=1-Math.pow(1-p,3),v=end*e;
    const txt=(dec?v.toFixed(dec):Math.round(v).toLocaleString('en-US'))+suf;
    if(hasEm){el.childNodes[0].nodeValue=(dec?v.toFixed(dec):Math.round(v));}else el.textContent=txt;
    if(p<1)requestAnimationFrame(step);})(t0);
}
if('IntersectionObserver' in window){
  const cio=new IntersectionObserver(es=>es.forEach(e=>{
    if(e.isIntersecting){runCounter(e.target);cio.unobserve(e.target);}}),{threshold:.6});
  $$('[data-c]').forEach(el=>cio.observe(el));
}

/* ============ 预加载（存在 #pre 才启用） ============ */
const pre=$('#pre');
if(pre){
  let pv=0;const preNum=$('#preNum'),preBar=$('#preBar');
  const T=setInterval(()=>{pv+=Math.random()*11+3;if(pv>=100){pv=100;clearInterval(T);
      setTimeout(()=>{pre.classList.add('done');if(window.__fggReady)window.__fggReady();},420);}
    if(preNum)preNum.textContent=Math.floor(pv);if(preBar)preBar.style.width=pv+'%';},95);
}

/* ============ Toast（全局） ============ */
const toastEl=$('.toast')||$('.auth-toast');
window.fggToast=function(msg){
  if(!toastEl)return;if(msg)toastEl.textContent=msg;
  toastEl.classList.add('show');clearTimeout(toastEl._h);
  toastEl._h=setTimeout(()=>toastEl.classList.remove('show'),1900);
};

/* ============ 登录 / 注册弹窗（存在 #auth 才启用） ============ */
const auth=$('#auth');
if(auth){
  const authTabs=$('#authTabs'),cta=$('#cta');let ctaDismissed=false;
  const setTab=t=>{const reg=t==='reg';
    if(authTabs)authTabs.classList.toggle('reg',reg);
    $$('#authTabs button').forEach(b=>b.classList.toggle('on',b.dataset.tab===t));
    const fl=$('#fLogin'),fr=$('#fReg');
    if(fl)fl.classList.toggle('on',!reg);if(fr)fr.classList.toggle('on',reg);
    const tt=$('#authTitle'),sb=$('#authSub');
    if(tt)tt.textContent=reg?'创建账号':'欢迎回来';
    if(sb)sb.textContent=reg?'加入 FGG，即刻开玩':'登录你的 FGG 账户';};
  const open=t=>{auth.classList.add('open');setTab(t||'login');
    document.body.style.overflow='hidden';if(cta)cta.classList.add('hide');};
  const close=()=>{auth.classList.remove('open');document.body.style.overflow='';
    if(cta&&!ctaDismissed)cta.classList.remove('hide');};
  window.fggAuth=open;
  document.addEventListener('click',e=>{
    const a=e.target.closest('[data-auth]');if(a){e.preventDefault();open(a.dataset.auth==='reg'?'reg':'login');return;}
    const tb=e.target.closest('[data-tab]');if(tb){setTab(tb.dataset.tab);return;}
    if(e.target.closest('[data-close]'))close();
  });
  addEventListener('keydown',e=>{if(e.key==='Escape'&&auth.classList.contains('open'))close();});
  $$('.eye').forEach(b=>b.addEventListener('click',()=>{const i=document.getElementById(b.dataset.eye);
    if(!i)return;const show=i.type==='password';i.type=show?'text':'password';b.textContent=show?'🙈':'👁';b.style.opacity=show?1:.7;}));
  const rpw=$('#rpw'),pwStr=$('#pwStr');
  if(rpw&&pwStr)rpw.addEventListener('input',()=>{const v=rpw.value;let s=0;
    if(v.length>=8)s++;if(/[A-Za-z]/.test(v)&&/\d/.test(v))s++;if(/[^A-Za-z0-9]/.test(v))s++;if(v.length>=12)s++;
    pwStr.className='pw-str'+(v?' lv'+Math.min(s||1,4):'');});
  const agreeChk=$('#agreeChk'),regSubmit=$('#regSubmit');
  if(agreeChk&&regSubmit)agreeChk.addEventListener('change',()=>{regSubmit.disabled=!agreeChk.checked;});
  ['fLogin','fReg'].forEach(id=>{const f=document.getElementById(id);if(!f)return;
    f.addEventListener('submit',e=>{e.preventDefault();
      if(id==='fReg'&&agreeChk&&!agreeChk.checked){f.classList.remove('shake');void f.offsetWidth;f.classList.add('shake');return;}
      window.fggToast&&window.fggToast('✓ 演示样稿 · 表单未接入后端');});});
  const ctaX=$('#ctaX');if(ctaX&&cta)ctaX.addEventListener('click',()=>{ctaDismissed=true;cta.classList.add('hide');});
}

/* ============ 分幕横向/纵向引擎（存在 #stage + #track 才启用） ============ */
const stage=$('#stage'),track=$('#track'),spacer=$('#spacer');
if(stage&&track){
  const isMobile=matchMedia('(max-width:900px)').matches;
  const acts=$$('.act',stage);const N=acts.length;
  let vw=innerWidth,vh=innerHeight,maxScroll=1,cur=0,tgt=0,active=-1;
  let axis=root.dataset.axis||'x';
  const measure=()=>{vw=innerWidth;vh=innerHeight;
    if(isMobile){if(spacer)spacer.style.height='0';return;}
    if(spacer)spacer.style.height=(N*vh)+'px';maxScroll=(N-1)*vh;};
  window.__fggMeasure=measure;
  const titles=$$('[data-hud-title]').length?$$('[data-hud-title]').map(x=>x.dataset.hudTitle):null;
  const updUI=i=>{
    const hc=$('#hCur');if(hc)hc.textContent='0'+(i+1);
    const ht=$('#hTtl');if(ht&&titles)ht.textContent=titles[i]||'';
    $$('#constel .node').forEach((n,k)=>{n.classList.toggle('on',k===i);n.classList.toggle('past',k<i);});
    $$('#topnav a').forEach((a,k)=>a.classList.toggle('on',k===i));
  };
  const axisBtn=$('#axisBtn'),hintTxt=$('.hint');
  const setAxis=a=>{axis=a;root.dataset.axis=a;
    if(axisBtn){axisBtn.classList.toggle('axon',a==='y');axisBtn.textContent=a==='y'?'⇆':'⇅';
      axisBtn.title=a==='y'?'切换为横向浏览':'切换为纵向浏览';}
    if(hintTxt&&hintTxt.lastChild)hintTxt.lastChild.nodeValue=a==='y'?'拖动 · 滚动 纵向探索':'拖动 · 滚动 横向探索';};
  if(axisBtn)axisBtn.addEventListener('click',()=>setAxis(axis==='x'?'y':'x'));
  // 逐幕激活钩子：页面可定义 window.__fggActivate(i)
  const activate=i=>{const act=acts[i];if(!act||act._on)return;act._on=1;
    act.querySelectorAll('[data-c]').forEach(runCounter);
    if(window.__fggActivate)window.__fggActivate(i,act);};
  const frame=()=>{
    if(!isMobile){
      const ratio=Math.max(0,Math.min(1,scrollY/maxScroll)),span=N-1;
      const X=axis==='x',unit=X?vw:vh;
      tgt=-ratio*span*unit;cur+=(tgt-cur)*.09;
      track.style.transform=X?`translate3d(${cur}px,0,0)`:`translate3d(0,${cur}px,0)`;
      acts.forEach((act,i)=>{const off=i*unit+cur,tn=off/unit,at=Math.abs(tn);
        const inn=act.querySelector('.act-in')||act.firstElementChild;
        if(inn){inn.style.opacity=Math.max(0,1-at*1.35);inn.style.transform=`scale(${1-at*.05})`;}
        act.querySelectorAll('[data-par]').forEach(el=>{const d=-tn*parseFloat(el.dataset.par)*unit*(X?1.15:1);
          el.style.transform=X?`translateX(${d}px)`:`translateY(${d}px)`;});});
      const ai=Math.round(ratio*span);
      if(ai!==active){active=ai;updUI(ai);activate(ai);}
    }
    requestAnimationFrame(frame);
  };
  measure();requestAnimationFrame(frame);
  addEventListener('resize',measure);
  // 跳转
  document.addEventListener('click',e=>{const g=e.target.closest('[data-go]');
    if(g){e.preventDefault();const i=+g.dataset.go;scrollTo({top:i*vh,behavior:'smooth'});}});
  addEventListener('keydown',e=>{
    if(e.key==='ArrowRight'||e.key==='ArrowDown'){e.preventDefault();scrollTo({top:Math.min(active+1,N-1)*vh,behavior:'smooth'});}
    if(e.key==='ArrowLeft'||e.key==='ArrowUp'){e.preventDefault();scrollTo({top:Math.max(active-1,0)*vh,behavior:'smooth'});}});
  if(isMobile&&'IntersectionObserver' in window){
    const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){
      const i=acts.indexOf(e.target);updUI(i);activate(i);}}),{threshold:.4});
    acts.forEach(a=>io.observe(a));
  }
}

/* ============ 分段 Tab 自动指示器 ============ */
$$('.seg').forEach(seg=>{
  const ind=seg.querySelector('.ind');if(!ind)return;
  const btns=[...seg.querySelectorAll('button')];
  const mv=b=>{ind.style.left=b.offsetLeft+'px';ind.style.width=b.offsetWidth+'px';};
  btns.forEach(b=>b.addEventListener('click',()=>{btns.forEach(x=>x.classList.toggle('on',x===b));mv(b);
    if(seg.dataset.seg)window.dispatchEvent(new CustomEvent('seg:'+seg.dataset.seg,{detail:btns.indexOf(b)}));}));
  const cur=seg.querySelector('button.on')||btns[0];
  if(cur){requestAnimationFrame(()=>mv(cur));setTimeout(()=>mv(cur),90);addEventListener('resize',()=>mv(seg.querySelector('button.on')||btns[0]));}
});

/* ============ FAQ 手风琴 ============ */
$$('.faq').forEach(faq=>faq.addEventListener('click',e=>{
  const q=e.target.closest('.q');if(!q)return;const item=q.closest('.item');if(!item)return;
  const wasOpen=item.classList.contains('open');
  if(!faq.dataset.multi)faq.querySelectorAll('.item.open').forEach(i=>i.classList.remove('open'));
  item.classList.toggle('open',!wasOpen);
}));

/* ============ 下拉菜单 [data-menu] ============ */
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-menu]');
  if(t){e.preventDefault();const m=document.getElementById(t.dataset.menu);
    if(m){const willOpen=!m.classList.contains('open');
      $$('.menu.open').forEach(x=>x.classList.remove('open'));m.classList.toggle('open',willOpen);}return;}
  if(!e.target.closest('.menu'))$$('.menu.open').forEach(x=>x.classList.remove('open'));
});

})();
