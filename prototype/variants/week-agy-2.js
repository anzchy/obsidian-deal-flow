// 核心想法：主区改为「用户口述消息 → AI 拆解为可编辑待确认卡片」的对话流，日历压缩为顶部单行周条，无侧边栏，确认保存固定于对话底部。
(function () {
  const state = {
    lastPrompt: ''
  };

  function cardHTML(it, i) {
    const A = it.deal ? cand(it.deal) : [];
    const P = problems(it);
    return `
      <div class="w2-card${P.length ? ' is-warn' : ''}" data-w2card="${i}">
        <div class="w2-ch">
          <span class="w2-idx">#${i + 1}</span>
          <select class="it-co" data-i="${i}">
            <option value="">选择公司…</option>
            ${deals.map(d => `<option value="${d.id}"${it.deal === d.id ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}
            ${it.newName ? `<option value="_n" selected>＋ 新公司:${esc(it.newName)}</option>` : ''}
          </select>
          <span class="seg">
            ${['进展', '决策', '待办'].map(t => `<button data-ty="${t}" data-i="${i}"${it.type === t ? ' class="on"' : ''}>${LBL[t]}</button>`).join('')}
          </span>
          <select class="it-dy" data-i="${i}" title="记在哪一天">
            ${[...Array(7)].map((_, k) => {
              const d = addDays(wk.week, k);
              return `<option value="${d}"${it.day === d ? ' selected' : ''}>周${WD[k]} ${md(d)}</option>`;
            }).join('')}
          </select>
          <span class="w2-sp"></span>
          <span class="w2-stat${P.length ? ' bad' : ' ok'}" data-w2stat="${i}">${P.length ? '需补全' : '✓ 就绪'}</span>
          <button class="ghost" data-rmi="${i}" title="删除这条">✕</button>
        </div>
        <input class="it-tx" data-i="${i}" value="${esc(it.text)}" placeholder="记录内容（一句话）">
        <div class="w2-meta">
          ${it.newName
            ? `<span class="mini">将新建项目「${esc(it.newName)}」和一条「线索」跟进</span>`
            : it.deal && A.length === 1
              ? `<span class="mini">自动归属：${esc(cl(A[0]))}</span>`
              : it.deal && A.length === 0
                ? '<span class="mini">暂无进行中跟进，仅记在项目上</span>'
                : it.deal
                  ? `<span class="mini">这家公司有多条跟进：<select class="it-en" data-i="${i}"><option value="">— 请选择 —</option>${A.map(e => `<option value="${e.id}"${it.eng === e.id ? ' selected' : ''}>${esc(cl(e))}</option>`).join('')}<option value="_none"${it.eng === '_none' ? ' selected' : ''}>只算项目，不指定</option></select></span>`
                  : ''
          }
          ${it.note && it.conf !== 'high' ? `<span class="w2-note">🔎 ${esc(it.note)}</span>` : ''}
        </div>
        ${it.sug ? `
          <div class="sug">
            <label><input type="checkbox" class="it-sg" data-i="${i}"${it.actOn ? ' checked' : ''}> AI 建议：<b>${esc(it.sug.label)}</b>（勾选后保存时更新）</label>
            ${it.actOn && it.sug.need ? `<input class="it-rs" data-i="${i}" value="${esc(it.reason)}" placeholder="放弃原因（必填）">` : ''}
          </div>
        ` : ''}
        <div class="w2-prob" data-w2prob="${i}">${P.length ? '还差：' + P.join('、') : ''}</div>
      </div>
    `;
  }

  VARIANTS.week['agy-2'] = {
    name: '对话式',
    css: `
      .v-agy-2 { max-width: 780px; margin: 0 auto; display: flex; flex-direction: column; min-height: calc(100vh - 140px); gap: 12px; font-variant-numeric: tabular-nums; }
      .v-agy-2 .w2-sp { flex: 1; }
      .v-agy-2 .w2-strip { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 6px 10px; }
      .v-agy-2 .w2-wnav { display: inline-flex; align-items: center; gap: 2px; }
      .v-agy-2 .w2-wnav button { height: 24px; padding: 0 7px; font-size: 12px; }
      .v-agy-2 .w2-wnav b { font-size: 12px; font-weight: 600; padding: 0 4px; white-space: nowrap; }
      .v-agy-2 .w2-days { display: inline-flex; align-items: center; gap: 3px; flex-wrap: wrap; }
      .v-agy-2 .w2-dpill { display: inline-flex; align-items: center; gap: 3px; height: 24px; padding: 0 7px; border-radius: 999px; font-size: 11px; color: var(--muted); cursor: pointer; border: 1px solid transparent; background: transparent; }
      .v-agy-2 .w2-dpill:hover { background: var(--hover); color: var(--text); }
      .v-agy-2 .w2-dpill.tod { border-color: var(--border); }
      .v-agy-2 .w2-dpill.foc { background: var(--accent); color: var(--on-accent); font-weight: 600; }
      .v-agy-2 .w2-dpill i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; opacity: .7; display: inline-block; }
      .v-agy-2 .w2-mwrap { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; }
      .v-agy-2 .w2-stream { flex: 1; display: flex; flex-direction: column; gap: 14px; padding: 4px 0 8px; }
      .v-agy-2 .w2-msg { display: flex; flex-direction: column; gap: 6px; max-width: 100%; }
      .v-agy-2 .w2-msg.is-user { align-items: flex-end; }
      .v-agy-2 .w2-msg.is-ai { align-items: flex-start; }
      .v-agy-2 .w2-who { font-size: 11px; color: var(--faint); padding: 0 4px; }
      .v-agy-2 .w2-bubble { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 12px 14px; width: 100%; }
      .v-agy-2 .w2-msg.is-user .w2-bubble { width: auto; max-width: 84%; background: var(--field); border-color: var(--border); font-size: 13px; line-height: 1.65; }
      .v-agy-2 .w2-lead { font-size: 13px; color: var(--text); margin-bottom: 8px; }
      .v-agy-2 .w2-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .v-agy-2 .w2-chipbtn { height: 26px; padding: 0 10px; border-radius: 999px; font-size: 12px; background: var(--bg); border: 1px solid var(--border); color: var(--muted); }
      .v-agy-2 .w2-chipbtn:hover { border-color: var(--faint); color: var(--text); }
      .v-agy-2 .w2-cards { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
      .v-agy-2 .w2-card { background: var(--bg); border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
      .v-agy-2 .w2-card.is-warn { border-color: var(--warn); }
      .v-agy-2 .w2-ch { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .v-agy-2 .w2-idx { font-size: 11px; color: var(--faint); font-weight: 600; }
      .v-agy-2 .w2-stat { font-size: 11px; font-weight: 600; }
      .v-agy-2 .w2-stat.ok { color: var(--ok); }
      .v-agy-2 .w2-stat.bad { color: var(--warn); }
      .v-agy-2 .w2-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .v-agy-2 .w2-note { font-size: 11px; color: var(--warn); }
      .v-agy-2 .w2-prob { font-size: 11px; color: var(--bad); }
      .v-agy-2 .w2-prob:empty { display: none; }
      .v-agy-2 .w2-foot-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--border); }
      .v-agy-2 .w2-dock { position: sticky; bottom: 0; background: var(--bg); border-top: 1px solid var(--border); padding: 10px 0 2px; display: flex; flex-direction: column; gap: 8px; z-index: 5; }
      .v-agy-2 .w2-savebar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 8px 12px; }
      .v-agy-2 .w2-composer { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
      .v-agy-2 .w2-composer:focus-within { border-color: var(--faint); box-shadow: 0 0 0 2px var(--border); }
      .v-agy-2 .w2-composer textarea { background: transparent; border: 0; padding: 0; min-height: 52px; max-height: 140px; font-size: 13px; line-height: 1.6; box-shadow: none; resize: none; }
      .v-agy-2 .w2-comp-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .v-agy-2 .w2-svrow { display: flex; align-items: center; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--border); font-size: 12px; }
      .v-agy-2 .w2-svrow:last-child { border-bottom: 0; }
      .v-agy-2 .w2-svrow i { flex: 1; font-style: normal; color: var(--muted); }
      .v-agy-2 #aigo > *, .v-agy-2 #save2 > *, .v-agy-2 #addmore > *, .v-agy-2 [data-common] > *, .v-agy-2 [data-todo] > *, .v-agy-2 [data-ty] > *, .v-agy-2 [data-rmi] > *, .v-agy-2 [data-rms] > *, .v-agy-2 [data-ex] > * { pointer-events: none; }
    `,
    render() {
      if (!wk.saved) loadSaved();
      if (wk.loading && wk.text.trim()) state.lastPrompt = wk.text.trim();
      else if (!wk.loading && !wk.items.length) state.lastPrompt = '';

      const sv = wk.saved || [];
      const common = deals.filter(d => cand(d.id).some(e => !e.outcome)).slice(0, 5);
      const todos = events.filter(e => e.week === prevWeek(wk.week) && e.author === wk.author && e.type === '待办');
      const bad = wk.items.filter(x => problems(x).length).length;
      const ready = wk.items.length - bad;
      const rm = sv.filter(x => x.remove).length;
      const projs = [...new Set(wk.items.map(x => x.newName || (x.deal && D_(x.deal).name)).filter(Boolean))];
      const isMonth = wk.cal === 'month';

      const weekStrip = `
        <div class="w2-strip">
          <div class="w2-wnav">
            <button class="ghost" data-wnav="-1" title="上一周">‹</button>
            <b>${wkLabel()} · ${md(wk.week)}–${md(addDays(wk.week, 6))}</b>
            <button class="ghost" data-wnav="1" title="下一周">›</button>
          </div>
          <div class="w2-days">
            ${[...Array(7)].map((_, i) => {
              const d = addDays(wk.week, i);
              const has = events.some(e => e.day === d) || wk.items.some(x => (x.day || wk.focus) === d);
              return `<span class="w2-dpill${d === TODAYS ? ' tod' : ''}${d === wk.focus ? ' foc' : ''}" data-day="${d}" title="默认记录日期：周${WD[i]} ${md(d)}">${WD[i]}${Number(d.slice(8))}${has ? '<i></i>' : ''}</span>`;
            }).join('')}
          </div>
          <button class="ghost" data-today="1" style="height:24px;padding:0 7px;font-size:11px">今天</button>
          <button class="ghost" data-cal="${isMonth ? 'week' : 'month'}" style="height:24px;padding:0 7px;font-size:11px">${isMonth ? '收起月历' : '月历'}</button>
          <span class="w2-sp"></span>
          <span class="metaline">${esc(wk.author)} <a class="lk" data-meta="1">更改</a></span>
          <button class="ghost" id="gear" title="AI 设置" style="height:24px;padding:0 6px">⚙</button>
        </div>
        ${wk.meta ? `<div class="infobox"><label>作者 <select id="au">${AU.map(a => `<option${a === wk.author ? ' selected' : ''}>${a}</option>`).join('')}</select></label></div>` : ''}
        ${isMonth ? `<div class="w2-mwrap"><div class="calh" style="margin-bottom:6px"><button class="ghost" data-mnav="-1">‹</button><b>${wk.month.replace('-', '年')}月</b><button class="ghost" data-mnav="1">›</button><span class="w2-sp"></span><button class="ghost" data-cal="week">收起</button></div>${monthCal()}</div>` : ''}
      `;

      const welcomeMsg = `
        <div class="w2-msg is-ai">
          <div class="w2-who">整理助手 · ${wkLabel()}</div>
          <div class="w2-bubble">
            <div class="w2-lead">把这周做了什么像和同事说话一样发给我，我拆成待确认卡片；你也可以直接点示范或常用项目开始。</div>
            <div class="w2-chips">
              ${EX.map((x, i) => `<button class="w2-chipbtn" data-ex="${i}">示范：${esc(x.t)}</button>`).join('')}
              <a class="lk" id="tour" style="font-size:12px">▶ 照着示范走一遍</a>
            </div>
            ${!wk.items.length ? `
              <div class="w2-foot-actions">
                <span class="mini">快捷添加：</span>
                <button id="addmore" style="height:26px;font-size:12px">＋ 空白一条</button>
                ${common.map(d => `<span class="co" data-common="${d.id}">${esc(d.name)}</span>`).join('')}
              </div>
            ` : ''}
          </div>
        </div>
      `;

      const todosMsg = todos.length ? `
        <div class="w2-msg is-ai">
          <div class="w2-who">上周待办提醒</div>
          <div class="w2-bubble">
            <div class="mini" style="margin-bottom:6px">上周有 ${todos.length} 条待办，点一下直接带进本周确认卡：</div>
            ${todos.map(e => `<div class="td"><span>${esc(D_(e.deal).name)}</span><i>${esc(e.text)}</i><button data-todo="done" data-u="${e.uid}">做完了</button><button data-todo="keep" data-u="${e.uid}">还在跟</button></div>`).join('')}
          </div>
        </div>
      ` : '';

      const savedMsg = sv.length ? `
        <div class="w2-msg is-ai">
          <div class="w2-who">${wkLabel()} 已存档记录</div>
          <div class="w2-bubble">
            <details${!wk.items.length ? ' open' : ''}>
              <summary style="cursor:pointer;font-size:12px;color:var(--muted)">本周已保存 ${sv.length} 条记录（可移除普通条目，锁定决策不可删）</summary>
              <div style="margin-top:8px">
                ${sv.map((x, i) => `
                  <div class="w2-svrow">
                    <b>${esc(D_(x.deal).name)}</b>
                    <i class="${x.remove ? 'rm' : ''}">${esc(x.text)}</i>
                    <span class="mini">周${WD[(new Date(x.day).getUTCDay() + 6) % 7]}</span>
                    ${x.lock ? '<span class="lock">🔒 决定不可删除</span>' : `<button data-rms="${i}">${x.remove ? '撤销移除' : '移除'}</button>`}
                  </div>
                `).join('')}
              </div>
            </details>
          </div>
        </div>
      ` : '';

      const userMsg = state.lastPrompt ? `
        <div class="w2-msg is-user">
          <div class="w2-who">${esc(wk.author)}</div>
          <div class="w2-bubble">${esc(state.lastPrompt)}</div>
        </div>
      ` : '';

      const aiReplyMsg = wk.loading ? `
        <div class="w2-msg is-ai">
          <div class="w2-who">整理助手</div>
          <div class="w2-bubble" style="display:flex;align-items:center;gap:10px">
            <div class="spin" style="margin:0;width:18px;height:18px;border-width:2px"></div>
            <span class="mini">DeepSeek 正在把这段话拆成待确认记录卡片…</span>
          </div>
        </div>
      ` : wk.items.length ? `
        <div class="w2-msg is-ai">
          <div class="w2-who">整理助手 · 待确认记录卡片 (${wk.items.length} 条)</div>
          <div class="w2-bubble">
            ${wk.aiNote ? `<div class="mini" style="margin-bottom:6px">${esc(wk.aiNote)}</div>` : '<div class="mini" style="margin-bottom:6px">请核对每张卡片的公司、类型、日期与阶段建议，确认无误后在底部保存：</div>'}
            <div class="w2-cards">
              ${wk.items.map(cardHTML).join('')}
            </div>
            <div class="w2-foot-actions">
              <button id="addmore" style="height:26px;font-size:12px">＋ 再补一条记录</button>
              ${common.slice(0, 4).map(d => `<span class="co" data-common="${d.id}">${esc(d.name)}</span>`).join('')}
              <span class="w2-sp"></span>
              <span class="mini">默认日期：周${WD[(new Date(wk.focus).getUTCDay() + 6) % 7]} ${md(wk.focus)}</span>
            </div>
          </div>
        </div>
      ` : '';

      const dock = `
        <div class="w2-dock">
          <div class="w2-savebar">
            <div data-w2summary="1">
              ${wk.items.length || rm
                ? `<b>待保存 ${wk.items.length} 条</b>（就绪 ${ready}/${wk.items.length}）· 涉及 ${projs.length} 个项目${rm ? ` · 移除 ${rm} 条` : ''}${bad ? `<span class="mini" style="color:var(--bad);margin-left:8px">还有 ${bad} 条需补全</span>` : ''}`
                : '<span class="mini">说一段话或添加记录后，在这里确认并保存本周周报</span>'
              }
            </div>
            <button class="p" id="save2"${(bad || (!wk.items.length && !rm)) ? ' disabled' : ''}>保存周报</button>
          </div>
          <div class="w2-composer">
            <textarea id="wtx" placeholder="像发消息一样说一段话，例如：周一和示例项目甲聊了融资，周三推进尽调…（Cmd/Ctrl + Enter 发送）">${esc(wk.text)}</textarea>
            <div class="w2-comp-row">
              <label class="mini" style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="fl"${wk.fail ? ' checked' : ''} style="height:auto"> 模拟保存第3步失败</label>
              <span class="w2-sp"></span>
              <span class="mini">${ai.on ? '仅点击发送时整理' : 'AI 已关闭'}</span>
              <button class="p" id="aigo"${(!ai.on || wk.loading) ? ' disabled' : ''}>${wk.loading ? '整理中…' : '✨ 发送整理'}</button>
            </div>
          </div>
        </div>
      `;

      return `<div class="v-agy-2">${weekStrip}<div class="w2-stream">${welcomeMsg}${savedMsg}${todosMsg}${userMsg}${aiReplyMsg}</div>${dock}</div>`;
    },
    bind(root) {
      const box = root.querySelector('.v-agy-2');
      if (!box) return;

      box.addEventListener('input', ev => {
        const t = ev.target;
        if (!t.classList.contains('it-tx') && !t.classList.contains('it-rs')) return;
        setTimeout(() => {
          const i = +t.dataset.i;
          const it = wk.items[i];
          if (!it) return;
          const P = problems(it);
          const card = box.querySelector(`[data-w2card="${i}"]`);
          const prob = box.querySelector(`[data-w2prob="${i}"]`);
          const stat = box.querySelector(`[data-w2stat="${i}"]`);
          if (card) card.classList.toggle('is-warn', P.length > 0);
          if (prob) prob.textContent = P.length ? '还差：' + P.join('、') : '';
          if (stat) {
            stat.textContent = P.length ? '需补全' : '✓ 就绪';
            stat.className = 'w2-stat' + (P.length ? ' bad' : ' ok');
          }
          const bad = wk.items.filter(x => problems(x).length).length;
          const rm = (wk.saved || []).filter(x => x.remove).length;
          const saveBtn = box.querySelector('#save2');
          if (saveBtn) saveBtn.disabled = !!(bad || (!wk.items.length && !rm));
        }, 0);
      });

      const tx = box.querySelector('#wtx');
      if (tx) {
        tx.addEventListener('keydown', ev => {
          if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
            ev.preventDefault();
            if (ai.on && !wk.loading) startAI();
          }
        });
      }
    }
  };
})();
