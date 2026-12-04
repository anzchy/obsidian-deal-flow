// 「弹窗与提示」页:插件命令弹出的真实对话框(写周报 / 新建项目 / 新建跟进 / 登记材料夹 / 视图更新提示)与通知文案。
// 样式不在这里写:构建时内嵌仓库根目录的 styles.css(与真实插件同一份),这里只用它的 df-* 类。全部示例数据为虚构。
// 每个弹窗有若干「状态」,可用地址参数直达:?tab=dlg&d=report&s=choose(旅程图的卡片就是这样嵌进来的)。
(function(){
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const WEEK='2026-W49 · 11-30 起', DAYS=['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05','2026-12-06'];
const COMPANIES=['示例项目子','示例项目丑','示例项目寅','示例项目寅 · 示例项目寅 (2) · 4e443730'];
const sel=(cls,opts,val,dis)=>'<select class="'+cls+'"'+(dis?' disabled':'')+'>'+opts.map(o=>{const v=Array.isArray(o)?o[0]:o,t=Array.isArray(o)?o[1]:o;return '<option value="'+esc(v)+'"'+(v===val?' selected':'')+'>'+esc(t)+'</option>'}).join('')+'</select>';
const inp=(cls,val,ph,dis)=>'<input type="text" class="'+cls+'" value="'+esc(val||'')+'" placeholder="'+esc(ph||'')+'"'+(dis?' disabled':'')+'>';
const btn=(t,cls,dis)=>'<button class="df-btn '+(cls||'')+'"'+(dis?' disabled':'')+'>'+t+'</button>';
const frame=(inner,wide,title)=>'<div class="dlg-stage"><div class="dlg-backdrop"></div><div class="modal df-modal dfx'+(wide?' df-wide':'')+'" role="dialog" aria-label="'+esc(title)+'"><div class="modal-close-button" aria-hidden="true"></div><div class="modal-content">'+inner+'</div></div></div>';
const head=(t,sub)=>'<div class="df-head"><h3 class="df-title">'+esc(t)+'</h3>'+(sub?'<div class="df-sub">'+esc(sub)+'</div>':'')+'</div>';
const msg=(t,kind)=>t?'<div class="df-msg '+(kind||'')+'">'+esc(t)+'</div>':'';

// ── 写周报 ──
// 每行:公司 / 跟进(没有→只属于项目;一条→自动归属;多条→必须选) / 类型 / 内容 / 日期
function engCtl(c,chosen,dis){
 if(c=='none')return '<div class="df-note">仅属于项目(还没有可归属的跟进)</div>';
 if(c=='one')return sel('engagement',[['','自动归到:主基金 · 初聊'],['project-only','仅项目']],chosen||'',dis);
 if(c=='many')return sel('engagement',[['','选择跟进…'],['a','主基金 · 线索 · 2026-10-01 · seed3a01'],['b','主基金 · 线索 · 2026-11-01 · seed3b02'],['project-only','仅项目']],chosen||'',dis);
 return '';
}
function rowHTML(r,dis){
 return '<div class="df-row"><div class="df-row-top">'+sel('deal',[['','选择公司…'],...COMPANIES.slice(0,3).map(c=>[c,c])],r.co,dis)+engCtl(r.eng,r.pick,dis)+'<button class="df-iconbtn del" aria-label="删除这一行" title="删除这一行"'+(dis?' disabled':'')+'>✕</button></div>'
  +'<div class="df-row-bot">'+sel('type',['进展','决策','待办'],r.type||'进展',dis)+inp('text',r.text,'这条要记什么?(一句话)',dis)+sel('day',DAYS,r.day||'2026-12-04',dis)+'</div></div>';
}
const R={
 empty:   {rows:[{co:'',eng:'',text:''}],author:'',msg:'',plan:''},
 project: {rows:[{co:'示例项目子',eng:'none',text:'甲线索初次接触'}],author:'测试员癸',msg:'',plan:''},
 auto:    {rows:[{co:'示例项目子',eng:'none',text:'甲线索初次接触'},{co:'示例项目丑',eng:'one',text:'乙电话沟通'}],author:'测试员癸',msg:'',plan:''},
 choose:  {rows:[{co:'示例项目子',eng:'none',text:'甲线索初次接触'},{co:'示例项目丑',eng:'one',text:'乙电话沟通'},{co:'示例项目寅',eng:'many',type:'待办',text:'丙约技术交流'}],author:'测试员癸',msg:'第 3 行请选跟进或「仅项目」。',plan:''},
 preview: {rows:[{co:'示例项目子',eng:'none',text:'甲线索初次接触'},{co:'示例项目丑',eng:'one',text:'乙电话沟通'},{co:'示例项目寅',eng:'many',pick:'b',type:'待办',text:'丙约技术交流'}],author:'测试员癸',msg:'',plan:'将新增 3 条事件(每条一篇事件笔记,编号在保存时生成),并写入周报:周报/2026-W49-测试员癸.md'},
 saving:  {rows:[{co:'示例项目子',eng:'none',text:'甲线索初次接触'},{co:'示例项目丑',eng:'one',text:'乙电话沟通'}],author:'测试员癸',msg:'',plan:'',busy:true},
 exists:  {rows:[{co:'示例项目丑',eng:'one',text:'不应保存'}],author:'测试员癸',msg:'「周报/2026-W49-测试员癸.md」已存在。本版本只支持首次保存,请在 Obsidian 里直接编辑它。',plan:''},
};
const RS=[['empty','空白'],['project','只属于项目'],['auto','自动归属'],['choose','需要选择 · 被拒'],['preview','预览'],['saving','保存中'],['exists','同周已存在']];
function report(s){const c=R[s]||R.empty,dis=!!c.busy;
 const body='<div class="df-body"><div class="df-field"><label class="df-label">作者 · 一人一周一篇,别人的周报不会被覆盖</label>'+inp('author',c.author,'你的名字',dis)+'</div>'
  +'<div class="df-rows">'+c.rows.map(r=>rowHTML(r,dis)).join('')+'</div>'
  +'<button class="df-add add"'+(dis?' disabled':'')+'>＋ 添加一行</button>'
  +(c.msg?'<div class="df-msg df-error deal-flow-msg">'+esc(c.msg)+'</div>':'')+(c.plan?'<div class="df-msg df-plan deal-flow-plan">'+esc(c.plan)+'</div>':'')+'</div>';
 const foot='<div class="df-foot"><span class="df-status df-hint">'+(dis?'正在保存…请不要关闭':'保存前先预览:不点保存不会写任何文件')+'</span>'+btn('预览','preview',dis)+btn(dis?'保存中…':'保存周报','df-primary save',dis)+'</div>';
 return frame(head('写周报',WEEK)+body+foot,true,'写周报');}

// ── 新建项目 ──
const D={ blank:{v:'',m:'',dup:false}, typed:{v:'示例项目辛',m:'',dup:false}, dup:{v:'示例项目丑',m:'',dup:true}, empty:{v:'',m:'项目名不能为空',dup:false} };
const DS=[['blank','空白'],['typed','已输入'],['dup','同名提示'],['empty','名称为空']];
function newDeal(s){const c=D[s]||D.blank;
 const body='<div class="df-body"><div class="df-field"><label class="df-label">公司名称</label>'+inp('',c.v,'公司名称')+'<div class="df-hint">只建一个项目笔记,不会改动你的任何文件夹。</div></div>'
  +(c.dup?'<div class="df-msg deal-flow-warning">已有相似项目:示例项目丑。再点一次「仍然新建」会新建一个独立的项目,不会合并。</div>':'')
  +(c.m?'<div class="df-msg df-error">'+esc(c.m)+'</div>':'')+'</div>';
 return frame(head('新建项目')+body+'<div class="df-foot"><span class="df-spacer"></span>'+btn('取消')+btn(c.dup?'仍然新建':'新建','df-primary')+'</div>',false,'新建项目');}

// ── 新建跟进 ──
const E={ blank:{m:''}, noFund:{m:'基金只能从「设置/基金.md」的列表里选。'}, none:{none:true} };
const ES=[['blank','选择项目与基金'],['none','还没有项目']];
function newEng(s){const c=E[s]||E.blank;
 if(c.none)return frame(head('新建跟进')+'<div class="df-body"><div class="df-hint">还没有项目。请先用「新建项目」建一个。</div></div><div class="df-foot"><span class="df-spacer"></span>'+btn('关闭')+'</div>',false,'新建跟进');
 const body='<div class="df-body"><div class="df-field"><label class="df-label">项目</label>'+sel('',[['d1','示例项目子'],['d2','示例项目丑'],['d3','示例项目寅']],'d2')+'</div>'
  +'<div class="df-field"><label class="df-label">基金 · 只能从列表选;在「设置/基金.md」里增删</label>'+sel('',['主基金','专项基金A'],'主基金')+'</div>'
  +'<div class="df-hint">新跟进从「线索」开始;阶段和结局之后只能经校验动作变化。</div></div>';
 return frame(head('新建跟进')+body+'<div class="df-foot"><span class="df-spacer"></span>'+btn('取消')+btn('新建跟进','df-primary')+'</div>',false,'新建跟进');}

// ── 登记材料夹 ──
const F={ blank:{p:'',h:'这个项目还没有登记材料夹。只记录路径,不会复制、移动或修改文件夹里的任何东西。',m:''},
 has:{p:'',h:'当前已登记:~/Documents/00_已投项目/示例项目丑(新路径会替换它;只记录路径,不会改动文件夹里的任何东西)',m:''},
 bad:{p:'/no/such/dir',h:'这个项目还没有登记材料夹。只记录路径,不会复制、移动或修改文件夹里的任何东西。',m:'路径不存在:/no/such/dir'},
 rel:{p:'abc',h:'这个项目还没有登记材料夹。只记录路径,不会复制、移动或修改文件夹里的任何东西。',m:'请填写绝对路径(以 / 开头)。'}};
const FS=[['blank','未登记'],['has','已登记 · 替换'],['bad','路径不存在'],['rel','不是绝对路径']];
function folder(s){const c=F[s]||F.blank;
 const body='<div class="df-body"><div class="df-field"><label class="df-label">项目</label>'+sel('',['示例项目子','示例项目丑','示例项目寅'],'示例项目丑')+'</div>'
  +'<div class="df-field"><label class="df-label">材料夹的绝对路径 · 在 Finder 里右键文件夹 → 拷贝为路径名</label>'+inp('',c.p,'/Users/你/Documents/…/示例项目丑')+'<div class="df-hint deal-flow-hint">'+esc(c.h)+'</div></div>'
  +(c.m?'<div class="df-msg df-error deal-flow-error">'+esc(c.m)+'</div>':'')+'</div>';
 return frame(head('登记材料夹')+body+'<div class="df-foot"><span class="df-spacer"></span>'+btn('取消')+btn('登记','df-primary')+'</div>',false,'登记材料夹');}

// ── 视图更新提示(#33)──
const diff=[['  ','filters:'],['  ','  and:'],['  ','    - file.hasTag("deal")'],['  ','views:'],['  ','  - type: table'],['  ','    name: 项目'],['  ','    order:'],['  ','      - file.name'],['  ','      - note.deal_id'],['  ','      - note.aliases'],['+ ','      - note.engagement_summary']];
const V={ one:{mod:false,diff:false}, edited:{mod:true,diff:false}, diff:{mod:false,diff:true}, confirm:{mod:true,diff:false,confirm:true} };
const VS=[['one','发现旧版'],['edited','你改过它'],['diff','查看差异'],['confirm','更新前再确认']];
function views(s){const c=V[s]||V.one;
 const item='<div class="df-item"><div class="df-item-head"><b>项目.base</b><span class="df-pill">版本 0 → 1</span>'+(c.mod?'<span class="df-pill df-warn">你改过它</span>':'')+'</div>'
  +'<div class="df-hint">新增跟进汇总列(note.engagement_summary),并加入模板版本标记。</div>'
  +(c.mod?'<div class="df-hint">这份文件和插件当初生成的不一样,更新会覆盖你的修改;旧文件会先备份为 <span class="df-mono">项目.base.bak</span>。</div>':'<div class="df-hint">更新前会先把旧文件备份为 <span class="df-mono">项目.base.bak</span>,不会静默覆盖。</div>')
  +(c.diff?'<div class="df-diff">'+diff.map(d=>'<div class="'+(d[0][0]=='+'?'add':d[0][0]=='-'?'del':'')+'">'+esc(d[0]+d[1])+'</div>').join('')+'</div>':'')
  +(c.confirm?'<div class="df-msg df-error">确定要更新「你改过」的 项目.base 吗?你的修改会被新版覆盖(旧文件已备份)。</div>':'')
  +'<div class="df-item-actions">'+(c.confirm?btn('确认更新','df-primary')+btn('取消'):btn('更新','df-primary')+btn('保留我的版本')+btn('查看差异','df-ghost'))+'</div></div>';
 return frame(head('视图有新版本','Deal Flow 升级后,下面的视图模板比你 vault 里的新。只提示,不会自动改。')+'<div class="df-body">'+item+'</div><div class="df-foot"><span class="df-status df-hint">「保留我的版本」后,同一版本不再提示</span>'+btn('稍后')+'</div>',false,'视图更新');}

// ── 通知文案(Obsidian 原生 Notice,样式不可控,这里核对措辞)──
const N=[['成功','已新建项目「示例项目辛」'],['成功','已为「示例项目辛」新建跟进:主基金 · 线索'],['成功','已为「示例项目辛」登记材料夹:~/Documents/…/示例项目辛'],['成功','已保存周报:3 条事件(周报/2026-W49-测试员癸.md)'],
 ['提醒','周报已保存,但未能记住作者名,下次需要重新填写。'],['提醒','上次保存周报时中断,已回滚 2 个未完成的文件,请重新保存。'],['失败','周报没有保存成功:已有周报正在保存,请稍后再试。'],['失败','检测到上次保存未完成的记录,请重启 Obsidian 让插件先完成恢复。']];
function notices(){return '<div class="dlg-stage dlg-notices"><div class="dlg-backdrop"></div><div class="dlg-nlist">'+N.map(n=>'<div class="dlg-notice"><span class="dlg-ntag n-'+({成功:'ok',提醒:'warn',失败:'bad'}[n[0]])+'">'+n[0]+'</span>'+esc(n[1])+'</div>').join('')+'</div></div>';}

const DLG=[
 ['report','写周报','命令:写周报',RS,report],['deal','新建项目','命令:新建项目',DS,newDeal],['eng','新建跟进','命令:新建跟进',ES,newEng],
 ['folder','登记材料夹','命令:登记材料夹',FS,folder],['views','视图更新','启动时发现旧版 .base(#33)',VS,views],['notice','通知文案','Notice',[['all','全部']],notices]];
const q=new URLSearchParams(location.search);
let st={d:q.get('d')||'report',s:q.get('s')||null};
function cur(){const m=DLG.find(x=>x[0]==st.d)||DLG[0];const s=st.s&&m[3].some(x=>x[0]==st.s)?st.s:m[3][0][0];return {m,s}}
const CSS=`.dlg-wrap{max-width:1040px;margin:0 auto}
.dlg-sub{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0 0 10px}.dlg-sub .t{padding:3px 12px;border-radius:999px;cursor:pointer;color:var(--muted);border:1px solid var(--border);font-size:12px}.dlg-sub .t.on{background:var(--field);color:var(--text);border-color:var(--faint)}
.dlg-sub.states .t{border-style:dashed}.dlg-sub.states .t.on{border-style:solid}.dlg-cap{color:var(--faint);font-size:12px;margin:0 0 14px}
.dlg-stage{position:relative;min-height:540px;display:flex;align-items:flex-start;justify-content:center;padding:36px 20px;border:1px solid var(--border);border-radius:12px;overflow:hidden;background:var(--surface)}
.dlg-backdrop{position:absolute;inset:0;background:repeating-linear-gradient(0deg,transparent 0 31px,color-mix(in srgb,var(--text) 5%,transparent) 31px 32px);opacity:.7}
.dlg-stage .modal{position:relative;background:var(--bg);width:var(--dialog-width);max-width:100%;box-shadow:0 0 0 .5px color-mix(in srgb,var(--text) 14%,transparent),0 12px 32px color-mix(in srgb,var(--text) 14%,transparent)}
.dlg-stage .modal-close-button{position:absolute;top:12px;right:12px;width:24px;height:24px;color:var(--muted);cursor:pointer}.dlg-stage .modal-close-button::before{content:"✕";font-size:13px}
.dlg-nlist{position:relative;display:flex;flex-direction:column;gap:10px;align-items:flex-start}.dlg-notice{background:var(--text);color:var(--bg);border-radius:6px;padding:8px 14px;font-size:13px;max-width:560px;box-shadow:0 6px 20px rgba(0,0,0,.2)}
.dlg-ntag{font-size:11px;margin-right:8px;padding:1px 6px;border-radius:999px;background:color-mix(in srgb,var(--bg) 22%,transparent)}
.dlg-sheet{display:flex;gap:18px;flex-wrap:wrap;margin-top:18px;color:var(--muted);font-size:12px}.dlg-sheet b{color:var(--text);font-weight:600}
/* 原型把 Obsidian 变量接到原型 token;这里只做别名,真实插件里由 Obsidian 主题提供 */
.dfx{--text-normal:var(--text);--text-muted:var(--muted);--text-faint:var(--faint);--background-primary:var(--bg);--background-secondary:var(--surface);--background-primary-alt:var(--field);--background-modifier-hover:var(--hover);--background-modifier-border:var(--border);--background-modifier-border-focus:var(--faint);--interactive-accent:var(--accent);--interactive-accent-hover:var(--accent);--text-on-accent:var(--on-accent);--df-ok:var(--ok)}
@media(prefers-color-scheme:dark){.dfx{--df-warn:#e3b45a;--df-bad:#f07a74}}
body.embed .dlg-sub,body.embed .dlg-cap,body.embed .dlg-sheet{display:none}body.embed .dlg-stage{border:0;border-radius:0;min-height:100vh;padding-top:28px}`;
function render(){const {m,s}=cur();
 const tabs=DLG.map(x=>'<span class="t'+(x[0]==m[0]?' on':'')+'" data-dlg="'+x[0]+'">'+x[1]+'</span>').join('');
 const states=m[3].length>1?'<div class="dlg-sub states"><span class="mini" style="color:var(--faint);font-size:12px">状态</span>'+m[3].map(x=>'<span class="t'+(x[0]==s?' on':'')+'" data-dst="'+x[0]+'">'+x[1]+'</span>').join('')+'</div>':'';
 return '<div class="dlg-wrap"><div class="bar"><b>弹窗与提示</b><small style="color:var(--faint)">插件命令真正会弹出的窗口 · 样式即仓库根目录 styles.css</small></div><div class="dlg-sub">'+tabs+'</div>'+states+'<div class="dlg-cap">'+esc(m[2])+'</div>'+m[4](s)
  +'<div class="dlg-sheet"><span><b>规范</b> DESIGN.md §10</span><span>控件高 30 · 圆角 6 · 弹层圆角 10 · 一个阴影</span><span>每个弹窗最多一个主按钮</span><span>失败写在弹窗里,草稿保留</span></div></div>';}
function bind(root){root.addEventListener('click',e=>{const a=e.target.closest('[data-dlg]'),b=e.target.closest('[data-dst]');
 if(a){st={d:a.dataset.dlg,s:null};window.render&&window.render();return}
 if(b){st.s=b.dataset.dst;window.render&&window.render()}})}
(window.PAGES=window.PAGES||{}).dlg={css:CSS,render,bind,state:()=>st};
})();
