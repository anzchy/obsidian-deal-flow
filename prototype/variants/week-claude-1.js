// 核心想法:三步向导,一次只做一件事——说一说 → 逐条确认(一次一张卡)→ 保存;日历收成顶部周条。
(function(){
let ws=1,ci=0,prevN=0;
const strip=()=>'<div class=wz-strip><button class=ghost data-wnav=-1>‹</button>'+[...Array(7)].map((_,i)=>{const d=addDays(wk.week,i),n=events.filter(e=>e.day==d).length+wk.items.filter(x=>x.day==d).length;return '<span class="wz-d'+(d==wk.focus?' on':'')+(d==TODAYS?' tod':'')+'" data-day='+d+'><em>周'+WD[i]+'</em><b>'+Number(d.slice(8))+'</b><i>'+(n?'●':'')+'</i></span>'}).join('')+'<button class=ghost data-wnav=1>›</button><span style="flex:1"></span><span class=mini>'+wkLabel()+' · '+esc(wk.author)+'</span></div>';
const dots=()=>'<div class=wz-dots>'+wk.items.map((x,i)=>'<span class="'+(i==ci?'on':'')+(problems(x).length?' bad':'')+'" data-wz=go'+i+'>'+(i+1)+'</span>').join('')+'</div>';
function s1(){const common=deals.filter(d=>cand(d.id).some(e=>!e.outcome)).slice(0,5),todos=events.filter(e=>e.week==prevWeek(wk.week)&&e.author==wk.author&&e.type=='待办');
 return '<div class=wz-h>① 说一说</div><div class=wz-t>这周做了什么?像和同事聊天一样写就行</div>'
 +(wk.loading?'<div style="text-align:center;padding:50px"><div class=spin></div><div class=mini style="margin-top:10px">DeepSeek 正在整理…</div></div>'
  :'<textarea id=wtx placeholder="例如:周一和示例项目甲的管理层聊了一下,他们在谈新一轮融资。下周约 CTO。">'+esc(wk.text)+'</textarea><div class=row2><button class=p id=aigo>✨ AI 帮我整理</button><button id=addmore>不用 AI,手动写一条</button><button class=ghost id=gear>⚙</button></div>')
 +(wk.aiNote?'<div class=infobox>'+esc(wk.aiNote)+'</div>':'')
 +'<div class=h>不知道怎么写?点一个示范</div><div class=chips>'+EX.map((x,i)=>'<span class=co data-ex='+i+'>'+x.t+'</span>').join('')+'<span class=co id=tour>▶ 走一遍</span></div>'
 +'<div class=h>常用项目,一点就加</div><div class=chips>'+common.map(d=>'<span class=co data-common='+d.id+'>'+esc(d.name)+'</span>').join('')+'</div>'
 +(todos.length?'<div class=h>上周的待办</div>'+todos.map(e=>'<div class=td><span>'+esc(D_(e.deal).name)+'</span><i>'+esc(e.text)+'</i><button data-todo=done data-u='+e.uid+'>做完了</button><button data-todo=keep data-u='+e.uid+'>还在跟</button></div>').join(''):'')}
function s2(){if(!wk.items.length)return '<div class=wz-t>还没有记录</div><button data-wz=s1>回到第一步</button>';
 ci=Math.min(ci,wk.items.length-1);
 return '<div class=wz-h>② 逐条确认 <span class=mini>第 '+(ci+1)+' / '+wk.items.length+' 条</span></div>'+dots()+itemHTML(wk.items[ci],ci)
 +'<div class=row2><button data-wz=prev'+(ci?'':' disabled')+'>‹ 上一条</button><button data-wz=next'+(ci<wk.items.length-1?'':' disabled')+'>下一条 ›</button><span style="flex:1"></span><button id=addmore>＋ 再加一条</button><button class=p data-wz=s3>都看过了,去保存 →</button></div>'}
function s3(){const bad=wk.items.filter(x=>problems(x).length).length,projs=[...new Set(wk.items.map(x=>x.newName||(x.deal&&D_(x.deal).name)).filter(Boolean))];
 return '<div class=wz-h>③ 保存</div><div class=wz-sum><div><b>'+wk.items.length+'</b><span>条记录</span></div><div><b>'+projs.length+'</b><span>个项目</span></div><div><b>'+wk.items.filter(x=>x.actOn).length+'</b><span>处阶段更新</span></div></div>'
 +'<div class=mini style="margin:6px 0 10px">'+esc(projs.join('、'))+'</div>'+(bad?'<div class=warnbox>还有 '+bad+' 条没补全,回到第 2 步补一下。</div>':'')
 +'<div class=row2><button data-wz=s2>‹ 回去看看</button><button class=p id=save2'+(bad||!wk.items.length?' disabled':'')+'>保存周报</button></div>'}
VARIANTS.week['claude-1']={name:'三步向导',
css:`.v-claude-1w{max-width:640px;margin:0 auto}.v-claude-1w textarea{width:100%;min-height:150px;border:1px solid var(--border);background:var(--surface);border-radius:16px;padding:14px;font-size:15px;line-height:1.7}
.v-claude-1w .wz-h{font-size:13px;color:var(--faint);font-weight:600;margin:18px 0 4px}.v-claude-1w .wz-t{font-size:22px;font-weight:600;letter-spacing:-.01em;margin-bottom:12px}
.v-claude-1w .wz-strip{display:flex;align-items:center;gap:6px;margin-bottom:6px}.v-claude-1w .wz-d{display:flex;flex-direction:column;align-items:center;width:44px;padding:5px 0;border-radius:12px;cursor:pointer;border:1px solid transparent}.v-claude-1w .wz-d:hover{background:var(--hover)}.v-claude-1w .wz-d.on{border-color:var(--accent)}.v-claude-1w .wz-d.tod b{background:var(--accent);color:var(--on-accent);border-radius:999px;padding:0 6px}.v-claude-1w .wz-d em{font-style:normal;font-size:10px;color:var(--faint)}.v-claude-1w .wz-d b{font-size:14px}.v-claude-1w .wz-d i{font-style:normal;font-size:7px;height:8px;color:var(--muted)}
.v-claude-1w .wz-dots{display:flex;gap:6px;margin:6px 0 10px}.v-claude-1w .wz-dots span{width:24px;height:24px;border-radius:50%;border:1px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:11px;cursor:pointer;color:var(--muted)}.v-claude-1w .wz-dots span.on{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}.v-claude-1w .wz-dots span.bad{border-color:var(--bad)}
.v-claude-1w .wz-sum{display:flex;gap:28px;margin:8px 0}.v-claude-1w .wz-sum b{font-size:36px;font-weight:600;display:block;line-height:1}.v-claude-1w .wz-sum span{font-size:12px;color:var(--muted)}`,
render(){if(!wk.saved)loadSaved();
 if(!wk.items.length&&ws>1)ws=1; if(ws==1&&wk.items.length>prevN&&!wk.loading){ws=2;ci=prevN}
 prevN=wk.items.length;
 return '<div class="v-claude-1w">'+strip()+(ws==1?s1():ws==2?s2():s3())+'</div>'},
bind(root){if(root._wz1)return;root._wz1=1;
 root.addEventListener('click',e=>{const z=e.target.closest('[data-wz]');if(!z)return;const v=z.dataset.wz;
  if(v=='prev')ci=Math.max(0,ci-1);else if(v=='next')ci=Math.min(wk.items.length-1,ci+1);else if(v=='s1')ws=1;else if(v=='s2')ws=2;else if(v=='s3')ws=3;else if(v.startsWith('go'))ci=+v.slice(2);
  render()});
 root.addEventListener('click',e=>{if(e.target.closest('#save2')&&!e.target.disabled){setTimeout(()=>{ws=1;ci=0;prevN=0;render()},0)}})}};
})();
