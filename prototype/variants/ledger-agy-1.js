// 核心想法：以「基金(3泳道) × 阶段(6列)」二维管线矩阵直观呈现所有进行中跟进，超期卡片用红点与左红边强提醒，顶部汇总关键数字，已结束项目收拢在底部窄条。
VARIANTS.ledger['agy-1'] = {
  name: '管线泳道',
  css: `
    .v-agy-1 { display: flex; flex-direction: column; gap: 14px; font-variant-numeric: tabular-nums; }
    .v-agy-1 .l1-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .v-agy-1 .l1-title { font-size: 15px; font-weight: 600; margin: 0; }
    .v-agy-1 .l1-stats { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 6px 12px; }
    .v-agy-1 .l1-stat { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); padding: 2px 8px; border-radius: 999px; border: 1px solid transparent; }
    .v-agy-1 .l1-stat b { color: var(--text); font-weight: 600; font-size: 13px; }
    .v-agy-1 .l1-stat.is-btn { cursor: pointer; background: var(--bg); border-color: var(--border); }
    .v-agy-1 .l1-stat.is-btn:hover { border-color: var(--faint); }
    .v-agy-1 .l1-stat.is-btn.on { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
    .v-agy-1 .l1-stat.is-btn.on b { color: var(--on-accent); }
    .v-agy-1 .l1-stat.is-btn.on .l1-dot { background: var(--on-accent); }
    .v-agy-1 .l1-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex: none; }
    .v-agy-1 .l1-dot.bad { background: var(--bad); }
    .v-agy-1 .l1-dot.ok { background: var(--ok); }
    .v-agy-1 .l1-dot.muted { background: var(--muted); }
    .v-agy-1 .l1-sp { flex: 1; }
    .v-agy-1 .l1-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 16px; background: var(--surface); }
    .v-agy-1 .l1-grid { display: grid; grid-template-columns: 126px repeat(6, minmax(140px, 1fr)); min-width: 960px; }
    .v-agy-1 .l1-ch { padding: 10px 10px 8px; border-bottom: 1px solid var(--border); border-left: 1px solid var(--border); font-size: 12px; color: var(--muted); display: flex; align-items: center; justify-content: space-between; background: var(--bg); }
    .v-agy-1 .l1-ch:first-child { border-left: 0; font-weight: 600; color: var(--faint); }
    .v-agy-1 .l1-ch .l1-stg { display: inline-flex; align-items: center; gap: 6px; color: var(--text); font-weight: 600; }
    .v-agy-1 .l1-ch .l1-cnt { font-size: 11px; color: var(--faint); }
    .v-agy-1 .l1-rh { padding: 12px 10px; border-bottom: 1px solid var(--border); background: var(--bg); display: flex; flex-direction: column; justify-content: space-between; gap: 6px; }
    .v-agy-1 .l1-rh.last { border-bottom: 0; }
    .v-agy-1 .l1-fn { font-size: 13px; font-weight: 600; color: var(--text); }
    .v-agy-1 .l1-fmeta { font-size: 11px; color: var(--faint); display: flex; flex-direction: column; gap: 2px; }
    .v-agy-1 .l1-fstale { color: var(--bad); font-weight: 600; display: inline-flex; align-items: center; gap: 4px; }
    .v-agy-1 .l1-cell { padding: 8px; border-bottom: 1px solid var(--border); border-left: 1px solid var(--border); display: flex; flex-direction: column; gap: 7px; min-height: 92px; }
    .v-agy-1 .l1-cell.last { border-bottom: 0; }
    .v-agy-1 .l1-empty { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--faint); font-size: 11px; opacity: .45; user-select: none; }
    .v-agy-1 .l1-card { background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 8px 9px; cursor: pointer; display: flex; flex-direction: column; gap: 4px; transition: border-color .12s ease-out, opacity .12s ease-out; }
    .v-agy-1 .l1-card:hover { border-color: var(--faint); }
    .v-agy-1 .l1-card.is-stale { border-color: var(--bad); border-left: 3px solid var(--bad); padding-left: 7px; }
    .v-agy-1 .l1-card.dim { opacity: .28; }
    .v-agy-1 .l1-ctop { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; }
    .v-agy-1 .l1-cname { font-size: 13px; font-weight: 600; color: var(--text); line-height: 1.3; word-break: break-word; }
    .v-agy-1 .l1-fbtn { height: 20px; min-width: 24px; padding: 0 6px; font-size: 11px; border-radius: 6px; background: var(--field); color: var(--muted); border: 1px solid transparent; flex: none; }
    .v-agy-1 .l1-fbtn:hover { color: var(--text); border-color: var(--border); background: var(--hover); }
    .v-agy-1 [data-f] > * { pointer-events: none; }
    .v-agy-1 .l1-cmeta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 11px; color: var(--faint); }
    .v-agy-1 .l1-sbadge { color: var(--bad); font-weight: 600; display: inline-flex; align-items: center; gap: 4px; }
    .v-agy-1 .l1-para { font-size: 11px; padding: 0 5px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
    .v-agy-1 .l1-ev { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .v-agy-1 .l1-mask { font-size: 11px; color: var(--bad); opacity: .85; }
    .v-agy-1 .l1-sdot { width: 7px; height: 7px; border-radius: 50%; border: 1.5px solid var(--faint); display: inline-block; flex: none; }
    .v-agy-1 .l1-sdot.s-线索, .v-agy-1 .l1-sdot.s-初聊 { background: transparent; border-color: var(--faint); }
    .v-agy-1 .l1-sdot.s-深入 { background: linear-gradient(90deg, var(--muted) 50%, transparent 50%); border-color: var(--muted); }
    .v-agy-1 .l1-sdot.s-立项 { background: var(--muted); border-color: var(--muted); }
    .v-agy-1 .l1-sdot.s-尽调 { background: var(--text); border-color: var(--text); opacity: .7; }
    .v-agy-1 .l1-sdot.s-投决 { background: var(--text); border-color: var(--text); }
    .v-agy-1 .l1-done { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 9px 12px; display: flex; flex-direction: column; gap: 8px; }
    .v-agy-1 .l1-done-hd { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; cursor: pointer; user-select: none; }
    .v-agy-1 .l1-done-hd b { font-size: 12px; font-weight: 600; color: var(--muted); }
    .v-agy-1 .l1-done-row { display: flex; align-items: stretch; gap: 8px; overflow-x: auto; padding-bottom: 2px; }
    .v-agy-1 .l1-dchip { flex: 0 0 auto; max-width: 280px; background: var(--bg); border: 1px solid var(--border); border-radius: 10px; padding: 7px 10px; cursor: pointer; display: flex; flex-direction: column; gap: 3px; }
    .v-agy-1 .l1-dchip:hover { border-color: var(--faint); }
    .v-agy-1 .l1-dchip.dim { opacity: .28; }
    .v-agy-1 .l1-dtop { display: flex; align-items: center; gap: 6px; font-size: 12px; }
    .v-agy-1 .l1-dname { font-weight: 600; color: var(--text); }
    .v-agy-1 .l1-dname.drop { color: var(--faint); text-decoration: line-through; }
    .v-agy-1 .l1-out { font-size: 11px; color: var(--muted); display: inline-flex; align-items: center; gap: 4px; }
    .v-agy-1 .l1-sym { font-size: 11px; line-height: 1; }
    .v-agy-1 .l1-sym.inv { color: var(--ok); }
    .v-agy-1 .l1-sym.drop, .v-agy-1 .l1-sym.watch { color: var(--faint); }
    .v-agy-1 .l1-reason { font-size: 11px; color: var(--faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .v-agy-1 .l1-hint { font-size: 11px; color: var(--faint); }
  `,
  _onlyStale: false,
  _doneOpen: true,
  render() {
    const activeEngs = engs.filter(e => !e.outcome);
    const staleEngs = activeEngs.filter(isStale);
    const endedEngs = engs.filter(e => e.outcome);
    const investedCount = endedEngs.filter(e => e.outcome === '已投').length;
    const droppedCount = endedEngs.filter(e => e.outcome === '放弃').length;
    const watchCount = endedEngs.filter(e => e.outcome === '观察池').length;
    const activeDealIds = new Set(activeEngs.map(e => e.deal));
    const orphanDeals = deals.filter(d => eOf(d.id).length === 0);

    const outSymbol = o => o === '已投'
      ? '<span class="l1-sym inv">●</span>'
      : o === '放弃'
        ? '<span class="l1-sym drop">⊘</span>'
        : '<span class="l1-sym watch">◌</span>';

    const topBar = `
      <div class="l1-head">
        <span class="l1-title">管线泳道</span>
        <div class="l1-stats">
          <span class="l1-stat"><span class="l1-dot muted"></span>进行中 <b>${activeEngs.length}</b> 条 (${activeDealIds.size} 家)</span>
          <span class="l1-stat is-btn${this._onlyStale ? ' on' : ''}" data-l1stale="1" title="点击高亮或取消仅看超期">
            <span class="l1-dot bad"></span>超期未动 <b>${staleEngs.length}</b>
          </span>
          <span class="l1-stat"><span class="l1-dot ok"></span>已投 <b>${investedCount}</b></span>
          <span class="l1-stat">已结束 <b>${endedEngs.length}</b></span>
        </div>
        <span class="l1-sp"></span>
        <span class="l1-hint">点击卡片开右侧抽屉推进阶段</span>
        <button id="nd" class="p">＋ 新项目</button>
      </div>
    `;

    const colHeaders = `
      <div class="l1-ch">基金 \\ 阶段</div>
      ${STAGES.map(st => {
        const cnt = activeEngs.filter(e => e.stage === st).length;
        return `<div class="l1-ch"><span class="l1-stg"><span class="l1-sdot s-${st}"></span>${st}</span><span class="l1-cnt">${cnt}</span></div>`;
      }).join('')}
    `;

    const rows = FUNDS.map((fund, fIdx) => {
      const isLastRow = fIdx === FUNDS.length - 1;
      const fundEngs = activeEngs.filter(e => e.fund === fund);
      const fundStale = fundEngs.filter(isStale).length;

      const rowHead = `
        <div class="l1-rh${isLastRow ? ' last' : ''}">
          <div class="l1-fn">${esc(fund)}</div>
          <div class="l1-fmeta">
            <span>进行中 ${fundEngs.length} 条</span>
            ${fundStale ? `<span class="l1-fstale"><span class="l1-dot bad"></span>${fundStale} 条超期</span>` : '<span>无超期</span>'}
          </div>
        </div>
      `;

      const cells = STAGES.map(stage => {
        const list = fundEngs
          .filter(e => e.stage === stage)
          .sort((a, b) => (isStale(b) ? 1 : 0) - (isStale(a) ? 1 : 0) || days(lastEng(b)) - days(lastEng(a)));

        const inner = list.length ? list.map(e => {
          const d = D_(e.deal);
          const stale = isStale(e);
          const lastE = lastEng(e);
          const dDays = days(lastE);
          const dealLast = lastDeal(d.id);
          const masked = stale && dealLast && dealLast > lastE;
          const allE = eOf(d.id);
          const engEvs = events.filter(x => x.eng === e.id).sort((a, b) => a.week < b.week ? 1 : -1);
          const latestEv = engEvs[0] || evOfDeal(d.id)[0];
          const dim = this._onlyStale && !stale;

          return `
            <div class="card l1-card${stale ? ' is-stale' : ''}${dim ? ' dim' : ''}" data-id="${d.id}">
              <div class="l1-ctop">
                <span class="l1-cname">${esc(d.name)}</span>
                <button class="l1-fbtn" data-f="${d.id}" title="在 Finder 中打开材料夹">文件夹</button>
              </div>
              <div class="l1-cmeta">
                ${stale
                  ? `<span class="l1-sbadge"><span class="l1-dot bad"></span>超期 ${dDays}天</span>`
                  : `<span>${dDays}天前 · ${md(lastE)}</span>`
                }
                ${allE.length > 1 ? `<span class="l1-para" title="该项目共有 ${allE.length} 条跟进">并行 ${allE.length}</span>` : ''}
              </div>
              ${masked ? `<div class="l1-mask">项目另有近期动态(${md(dealLast)})，此条未动</div>` : ''}
              ${latestEv ? `<div class="l1-ev" title="${esc(latestEv.text)}">${esc(latestEv.type)}：${esc(latestEv.text)}</div>` : `<div class="l1-ev">起始 ${md(e.started)} · 暂无事件</div>`}
            </div>
          `;
        }).join('') : '<div class="l1-empty">—</div>';

        return `<div class="l1-cell${isLastRow ? ' last' : ''}">${inner}</div>`;
      }).join('');

      return rowHead + cells;
    }).join('');

    const matrix = `<div class="l1-wrap"><div class="l1-grid">${colHeaders}${rows}</div></div>`;

    const doneStrip = `
      <div class="l1-done">
        <div class="l1-done-hd" data-l1done="1">
          <b>${this._doneOpen ? '▾' : '▸'} 已结束跟进 (${endedEngs.length})</b>
          <span class="l1-out"><span class="l1-sym inv">●</span> 已投 ${investedCount}</span>
          <span class="l1-out"><span class="l1-sym drop">⊘</span> 放弃 ${droppedCount}</span>
          <span class="l1-out"><span class="l1-sym watch">◌</span> 观察池 ${watchCount}</span>
          ${orphanDeals.length ? `<span class="l1-out">未建跟进 ${orphanDeals.length}</span>` : ''}
          <span class="l1-sp"></span>
          <span class="l1-hint">已投可在抽屉继续记投后事件 · 放弃保留原因</span>
        </div>
        ${this._doneOpen ? `
          <div class="l1-done-row">
            ${endedEngs.map(e => {
              const d = D_(e.deal);
              const lastE = lastEng(e);
              const latestEv = events.filter(x => x.eng === e.id).sort((a, b) => a.week < b.week ? 1 : -1)[0];
              return `
                <div class="eng l1-dchip${this._onlyStale ? ' dim' : ''}" data-id="${d.id}">
                  <div class="l1-dtop">
                    ${outSymbol(e.outcome)}
                    <span class="l1-dname${e.outcome === '放弃' ? ' drop' : ''}">${esc(d.name)}</span>
                    <span class="l1-out">${esc(e.outcome)} · ${esc(e.fund)}</span>
                    <span class="l1-sp"></span>
                    <button class="l1-fbtn" data-f="${d.id}" title="在 Finder 中打开材料夹">文件夹</button>
                  </div>
                  ${e.reason
                    ? `<div class="l1-reason" title="${esc(e.reason)}">原因：${esc(e.reason)}</div>`
                    : `<div class="l1-reason">最近：${md(lastE)}${latestEv ? ' · ' + esc(latestEv.text) : ''}</div>`
                  }
                </div>
              `;
            }).join('')}
            ${orphanDeals.map(d => `
              <div class="eng l1-dchip" data-id="${d.id}">
                <div class="l1-dtop">
                  <span class="l1-sym watch">◌</span>
                  <span class="l1-dname">${esc(d.name)}</span>
                  <span class="l1-out">暂无跟进</span>
                  <span class="l1-sp"></span>
                  <button class="l1-fbtn" data-f="${d.id}">文件夹</button>
                </div>
                <div class="l1-reason">点击打开抽屉新建跟进</div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;

    return `<div class="v-agy-1">${topBar}${matrix}${doneStrip}</div>`;
  },
  bind(root) {
    const box = root.querySelector('.v-agy-1');
    if (!box) return;
    box.addEventListener('click', ev => {
      const sb = ev.target.closest('[data-l1stale]');
      if (sb) {
        this._onlyStale = !this._onlyStale;
        render();
        return;
      }
      const db = ev.target.closest('[data-l1done]');
      if (db) {
        this._doneOpen = !this._doneOpen;
        render();
      }
    });
  }
};
