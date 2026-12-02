// 核心想法：以 7 列大号周历为主体直接承载每日已存记录与虚线草稿，点选日期在下方展开「这一天」明细与快加，AI 收拢为页面底部单条对话输入栏。
(function () {
  const state = {
    showAllDays: false
  };

  function draftCardHTML(it, i) {
    const A = it.deal ? cand(it.deal) : [];
    const P = problems(it);
    return `
      <div class="w1-draft${P.length ? ' is-warn' : ''}" data-w1card="${i}">
        <div class="w1-dh">
          <select class="it-co" data-i="${i}">
            <option value="">选择公司…</option>
            ${deals.map(d => `<option value="${d.id}"${it.deal === d.id ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}
            ${it.newName ? `<option value="_n" selected>＋ 新公司:${esc(it.newName)}</option>` : ''}
          </select>
          <span class="seg">
            ${['进展', '决策', '待办'].map(t => `<button data-ty="${t}" data-i="${i}"${it.type === t ? ' class="on"' : ''}>${LBL[t]}</button>`).join('')}
          </span>
          <select class="it-dy" data-i="${i}" title="调整日期">
            ${[...Array(7)].map((_, k) => {
              const d = addDays(wk.week, k);
              return `<option value="${d}"${it.day === d ? ' selected' : ''}>周${WD[k]} ${md(d)}</option>`;
            }).join('')}
          </select>
          ${it.ai ? '<span class="tag">AI</span>' : ''}
          <span class="w1-sp"></span>
          <button class="ghost" data-rmi="${i}" title="删除这条">✕</button>
        </div>
        <input class="it-tx" data-i="${i}" value="${esc(it.text)}" placeholder="记录内容（一句话）">
        <div class="w1-dmeta">
          ${it.newName
            ? `<span class="mini">将新建项目「${esc(it.newName)}」和一条「线索」跟进</span>`
            : it.deal && A.length === 1
              ? `<span class="mini">自动归属：${esc(cl(A[0]))}</span>`
              : it.deal && A.length === 0
                ? '<span class="mini">暂无进行中跟进，仅记在项目上</span>'
                : it.deal
                  ? `<span class="mini">归属跟进：<select class="it-en" data-i="${i}"><option value="">— 请选择 —</option>${A.map(e => `<option value="${e.id}"${it.eng === e.id ? ' selected' : ''}>${esc(cl(e))}</option>`).join('')}<option value="_none"${it.eng === '_none' ? ' selected' : ''}>只算项目，不指定</option></select></span>`
                  : ''
          }
          ${it.note && it.conf !== 'high' ? `<span class="w1-note">🔎 ${esc(it.note)}</span>` : ''}
        </div>
        ${it.sug ? `
          <div class="sug">
            <label><input type="checkbox" class="it-sg" data-i="${i}"${it.actOn ? ' checked' : ''}> AI 建议：<b>${esc(it.sug.label)}</b>（勾选后保存时同步更新）</label>
            ${it.actOn && it.sug.need ? `<input class="it-rs" data-i="${i}" value="${esc(it.reason)}" placeholder="放弃原因（必填）">` : ''}
          </div>
        ` : ''}
        <div class="w1-prob" data-w1prob="${i}">${P.length ? '还差：' + P.join('、') : ''}</div>
      </div>
    `;
  }

  VARIANTS.week['agy-1'] = {
    name: '日历主导',
    css: `
      .v-agy-1 { display: flex; flex-direction: column; gap: 14px; font-variant-numeric: tabular-nums; }
      .v-agy-1 .w1-sp { flex: 1; }
      .v-agy-1 .w1-top { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .v-agy-1 .w1-title { font-size: 16px; font-weight: 600; }
      .v-agy-1 .w1-nav { display: inline-flex; align-items: center; gap: 4px; background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 2px 6px; }
      .v-agy-1 .w1-nav b { font-size: 12px; font-weight: 600; padding: 0 6px; }
      .v-agy-1 .w1-nav button { height: 24px; padding: 0 8px; border-radius: 999px; font-size: 12px; }
      .v-agy-1 .w1-calcard { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 12px; }
      .v-agy-1 .w1-wgrid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 8px; }
      @media (max-width: 960px) { .v-agy-1 .w1-wgrid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      .v-agy-1 .w1-day { background: var(--bg); border: 1px solid var(--border); border-radius: 12px; padding: 9px; min-height: 172px; cursor: pointer; display: flex; flex-direction: column; gap: 5px; transition: border-color .12s ease-out; }
      .v-agy-1 .w1-day:hover { border-color: var(--faint); }
      .v-agy-1 .w1-day.is-foc { border: 2px solid var(--accent); padding: 8px; }
      .v-agy-1 .w1-day.is-tod .w1-dnum { background: var(--accent); color: var(--on-accent); border-radius: 999px; padding: 0 7px; }
      .v-agy-1 .w1-dhd { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 2px; }
      .v-agy-1 .w1-dwk { font-size: 11px; color: var(--faint); }
      .v-agy-1 .w1-dnum { font-size: 16px; font-weight: 600; color: var(--text); line-height: 1.4; }
      .v-agy-1 .w1-dsum { font-size: 11px; color: var(--faint); }
      .v-agy-1 .w1-chips { display: flex; flex-direction: column; gap: 4px; flex: 1; }
      .v-agy-1 .w1-chip { font-size: 11px; padding: 4px 6px; border-radius: 7px; background: var(--field); color: var(--text); border: 1px solid transparent; display: flex; flex-direction: column; gap: 1px; }
      .v-agy-1 .w1-chip.oth { opacity: .55; }
      .v-agy-1 .w1-chip.dr { background: transparent; border: 1px dashed var(--accent); color: var(--text); }
      .v-agy-1 .w1-chip.dr.bad { border-color: var(--bad); }
      .v-agy-1 .w1-chip-hd { display: flex; align-items: center; justify-content: space-between; gap: 4px; font-weight: 600; }
      .v-agy-1 .w1-chip-co { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .v-agy-1 .w1-chip-tag { font-size: 10px; font-weight: 400; color: var(--muted); flex: none; }
      .v-agy-1 .w1-chip.dr.bad .w1-chip-tag { color: var(--bad); font-weight: 600; }
      .v-agy-1 .w1-chip-tx { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .v-agy-1 .w1-day-empty { margin: auto 0; text-align: center; font-size: 11px; color: var(--faint); opacity: .6; }
      .v-agy-1 .w1-panel { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
      .v-agy-1 .w1-phd { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .v-agy-1 .w1-ptitle { font-size: 15px; font-weight: 600; }
      .v-agy-1 .w1-pbtn { height: 26px; padding: 0 10px; border-radius: 999px; font-size: 12px; border: 1px solid var(--border); background: var(--bg); color: var(--muted); }
      .v-agy-1 .w1-pbtn.on { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
      .v-agy-1 .w1-quick { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .v-agy-1 .w1-drafts { display: flex; flex-direction: column; gap: 8px; }
      .v-agy-1 .w1-draft { background: var(--bg); border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
      .v-agy-1 .w1-draft.is-warn { border-color: var(--warn); }
      .v-agy-1 .w1-dh { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .v-agy-1 .w1-dmeta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .v-agy-1 .w1-note { font-size: 11px; color: var(--warn); }
      .v-agy-1 .w1-prob { font-size: 11px; color: var(--bad); }
      .v-agy-1 .w1-prob:empty { display: none; }
      .v-agy-1 .w1-saved-box { border-top: 1px solid var(--border); padding-top: 10px; display: flex; flex-direction: column; gap: 6px; }
      .v-agy-1 .w1-saved-hd { font-size: 12px; color: var(--muted); font-weight: 600; }
      .v-agy-1 .w1-srow { display: flex; align-items: center; gap: 10px; padding: 6px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg); font-size: 12px; }
      .v-agy-1 .w1-srow i { flex: 1; font-style: normal; color: var(--muted); }
      .v-agy-1 .w1-savebar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 14px; background: var(--bg); border: 1px solid var(--border); border-radius: 12px; }
      .v-agy-1 .w1-aibar { position: sticky; bottom: 0; background: var(--bg); border-top: 1px solid var(--border); padding: 10px 0 4px; display: flex; flex-direction: column; gap: 8px; z-index: 5; }
      .v-agy-1 .w1-exrow { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
      .v-agy-1 .w1-exchip { height: 24px; padding: 0 10px; border-radius: 999px; font-size: 11px; background: var(--surface); border: 1px solid var(--border); color: var(--muted); }
      .v-agy-1 .w1-exchip:hover { border-color: var(--faint); color: var(--text); }
      .v-agy-1 .w1-chatbox { display: flex; align-items: flex-end; gap: 10px; background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 8px 10px; }
      .v-agy-1 .w1-chatbox:focus-within { border-color: var(--faint); box-shadow: 0 0 0 2px var(--border); }
      .v-agy-1 .w1-chatbox textarea { flex: 1; background: transparent; border: 0; min-height: 44px; max-height: 120px; padding: 4px; font-size: 13px; line-height: 1.5; box-shadow: none; resize: none; }
      .v-agy-1 .w1-chatbtn { flex: none; height: 34px; padding: 0 14px; }
      .v-agy-1 #aigo > *, .v-agy-1 #save2 > *, .v-agy-1 #addmore > *, .v-agy-1 [data-common] > *, .v-agy-1 [data-todo] > *, .v-agy-1 [data-ty] > *, .v-agy-1 [data-rmi] > *, .v-agy-1 [data-rms] > * { pointer-events: none; }
    `,
    render() {
      if (!wk.saved) loadSaved();
      const sv = wk.saved || [];
      const focIdx = (new Date(wk.focus).getUTCDay() + 6) % 7;
      const focLabel = `周${WD[focIdx]} ${md(wk.focus)}`;
      const dayDrafts = wk.items.map((it, i) => ({ it, i })).filter(x => (x.it.day || wk.focus) === wk.focus);
      const otherBadDays = [...new Set(wk.items.filter(it => (it.day || wk.focus) !== wk.focus && problems(it).length).map(it => it.day || wk.focus))];
      const shownDrafts = state.showAllDays ? wk.items.map((it, i) => ({ it, i })) : dayDrafts;
      const daySaved = sv.filter(x => x.day === wk.focus);
      const common = deals.filter(d => cand(d.id).some(e => !e.outcome)).slice(0, 5);
      const todos = events.filter(e => e.week === prevWeek(wk.week) && e.author === wk.author && e.type === '待办');
      const bad = wk.items.filter(x => problems(x).length).length;
      const rm = sv.filter(x => x.remove).length;
      const projs = [...new Set(wk.items.map(x => x.newName || (x.deal && D_(x.deal).name)).filter(Boolean))];
      const isMonth = wk.cal === 'month';

      const topBar = `
        <div class="w1-top">
          <span class="w1-title">周报日历</span>
          <div class="w1-nav">
            ${isMonth
              ? `<button class="ghost" data-mnav="-1">‹</button><b>${wk.month.replace('-', '年')}月</b><button class="ghost" data-mnav="1">›</button>`
              : `<button class="ghost" data-wnav="-1">‹ 上周</button><b>${wkLabel()} · ${md(wk.week)}–${md(addDays(wk.week, 6))}</b><button class="ghost" data-wnav="1">下周 ›</button>`
            }
          </div>
          <button class="ghost" data-today="1">回到今天</button>
          <span class="seg">
            <button data-cal="week"${!isMonth ? ' class="on"' : ''}>大周历</button>
            <button data-cal="month"${isMonth ? ' class="on"' : ''}>月历挑周</button>
          </span>
          <span class="w1-sp"></span>
          ${step(!wk.items.length ? 1 : bad ? 2 : 3)}
          <span class="metaline">${esc(wk.author)} <a class="lk" data-meta="1">更改</a></span>
          <button class="ghost" id="gear" title="AI 设置">⚙</button>
        </div>
        ${wk.meta ? `<div class="infobox"><label>当前作者 <select id="au">${AU.map(a => `<option${a === wk.author ? ' selected' : ''}>${a}</option>`).join('')}</select></label></div>` : ''}
      `;

      const weekGrid = `
        <div class="w1-wgrid">
          ${[...Array(7)].map((_, i) => {
            const d = addDays(wk.week, i);
            const evs = events.filter(e => e.day === d);
            const drs = wk.items.filter(x => (x.day || wk.focus) === d);
            const isFoc = d === wk.focus;
            const isTod = d === TODAYS;
            return `
              <div class="w1-day${isFoc ? ' is-foc' : ''}${isTod ? ' is-tod' : ''}" data-day="${d}">
                <div class="w1-dhd">
                  <span class="w1-dwk">周${WD[i]}</span>
                  <span class="w1-dnum">${Number(d.slice(8))}</span>
                </div>
                <div class="w1-dsum">${evs.length ? `${evs.length} 已存` : ''}${evs.length && drs.length ? ' · ' : ''}${drs.length ? `${drs.length} 草稿` : ''}</div>
                <div class="w1-chips">
                  ${evs.map(e => `
                    <div class="w1-chip${e.author !== wk.author ? ' oth' : ''}" title="${esc(e.text)}">
                      <div class="w1-chip-hd">
                        <span class="w1-chip-co">${esc(D_(e.deal).name)}</span>
                        <span class="w1-chip-tag">${esc(e.type)}</span>
                      </div>
                      <div class="w1-chip-tx">${esc(e.text)}</div>
                    </div>
                  `).join('')}
                  ${drs.map(x => {
                    const pCount = problems(x).length;
                    const cname = x.newName || (x.deal && D_(x.deal).name) || '未选公司';
                    return `
                      <div class="w1-chip dr${pCount ? ' bad' : ''}" title="草稿：${esc(x.text || '待填写')}">
                        <div class="w1-chip-hd">
                          <span class="w1-chip-co">${esc(cname)}</span>
                          <span class="w1-chip-tag">${pCount ? '待补' : '草稿'}</span>
                        </div>
                        <div class="w1-chip-tx">${esc(x.text || '点击该天在下方填写…')}</div>
                      </div>
                    `;
                  }).join('')}
                  ${!evs.length && !drs.length ? '<div class="w1-day-empty">点选记这一天</div>' : ''}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;

      const calBody = `<div class="w1-calcard">${isMonth ? monthCal() : weekGrid}</div>`;

      const dayPanel = `
        <div class="w1-panel">
          <div class="w1-phd">
            <span class="w1-ptitle">${state.showAllDays ? `本周全部待确认草稿 (${wk.items.length})` : `${focLabel} · 这一天`}</span>
            ${wk.items.length > dayDrafts.length || state.showAllDays ? `
              <button class="w1-pbtn${!state.showAllDays ? ' on' : ''}" data-w1scope="day">这一天 (${dayDrafts.length})</button>
              <button class="w1-pbtn${state.showAllDays ? ' on' : ''}" data-w1scope="all">本周全部草稿 (${wk.items.length})</button>
            ` : ''}
            ${otherBadDays.map(d => `<button class="w1-pbtn" data-day="${d}" style="color:var(--bad);border-color:var(--bad)">跳到 ${md(d)} 补全</button>`).join('')}
            <span class="w1-sp"></span>
            <button id="addmore">＋ 在 ${focLabel} 加一条</button>
          </div>

          <div class="w1-quick">
            <span class="mini">点常用项目直接记到 ${focLabel}：</span>
            ${common.map(d => `<span class="co" data-common="${d.id}">${esc(d.name)}</span>`).join('')}
          </div>

          <div class="w1-drafts">
            ${shownDrafts.length
              ? shownDrafts.map(({ it, i }) => draftCardHTML(it, i)).join('')
              : `<div class="mini">「${focLabel}」还没有草稿。可以在底部说一段话让 AI 自动落入对应日期，或点上方项目快速添加。</div>`
            }
          </div>

          ${todos.length ? `
            <div class="w1-saved-box">
              <div class="w1-saved-hd">上周待办(一键带入到 ${focLabel})</div>
              ${todos.map(e => `<div class="td"><span>${esc(D_(e.deal).name)}</span><i>${esc(e.text)}</i><button data-todo="done" data-u="${e.uid}">做完了</button><button data-todo="keep" data-u="${e.uid}">还在跟</button></div>`).join('')}
            </div>
          ` : ''}

          ${daySaved.length || sv.length ? `
            <div class="w1-saved-box">
              <div class="w1-saved-hd">${focLabel} 已保存 ${daySaved.length} 条（本周共已存 ${sv.length} 条）</div>
              ${(daySaved.length ? daySaved : sv).map(x => {
                const idx = sv.indexOf(x);
                const dIdx = (new Date(x.day).getUTCDay() + 6) % 7;
                return `
                  <div class="w1-srow">
                    <b>${esc(D_(x.deal).name)}</b>
                    <i class="${x.remove ? 'rm' : ''}">${esc(x.text)}</i>
                    <span class="mini">周${WD[dIdx]}</span>
                    ${x.lock ? '<span class="lock">🔒 决定不可删</span>' : `<button data-rms="${idx}">${x.remove ? '撤销移除' : '移除'}</button>`}
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}

          <div class="w1-savebar">
            <div data-w1summary="1">
              <b>本周待保存 ${wk.items.length} 条</b>，将更新 ${projs.length} 个项目时间线${rm ? `，移除 ${rm} 条` : ''}
              ${bad ? `<span class="mini" style="color:var(--bad);margin-left:8px">还有 ${bad} 条需补全后保存</span>` : ''}
            </div>
            <button class="p" id="save2"${(bad || (!wk.items.length && !rm)) ? ' disabled' : ''}>保存周报</button>
          </div>
        </div>
      `;

      const aiBar = `
        <div class="w1-aibar">
          ${wk.aiNote ? `<div class="infobox">${esc(wk.aiNote)}</div>` : ''}
          <div class="w1-exrow">
            <span class="mini">第一次用？点示范试一下：</span>
            ${EX.map((x, i) => `<button class="w1-exchip" data-ex="${i}">${esc(x.t)}</button>`).join('')}
            <a class="lk" id="tour">▶ 照着示范走一遍</a>
            <span class="w1-sp"></span>
            <label class="mini" style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="fl"${wk.fail ? ' checked' : ''} style="height:auto"> 模拟保存第3步失败</label>
          </div>
          ${wk.loading ? `
            <div class="w1-chatbox" style="justify-content:center;padding:12px">
              <div class="spin" style="margin:0;width:18px;height:18px;border-width:2px"></div>
              <span class="mini">DeepSeek 正在整理并填入对应日期格子…</span>
            </div>
          ` : `
            <div class="w1-chatbox">
              <textarea id="wtx" placeholder="和同事说话一样写一段这周的进展（如「周一和示例项目甲聊了融资，周三推进尽调…」），AI 会拆条落进上方日历格子">${esc(wk.text)}</textarea>
              <button class="p w1-chatbtn" id="aigo"${ai.on ? '' : ' disabled'}>${ai.on ? '✨ 整理并落格' : 'AI 已关闭'}</button>
            </div>
          `}
        </div>
      `;

      return `<div class="v-agy-1">${topBar}${calBody}${dayPanel}${aiBar}</div>`;
    },
    bind(root) {
      const box = root.querySelector('.v-agy-1');
      if (!box) return;

      box.addEventListener('click', ev => {
        const sc = ev.target.closest('[data-w1scope]');
        if (sc) {
          state.showAllDays = sc.dataset.w1scope === 'all';
          render();
        }
      });

      box.addEventListener('input', ev => {
        const t = ev.target;
        if (!t.classList.contains('it-tx') && !t.classList.contains('it-rs')) return;
        setTimeout(() => {
          const i = +t.dataset.i;
          const it = wk.items[i];
          if (!it) return;
          const P = problems(it);
          const card = box.querySelector(`[data-w1card="${i}"]`);
          const prob = box.querySelector(`[data-w1prob="${i}"]`);
          if (card) card.classList.toggle('is-warn', P.length > 0);
          if (prob) prob.textContent = P.length ? '还差：' + P.join('、') : '';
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
            if (ai.on) startAI();
          }
        });
      }
    }
  };
})();
