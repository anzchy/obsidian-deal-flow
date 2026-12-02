// 核心想法：Linear 风格单列分组清单，按阶段折叠、点击行内展开跟进与最近事件，支持 ↑↓/Enter/Space 键盘驱动而无需表格或卡片网格。
(function () {
  const state = {
    filter: 'all', // 'all' | 'stale' | 'invested' | 'dropped'
    collapsed: {},
    expanded: {},
    selectedKey: null,
    keyBound: false
  };

  function buildGroups() {
    const groups = [];
    if (state.filter === 'all') {
      STAGES.forEach(st => {
        const list = engs
          .filter(e => !e.outcome && e.stage === st)
          .sort((a, b) => (isStale(b) ? 1 : 0) - (isStale(a) ? 1 : 0) || days(lastEng(b)) - days(lastEng(a)));
        if (list.length) groups.push({ key: 'stage:' + st, label: st, kind: 'stage', stage: st, items: list });
      });
      const ended = engs.filter(e => e.outcome);
      if (ended.length) groups.push({ key: 'ended', label: '已结束(已投 / 放弃 / 观察池)', kind: 'ended', items: ended });
    } else if (state.filter === 'stale') {
      STAGES.forEach(st => {
        const list = engs
          .filter(e => !e.outcome && e.stage === st && isStale(e))
          .sort((a, b) => days(lastEng(b)) - days(lastEng(a)));
        if (list.length) groups.push({ key: 'stage:' + st, label: st, kind: 'stage', stage: st, items: list });
      });
    } else if (state.filter === 'invested') {
      const list = engs.filter(e => e.outcome === '已投');
      if (list.length) groups.push({ key: 'out:已投', label: '已投(投后跟进)', kind: 'ended', items: list });
    } else if (state.filter === 'dropped') {
      const list = engs.filter(e => e.outcome === '放弃');
      if (list.length) groups.push({ key: 'out:放弃', label: '放弃(含复盘原因)', kind: 'ended', items: list });
    }
    return groups;
  }

  function visibleRows(groups) {
    const rows = [];
    groups.forEach(g => {
      if (state.collapsed[g.key]) return;
      g.items.forEach(e => rows.push(e));
    });
    return rows;
  }

  function statusMark(e) {
    if (e.outcome === '已投') return '<span class="l2-sym ok">●</span>';
    if (e.outcome === '放弃') return '<span class="l2-sym faint">⊘</span>';
    if (e.outcome === '观察池') return '<span class="l2-sym faint">◌</span>';
    return `<span class="l2-sdot s-${e.stage}"></span>`;
  }

  VARIANTS.ledger['agy-2'] = {
    name: '分组列表(键盘优先)',
    css: `
      .v-agy-2 { max-width: 880px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; font-variant-numeric: tabular-nums; }
      .v-agy-2 .l2-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .v-agy-2 .l2-title { font-size: 15px; font-weight: 600; margin-right: 4px; }
      .v-agy-2 .l2-filters { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
      .v-agy-2 .l2-ftag { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 10px; border-radius: 999px; font-size: 12px; border: 1px solid var(--border); background: transparent; color: var(--muted); cursor: pointer; }
      .v-agy-2 .l2-ftag:hover { background: var(--hover); color: var(--text); }
      .v-agy-2 .l2-ftag.on { background: var(--accent); color: var(--on-accent); border-color: var(--accent); font-weight: 600; }
      .v-agy-2 .l2-ftag .l2-bdot { width: 6px; height: 6px; border-radius: 50%; background: var(--bad); display: inline-block; }
      .v-agy-2 .l2-ftag.on .l2-bdot { background: var(--on-accent); }
      .v-agy-2 .l2-sp { flex: 1; }
      .v-agy-2 .l2-kbd { font-size: 11px; color: var(--faint); }
      .v-agy-2 .l2-kbd kbd { font: 11px ui-monospace, Menlo, monospace; background: var(--field); border: 1px solid var(--border); border-radius: 4px; padding: 1px 4px; color: var(--muted); }
      .v-agy-2 .l2-list { border: 1px solid var(--border); border-radius: 12px; background: var(--bg); overflow: hidden; }
      .v-agy-2 .l2-grp { border-bottom: 1px solid var(--border); }
      .v-agy-2 .l2-grp:last-child { border-bottom: 0; }
      .v-agy-2 .l2-ghd { display: flex; align-items: center; gap: 8px; padding: 7px 12px; background: var(--surface); cursor: pointer; user-select: none; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--border); }
      .v-agy-2 .l2-grp.is-col .l2-ghd { border-bottom: 0; }
      .v-agy-2 .l2-ghd:hover { background: var(--hover); }
      .v-agy-2 .l2-gname { font-weight: 600; color: var(--text); }
      .v-agy-2 .l2-gcnt { color: var(--faint); font-size: 11px; }
      .v-agy-2 .l2-gstale { color: var(--bad); font-size: 11px; font-weight: 600; }
      .v-agy-2 .l2-row { border-bottom: 1px solid var(--border); }
      .v-agy-2 .l2-row:last-child { border-bottom: 0; }
      .v-agy-2 .l2-main { display: flex; align-items: center; gap: 10px; padding: 8px 12px; cursor: pointer; border-left: 2px solid transparent; transition: background-color .1s ease-out; }
      .v-agy-2 .l2-main:hover { background: var(--hover); }
      .v-agy-2 .l2-row.is-sel .l2-main { background: var(--hover); border-left-color: var(--accent); }
      .v-agy-2 .l2-row.is-stale .l2-main { border-left-color: var(--bad); }
      .v-agy-2 .l2-row.is-sel.is-stale .l2-main { border-left-color: var(--bad); }
      .v-agy-2 .l2-chev { width: 14px; text-align: center; color: var(--faint); font-size: 11px; flex: none; }
      .v-agy-2 .l2-sdot { width: 7px; height: 7px; border-radius: 50%; border: 1.5px solid var(--faint); display: inline-block; flex: none; }
      .v-agy-2 .l2-sdot.s-线索, .v-agy-2 .l2-sdot.s-初聊 { background: transparent; border-color: var(--faint); }
      .v-agy-2 .l2-sdot.s-深入 { background: linear-gradient(90deg, var(--muted) 50%, transparent 50%); border-color: var(--muted); }
      .v-agy-2 .l2-sdot.s-立项 { background: var(--muted); border-color: var(--muted); }
      .v-agy-2 .l2-sdot.s-尽调 { background: var(--text); border-color: var(--text); opacity: .7; }
      .v-agy-2 .l2-sdot.s-投决 { background: var(--text); border-color: var(--text); }
      .v-agy-2 .l2-sym { font-size: 11px; line-height: 1; width: 10px; text-align: center; flex: none; }
      .v-agy-2 .l2-sym.ok { color: var(--ok); }
      .v-agy-2 .l2-sym.faint { color: var(--faint); }
      .v-agy-2 .l2-name { font-weight: 600; font-size: 13px; color: var(--text); white-space: nowrap; }
      .v-agy-2 .l2-name.drop { color: var(--faint); text-decoration: line-through; }
      .v-agy-2 .l2-name:hover { text-decoration: underline; text-underline-offset: 3px; }
      .v-agy-2 .l2-fund { font-size: 11px; color: var(--muted); background: var(--field); padding: 1px 7px; border-radius: 999px; white-space: nowrap; }
      .v-agy-2 .l2-para { font-size: 11px; color: var(--faint); border: 1px solid var(--border); padding: 0 6px; border-radius: 999px; white-space: nowrap; }
      .v-agy-2 .l2-snip { flex: 1; min-width: 0; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .v-agy-2 .l2-stale-tag { font-size: 11px; color: var(--bad); font-weight: 600; white-space: nowrap; display: inline-flex; align-items: center; gap: 4px; }
      .v-agy-2 .l2-stale-tag i { width: 6px; height: 6px; border-radius: 50%; background: var(--bad); display: inline-block; }
      .v-agy-2 .l2-date { font-size: 11px; color: var(--faint); white-space: nowrap; min-width: 72px; text-align: right; }
      .v-agy-2 .l2-act { display: inline-flex; align-items: center; gap: 4px; flex: none; }
      .v-agy-2 .l2-btn { height: 22px; padding: 0 7px; font-size: 11px; border-radius: 6px; background: transparent; border: 1px solid transparent; color: var(--muted); }
      .v-agy-2 .l2-btn:hover { background: var(--field); border-color: var(--border); color: var(--text); }
      .v-agy-2 [data-f] > *, .v-agy-2 [data-id] > * { pointer-events: none; }
      .v-agy-2 .l2-exp { padding: 10px 14px 12px 36px; background: var(--surface); border-top: 1px dashed var(--border); display: flex; flex-direction: column; gap: 8px; }
      .v-agy-2 .l2-meta-line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
      .v-agy-2 .l2-reason { font-size: 12px; color: var(--muted); background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; }
      .v-agy-2 .l2-evs { display: flex; flex-direction: column; gap: 4px; border-left: 1px solid var(--border); padding-left: 10px; }
      .v-agy-2 .l2-ev { display: flex; align-items: baseline; gap: 8px; font-size: 12px; }
      .v-agy-2 .l2-ev-d { font-size: 11px; color: var(--faint); white-space: nowrap; }
      .v-agy-2 .l2-ev-t { font-size: 11px; color: var(--muted); white-space: nowrap; }
      .v-agy-2 .l2-ev-x { color: var(--text); flex: 1; min-width: 0; }
      .v-agy-2 .l2-ev-s { font-size: 11px; color: var(--faint); white-space: nowrap; }
      .v-agy-2 .l2-empty { padding: 28px 16px; text-align: center; color: var(--faint); font-size: 12px; }
    `,
    render() {
      const staleCount = engs.filter(isStale).length;
      const investedCount = engs.filter(e => e.outcome === '已投').length;
      const droppedCount = engs.filter(e => e.outcome === '放弃').length;
      const groups = buildGroups();
      const vis = visibleRows(groups);
      if (vis.length && !vis.some(e => e.id === state.selectedKey)) {
        state.selectedKey = vis[0].id;
      }

      const filters = [
        ['all', '全部', engs.length, false],
        ['stale', '超期', staleCount, true],
        ['invested', '已投', investedCount, false],
        ['dropped', '放弃', droppedCount, false]
      ];

      const topBar = `
        <div class="l2-top">
          <span class="l2-title">分组列表</span>
          <div class="l2-filters">
            ${filters.map(([k, lbl, cnt, isBad]) => `
              <button class="l2-ftag${state.filter === k ? ' on' : ''}" data-l2f="${k}">
                ${isBad ? '<span class="l2-bdot"></span>' : ''}${lbl} ${cnt}
              </button>
            `).join('')}
          </div>
          <span class="l2-sp"></span>
          <span class="l2-kbd"><kbd>↑</kbd><kbd>↓</kbd> 移动 · <kbd>Space</kbd> 展开 · <kbd>Enter</kbd> 详情 · <kbd>F</kbd> 文件夹</span>
          <button id="nd" class="p">＋ 新项目</button>
        </div>
      `;

      const listBody = groups.length ? groups.map(g => {
        const col = !!state.collapsed[g.key];
        const gStale = g.items.filter(isStale).length;
        return `
          <div class="l2-grp${col ? ' is-col' : ''}">
            <div class="l2-ghd" data-l2g="${esc(g.key)}">
              <span>${col ? '▸' : '▾'}</span>
              ${g.kind === 'stage' ? `<span class="l2-sdot s-${g.stage}"></span>` : ''}
              <span class="l2-gname">${esc(g.label)}</span>
              <span class="l2-gcnt">${g.items.length} 条</span>
              ${gStale ? `<span class="l2-gstale">· ${gStale} 超期</span>` : ''}
            </div>
            ${col ? '' : g.items.map(e => {
              const d = D_(e.deal);
              const stale = isStale(e);
              const lastE = lastEng(e);
              const dDays = days(lastE);
              const isSel = state.selectedKey === e.id;
              const isExp = !!state.expanded[e.id];
              const allE = eOf(d.id);
              const engEvs = events.filter(x => x.eng === e.id).sort((a, b) => a.week < b.week ? 1 : -1);
              const dealEvs = evOfDeal(d.id);
              const latestEv = engEvs[0] || dealEvs[0];
              const snippet = e.outcome === '放弃' && e.reason
                ? '放弃原因：' + e.reason
                : latestEv ? `${latestEv.type}：${latestEv.text}` : `起始 ${e.started}`;

              return `
                <div class="l2-row${isSel ? ' is-sel' : ''}${stale ? ' is-stale' : ''}" data-l2row="${e.id}">
                  <div class="l2-main" data-l2tog="${e.id}">
                    <span class="l2-chev">${isExp ? '▾' : '▸'}</span>
                    ${statusMark(e)}
                    <span class="l2-name${e.outcome === '放弃' ? ' drop' : ''}" data-id="${d.id}" title="打开项目抽屉">${esc(d.name)}</span>
                    <span class="l2-fund">${esc(e.outcome ? e.outcome + ' · ' + e.fund : e.fund)}</span>
                    ${allE.length > 1 ? `<span class="l2-para">并行 ${allE.length}</span>` : ''}
                    <span class="l2-snip">${esc(snippet)}</span>
                    ${stale ? `<span class="l2-stale-tag"><i></i>超期 ${dDays}天</span>` : ''}
                    <span class="l2-date">${md(lastE)} · ${dDays}天</span>
                    <span class="l2-act">
                      <button class="l2-btn" data-id="${d.id}" title="打开详情抽屉 (Enter)">详情</button>
                      <button class="l2-btn" data-f="${d.id}" title="在 Finder 中打开材料夹 (F)">文件夹</button>
                    </span>
                  </div>
                  ${isExp ? `
                    <div class="l2-exp">
                      <div class="l2-meta-line">
                        <span>起始 ${e.started}</span>
                        <span>·</span>
                        <span>本跟进最近事件 ${lastE}${stale ? ` (<span class="stale">已超期 ${dDays} 天，规则 >30 天</span>)` : ''}</span>
                        ${allE.length > 1 ? `<span>·</span><span>同项目并行：${allE.map(x => `${x.fund}(${x.outcome || x.stage})`).join(' / ')}</span>` : ''}
                      </div>
                      ${e.reason ? `<div class="l2-reason">放弃原因：${esc(e.reason)}</div>` : ''}
                      <div class="l2-evs">
                        ${(engEvs.length ? engEvs : dealEvs).slice(0, 4).map(ev => `
                          <div class="l2-ev">
                            <span class="l2-ev-d">${ev.day || ev.week}</span>
                            <span class="l2-ev-t">[${esc(ev.type)}]</span>
                            <span class="l2-ev-x">${esc(ev.text)}${ev.stageTo ? ' → ' + esc(ev.stageTo) : ''}${ev.outcomeTo ? ' → ' + esc(ev.outcomeTo) : ''}</span>
                            <span class="l2-ev-s">${ev.eng === e.id ? '本跟进' : ev.eng ? esc(E_(ev.eng).fund) : '仅项目'} · ${esc(ev.author)}</span>
                          </div>
                        `).join('') || '<div class="l2-ev"><span class="l2-ev-s">暂无记录事件</span></div>'}
                      </div>
                      <div class="l2-meta-line">
                        <a class="lk" data-id="${d.id}">打开项目详情与阶段推进抽屉 →</a>
                        <a class="lk" data-f="${d.id}">在 Finder 中打开材料夹</a>
                      </div>
                    </div>
                  ` : ''}
                </div>
              `;
            }).join('')}
          </div>
        `;
      }).join('') : '<div class="l2-empty">当前筛选下没有匹配的跟进记录</div>';

      const orphanDeals = state.filter === 'all' ? deals.filter(d => eOf(d.id).length === 0) : [];
      const orphanNote = orphanDeals.length
        ? `<div class="l2-kbd">未建跟进的项目：${orphanDeals.map(d => `<a class="lk" data-id="${d.id}">${esc(d.name)}</a>`).join('、')}</div>`
        : '';

      return `<div class="v-agy-2">${topBar}<div class="l2-list">${listBody}</div>${orphanNote}</div>`;
    },
    bind(root) {
      const box = root.querySelector('.v-agy-2');
      if (!box) return;

      box.addEventListener('click', ev => {
        const fb = ev.target.closest('[data-l2f]');
        if (fb) {
          state.filter = fb.dataset.l2f;
          state.selectedKey = null;
          render();
          return;
        }
        const gb = ev.target.closest('[data-l2g]');
        if (gb) {
          const k = gb.dataset.l2g;
          state.collapsed[k] = !state.collapsed[k];
          render();
          return;
        }
        // Let host handle data-id / data-f / #nd directly without toggling row expand
        if (ev.target.closest('[data-id], [data-f], #nd')) return;
        const tog = ev.target.closest('[data-l2tog]');
        if (tog) {
          const id = tog.dataset.l2tog;
          state.selectedKey = id;
          state.expanded[id] = !state.expanded[id];
          render();
        }
      });

      if (!state.keyBound) {
        state.keyBound = true;
        document.addEventListener('keydown', ev => {
          if (tab !== 'base' || cur.ledger !== 'agy-2') return;
          if (modal) return;
          const act = document.activeElement;
          if (act && (/INPUT|TEXTAREA|SELECT/.test(act.tagName) || act.isContentEditable)) return;
          if (act && act.closest('#side')) return;

          const groups = buildGroups();
          const vis = visibleRows(groups);
          if (!vis.length) return;
          let idx = vis.findIndex(e => e.id === state.selectedKey);
          if (idx < 0) idx = 0;

          if (ev.key === 'ArrowDown' || ev.key === 'j') {
            ev.preventDefault();
            const nx = vis[Math.min(vis.length - 1, idx + 1)];
            state.selectedKey = nx.id;
            render();
            const el = document.querySelector(`.v-agy-2 [data-l2row="${nx.id}"]`);
            if (el) el.scrollIntoView({ block: 'nearest' });
          } else if (ev.key === 'ArrowUp' || ev.key === 'k') {
            ev.preventDefault();
            const pv = vis[Math.max(0, idx - 1)];
            state.selectedKey = pv.id;
            render();
            const el = document.querySelector(`.v-agy-2 [data-l2row="${pv.id}"]`);
            if (el) el.scrollIntoView({ block: 'nearest' });
          } else if (ev.key === ' ') {
            ev.preventDefault();
            const curRow = vis[idx];
            state.expanded[curRow.id] = !state.expanded[curRow.id];
            render();
          } else if (ev.key === 'Enter') {
            if (act && act.tagName === 'BUTTON') return;
            ev.preventDefault();
            openDeal(vis[idx].deal);
          } else if (ev.key === 'f' || ev.key === 'F') {
            ev.preventDefault();
            openFolder(vis[idx].deal);
          }
        });
      }
    }
  };
})();
