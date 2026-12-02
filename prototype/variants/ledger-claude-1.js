// 核心想法:像通讯录一样的「公司名册」+ 常驻右侧的完整档案页(master-detail,不用抽屉);名册按"需要你处理"排在最前。
(function(){
let pick=null,flt='all',q='',keepFocus=false;
const urgent=d=>eOf(d.id).filter(isStale);
const groups=()=>{const L=deals.filter(d=>(q?d.name.includes(q):true));
 const g={'需要你处理(有超期未动的跟进)':[], '进行中':[], '已投':[], '已结束(放弃/观察池)':[]};
 L.forEach(d=>{const E=eOf(d.id);
  if(urgent(d).length)g['需要你处理(有超期未动的跟进)'].push(d);
  else if(E.some(e=>!e.outcome))g['进行中'].push(d);
  else if(E.some(e=>e.outcome=='已投'))g['已投'].push(d);
  else g['已结束(放弃/观察池)'].push(d)});
 return g};
const prog=e=>e.outcome?'<span class="pill s-'+e.outcome+'">'+e.outcome+'</span>':'<span class=cl-prog>'+STAGES.map((s,i)=>'<i class="'+(i<=STAGES.indexOf(e.stage)?'on':'')+'" title="'+s+'"></i>').join('')+'</span> <span class=mini>'+e.stage+'</span>';
function list(){const G=groups();return Object.keys(G).filter(k=>G[k].length&&(flt=='all'||(flt=='urgent'&&k[0]=='需')||(flt=='doing'&&k=='进行中')||(flt=='done'&&k[0]!='需'&&k!='进行中'))).map(k=>'<div class=cl-gh>'+k+' <span>'+G[k].length+'</span></div>'+G[k].map(d=>'<div class="cl-row'+(d.id==pick?' on':'')+'" data-pick='+d.id+'><b>'+esc(d.name)+'</b><span>'+eOf(d.id).map(e=>'<i class="dot '+(isStale(e)?'bad':e.outcome=='已投'?'ok':'')+'"></i>').join('')+'</span></div>').join('')).join('')||'<div class=mini style="padding:14px">没有匹配的公司</div>'}
function detail(){const d=D_(pick);if(!d)return '<div class=cl-empty><div style="font-size:15px;font-weight:600">选一家公司,看它的全部情况</div><div class=mini>跟进、最近动态和材料夹都在这一页</div></div>';
 const E=eOf(d.id),ev=evOfDeal(d.id).slice(0,8);
 return '<div class=cl-hd><div><h2>'+esc(d.name)+'</h2><div class=mini>'+E.length+' 条跟进 · 最近一次 '+(lastDeal(d.id)||'—')+'</div></div><span style="flex:1"></span><button data-f='+d.id+'>打开材料夹</button><button data-id='+d.id+'>更多操作…</button></div>'
 +'<div class=h>跟进</div>'+E.map(e=>'<div class="cl-eng'+(isStale(e)?' stale':'')+'"><div class=cl-e1><b>'+esc(e.fund)+'</b>'+prog(e)+'<span style="flex:1"></span>'+(isStale(e)?'<span class=stale>已 '+days(lastEng(e))+' 天没动</span>':'<span class=mini>最近 '+lastEng(e)+'</span>')+'</div>'+(e.reason?'<div class=mini>放弃原因:'+esc(e.reason)+'</div>':'')+'</div>').join('')
 +'<div class=h>最近动态</div>'+(ev.map(x=>'<div class=ent><small>'+x.day+' · '+x.type+' · '+(x.eng?esc(E_(x.eng).fund):'仅项目')+'</small><br>'+esc(x.text)+'</div>').join('')||'<div class=mini>还没有记录</div>')}
VARIANTS.ledger['claude-1']={name:'公司名册',
css:`.v-claude-1{display:grid;grid-template-columns:300px 1fr;gap:0;border:1px solid var(--border);border-radius:16px;overflow:hidden;min-height:560px;background:var(--bg)}
.v-claude-1 .cl-l{border-right:1px solid var(--border);background:var(--surface);padding:12px 0;overflow:auto;max-height:calc(100vh - 170px)}
.v-claude-1 .cl-top{padding:0 12px 10px}.v-claude-1 .cl-top input{width:100%;margin-bottom:8px}
.v-claude-1 .cl-f{display:flex;gap:6px;flex-wrap:wrap}.v-claude-1 .cl-f span{font-size:11px;padding:2px 9px;border-radius:999px;border:1px solid var(--border);cursor:pointer;color:var(--muted)}.v-claude-1 .cl-f span.on{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}
.v-claude-1 .cl-gh{font-size:11px;color:var(--faint);padding:12px 14px 4px;font-weight:600}.v-claude-1 .cl-gh span{font-weight:400;margin-left:4px}
.v-claude-1 .cl-row{display:flex;align-items:center;justify-content:space-between;padding:7px 14px;cursor:pointer;gap:8px}.v-claude-1 .cl-row:hover{background:var(--hover)}.v-claude-1 .cl-row.on{background:var(--field);box-shadow:inset 3px 0 var(--accent)}.v-claude-1 .cl-row b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.v-claude-1 .dot{display:inline-block;width:7px;height:7px;border-radius:50%;border:1.5px solid var(--faint);margin-left:3px}.v-claude-1 .dot.bad{background:var(--bad);border-color:var(--bad)}.v-claude-1 .dot.ok{background:var(--ok);border-color:var(--ok)}
.v-claude-1 .cl-r{padding:22px 26px;overflow:auto;max-height:calc(100vh - 170px)}.v-claude-1 .cl-hd{display:flex;gap:8px;align-items:center;margin-bottom:6px}.v-claude-1 .cl-hd h2{margin:0;font-size:22px;letter-spacing:-.01em}
.v-claude-1 .cl-eng{border:1px solid var(--border);border-radius:12px;padding:10px 12px;margin:8px 0;background:var(--surface)}.v-claude-1 .cl-eng.stale{border-color:var(--bad)}.v-claude-1 .cl-e1{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.v-claude-1 .cl-prog{display:inline-flex;gap:3px}.v-claude-1 .cl-prog i{width:18px;height:5px;border-radius:3px;background:var(--border)}.v-claude-1 .cl-prog i.on{background:var(--accent)}
.v-claude-1 .cl-empty{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--muted);min-height:400px}`,
render(){if(!pick){const u=deals.find(d=>urgent(d).length);pick=(u||deals[0]).id}
 return '<div class=v-claude-1><div class=cl-l><div class=cl-top><input id=cl-q placeholder="搜索公司" value="'+esc(q)+'"><div class=cl-f>'+[['all','全部'],['urgent','需处理'],['doing','进行中'],['done','已结束/已投']].map(f=>'<span data-flt='+f[0]+(flt==f[0]?' class=on':'')+'>'+f[1]+'</span>').join('')+'</div></div>'+list()+'<div style="padding:10px 14px"><button id=nd>＋ 新项目</button></div></div><div class=cl-r>'+detail()+'</div></div>'},
bind(root){if(keepFocus){const i=root.querySelector('#cl-q');if(i){i.focus();i.setSelectionRange(q.length,q.length)}keepFocus=false}
 if(root._cl1)return;root._cl1=1;
 root.addEventListener('click',e=>{const p=e.target.closest('[data-pick]');if(p){pick=p.dataset.pick;render();return}const f=e.target.closest('[data-flt]');if(f){flt=f.dataset.flt;render()}});
 root.addEventListener('input',e=>{if(e.target.id=='cl-q'){q=e.target.value;keepFocus=true;render()}})}};
})();
