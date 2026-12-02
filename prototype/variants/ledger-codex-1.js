// 用一列公司档案把超期的跟进放在最前，紧接着展示最近三条事件与材料夹入口。
VARIANTS.ledger['codex-1'] = {
  name: '公司档案墙',
  css: `
    .v-codex-1 { max-width: 900px; margin: 0 auto; padding-bottom: 56px; container-type: inline-size; }
    .v-codex-1 [hidden] { display: none; }
    .v-codex-1 button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .v-codex-1 .wall-title, .v-codex-1 .wall-tools, .v-codex-1 .wall-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .v-codex-1 .wall-title { justify-content: space-between; margin-bottom: 14px; }
    .v-codex-1 .wall-title h1 { margin: 0; font-size: 22px; font-weight: 600; }
    .v-codex-1 .wall-title p { margin: 2px 0 0; color: var(--muted); }
    .v-codex-1 .wall-tools { justify-content: space-between; margin-bottom: 16px; }
    .v-codex-1 .wall-tools input { width: 200px; max-width: 100%; }
    .v-codex-1 .wall-filters button { height: 28px; border: 1px solid var(--border); border-radius: 999px; background: transparent; }
    .v-codex-1 .wall-filters button[aria-pressed="true"] { border-color: var(--muted); background: var(--field); font-weight: 600; }
    .v-codex-1 .dossier { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 12px 14px; margin-bottom: 14px; }
    .v-codex-1 .dossier.overdue { border-color: var(--bad); border-left-width: 4px; padding-left: 11px; }
    .v-codex-1 .dossier-head, .v-codex-1 .dossier-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .v-codex-1 .dossier-head h2 { margin: 0; }
    .v-codex-1 .dossier-head button { height: auto; padding: 2px 6px; margin-left: -6px; text-align: left; background: transparent; font-size: 16px; font-weight: 600; white-space: normal; }
    .v-codex-1 .dossier-head button:hover { background: var(--hover); }
    .v-codex-1 .attention { color: var(--bad); font-weight: 600; }
    .v-codex-1 .dossier h3 { margin: 0; font-size: 12px; color: var(--muted); font-weight: 600; }
    .v-codex-1 .dossier ul { list-style: none; padding: 0; margin: 5px 0 0; }
    .v-codex-1 .followups { margin: 8px 0 12px; }
    .v-codex-1 .followups li { padding: 5px 9px; border-left: 2px solid var(--border); background: var(--bg); margin-top: 3px; overflow-wrap: anywhere; }
    .v-codex-1 .followups li.overdue { border-left-color: var(--bad); }
    .v-codex-1 .followup-label { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 10px; }
    .v-codex-1 .followup-label strong { min-width: 5em; font-weight: 600; }
    .v-codex-1 .status { min-width: 4em; }
    .v-codex-1 .status span { display: inline-block; width: 1.25em; }
    .v-codex-1 .status .invested { color: var(--ok); }
    .v-codex-1 .status .early { color: var(--muted); }
    .v-codex-1 .dossier small, .v-codex-1 .empty { color: var(--muted); font-size: 12px; }
    .v-codex-1 .dossier-foot { padding-top: 8px; border-top: 1px solid var(--border); }
    .v-codex-1 .dossier-foot button { border-color: var(--border); }
    .v-codex-1 .event-excerpts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .v-codex-1 .event-excerpts li { padding: 1px 12px; border-left: 1px solid var(--border); min-width: 0; }
    .v-codex-1 .event-excerpts li:first-child { border-left: 0; padding-left: 0; }
    .v-codex-1 .event-excerpts span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
    @container (max-width: 500px) {
      .v-codex-1 .event-excerpts { grid-template-columns: 1fr; }
      .v-codex-1 .event-excerpts li { border-left: 0; padding: 4px 0; }
    }
  `,
  filter: '全部',
  query: '',
  render() {
    const filters = ['全部', '超期', '进行中', '已投', '放弃'];
    const markers = { 线索: '○', 初聊: '○', 深入: '◐', 立项: '◕', 尽调: '●', 投决: '●', 已投: '●', 放弃: '⊘', 观察池: '◌' };
    const projects = deals.map(deal => {
      const followups = eOf(deal.id).sort((a, b) => Number(isStale(b)) - Number(isStale(a))
        || Number(Boolean(a.outcome)) - Number(Boolean(b.outcome))
        || lastEng(a).localeCompare(lastEng(b)));
      return { deal, followups, overdue: followups.filter(isStale) };
    }).sort((a, b) => Number(Boolean(b.overdue.length)) - Number(Boolean(a.overdue.length))
      || (a.overdue[0] && b.overdue[0] ? lastEng(a.overdue[0]).localeCompare(lastEng(b.overdue[0])) : 0));
    const dossier = ({ deal, followups, overdue }) => {
      const recent = evOfDeal(deal.id).sort((a, b) => (b.day || b.week).localeCompare(a.day || a.week)).slice(0, 3);
      const states = [overdue.length ? '超期' : '', ...followups.map(e => e.outcome || '进行中')];
      return `<article class="dossier${overdue.length ? ' overdue' : ''}" data-wall-states="${esc(states.join(' '))}"
          data-wall-name="${esc([deal.name, deal.company].filter(Boolean).join(' '))}">
        <header class="dossier-head">
          <h2><button type="button" data-id="${esc(deal.id)}" aria-label="打开 ${esc(deal.name)} 详情">${esc(deal.name)} ↗</button></h2>
          ${overdue.length ? `<span class="attention">● ${overdue.length} 条跟进超期未动</span>` : ''}
        </header>
        <div class="followups"><h3>跟进 · ${followups.length} 条</h3>
          ${followups.length ? `<ul>${followups.map(e => {
            const status = e.outcome || e.stage;
            const stale = isStale(e);
            const markerClass = status === '已投' ? 'invested' : ['线索', '初聊', '观察池', '放弃'].includes(status) ? 'early' : '';
            return `<li class="${stale ? 'overdue' : ''}"><div class="followup-label">
              <strong>${esc(e.fund)}</strong><span class="status"><span class="${markerClass}" aria-hidden="true">${markers[status] || '○'}</span>${esc(status)}</span>
              ${stale ? `<span class="attention">超期 · ${days(lastEng(e))} 天未动</span>` : ''}
              ${e.outcome === '放弃' && e.reason ? `<small>放弃原因 · ${esc(e.reason)}</small>` : ''}
            </div></li>`;
          }).join('')}</ul>` : '<small>暂无跟进</small>'}
        </div>
        <div class="dossier-foot"><h3>最近事件${recent.length ? ` · 最近一次 ${esc(recent[0].day || recent[0].week)}` : ''}</h3>
          <button type="button" data-f="${esc(deal.id)}" aria-label="在 Finder 中打开 ${esc(deal.name)} 的材料夹">打开材料夹</button>
        </div>
        ${recent.length ? `<ul class="event-excerpts">${recent.map(e => `<li title="${esc(e.text)}">
          <small>${md(e.day || e.week)} · ${esc(e.type)}</small><span>${esc(e.text)}</span></li>`).join('')}</ul>` : '<small>暂无事件</small>'}
      </article>`;
    };
    const staleCount = projects.reduce((count, p) => count + p.overdue.length, 0);
    return `<section class="v-codex-1">
      <header class="wall-title"><div><h1>公司档案墙</h1><p>${projects.length} 个项目 · ${staleCount} 条跟进超期未动</p></div>
        <button type="button" class="p" id="nd">＋ 新建项目</button></header>
      <div class="wall-tools"><div class="wall-filters" role="group" aria-label="筛选项目">
        ${filters.map(f => `<button type="button" data-wall-filter="${f}" aria-pressed="${f === this.filter}">${f}</button>`).join('')}
      </div><input type="search" data-wall-search aria-label="搜索公司" placeholder="搜索公司" value="${esc(this.query)}"></div>
      <div>${projects.map(dossier).join('')}</div>
      <p class="empty" data-wall-empty role="status" hidden>没有符合条件的项目。 <button type="button" data-wall-reset>清除筛选</button></p>
    </section>`;
  },
  bind(root) {
    const wall = root.querySelector('.v-codex-1');
    const search = wall.querySelector('[data-wall-search]');
    const cards = [...wall.querySelectorAll('[data-wall-states]')];
    const buttons = [...wall.querySelectorAll('[data-wall-filter]')];
    const update = () => {
      const query = this.query.trim().toLocaleLowerCase();
      cards.forEach(card => {
        const filterMatches = this.filter === '全部' || card.dataset.wallStates.split(' ').includes(this.filter);
        card.hidden = !filterMatches || !card.dataset.wallName.toLocaleLowerCase().includes(query);
      });
      buttons.forEach(button => button.setAttribute('aria-pressed', button.dataset.wallFilter === this.filter));
      wall.querySelector('[data-wall-empty]').hidden = cards.some(card => !card.hidden);
    };
    search.addEventListener('input', () => { this.query = search.value; update(); });
    buttons.forEach(button => button.addEventListener('click', () => { this.filter = button.dataset.wallFilter; update(); }));
    wall.querySelector('[data-wall-reset]').addEventListener('click', () => {
      this.filter = '全部';
      search.value = this.query = '';
      update();
      search.focus();
    });
    update();
  },
};
