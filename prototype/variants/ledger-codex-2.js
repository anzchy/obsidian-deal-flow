// 用同一条九十天时间轴对齐所有项目和并行跟进，让每段超期虚线直达今天。
VARIANTS.ledger['codex-2'] = {
  name: '时间带',
  css: `
    .v-codex-2 { padding-bottom: 56px; }
    .v-codex-2 button:focus-visible, .v-codex-2 .tape:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .v-codex-2 .tape-head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
    .v-codex-2 .tape-head h1 { margin: 0; font-size: 22px; font-weight: 600; }
    .v-codex-2 .tape-head p { margin: 2px 0 0; color: var(--muted); }
    .v-codex-2 .tape-legend { display: flex; gap: 8px 16px; flex-wrap: wrap; margin: 14px 0 8px; padding: 0; list-style: none; color: var(--muted); font-size: 12px; }
    .v-codex-2 .tape-legend b { font-weight: 600; }
    .v-codex-2 .tape-alert { color: var(--bad); font-weight: 600; }
    .v-codex-2 .tape { overflow: auto; max-height: max(380px, calc(100dvh - 278px)); border-block: 1px solid var(--border); }
    .v-codex-2 .tape-board { min-width: 720px; }
    .v-codex-2 .tape-axis, .v-codex-2 .tape-lane { display: flex; }
    .v-codex-2 .tape-axis { position: sticky; top: 0; z-index: 3; background: var(--bg); border-bottom: 1px solid var(--border); }
    .v-codex-2 .tape-row { border-bottom: 1px solid var(--border); cursor: pointer; }
    .v-codex-2 .tape-row:last-child { border-bottom: 0; }
    .v-codex-2 .tape-key { position: sticky; left: 0; z-index: 2; flex: 0 0 clamp(152px, 26vw, 248px); min-width: 0; background: var(--bg); padding: 4px 10px; border-right: 1px solid var(--border); overflow-wrap: anywhere; }
    .v-codex-2 .tape-row:hover .tape-key, .v-codex-2 .tape-row:focus-within .tape-key, .v-codex-2 .tape-row:hover, .v-codex-2 .tape-row:focus-within { background: var(--surface); }
    .v-codex-2 .tape-project { padding-top: 8px; }
    .v-codex-2 .tape-name { display: flex; justify-content: space-between; align-items: start; gap: 5px; }
    .v-codex-2 .tape-name button { background: transparent; min-width: 0; height: auto; padding: 1px 4px; text-align: left; }
    .v-codex-2 .tape-name button[data-id] { padding-left: 0; font-size: 15px; font-weight: 600; }
    .v-codex-2 .tape-name button[data-f] { white-space: nowrap; color: var(--muted); font-size: 11px; border-color: var(--border); }
    .v-codex-2 .tape-key small { display: block; color: var(--muted); font-size: 11px; }
    .v-codex-2 .tape-key .tape-alert { color: var(--bad); }
    .v-codex-2 .tape-invested { color: var(--ok); }
    .v-codex-2 .tape-followup { font-size: 12px; }
    .v-codex-2 .tape-track { position: relative; flex: 1; min-width: 0; min-height: 30px; }
    .v-codex-2 .tape-runway { position: absolute; inset: 0 38px 0 34px; }
    .v-codex-2 .tape-tick { position: absolute; inset-block: 0; border-left: 1px solid var(--border); left: var(--at); }
    .v-codex-2 .tape-tick.now { border-color: var(--muted); }
    .v-codex-2 .tape-axis .tape-key { padding: 10px; color: var(--muted); }
    .v-codex-2 .tape-axis .tape-tick span { position: absolute; top: 10px; white-space: nowrap; transform: translateX(-50%); font-size: 11px; color: var(--muted); background: var(--bg); padding: 0 3px; }
    .v-codex-2 .tape-axis .now span { color: var(--text); font-weight: 600; }
    .v-codex-2 .tape-line, .v-codex-2 .tape-dot { position: absolute; top: 50%; transform: translateY(-50%); }
    .v-codex-2 .tape-line { border-top: 2px solid var(--muted); left: var(--from); right: calc(100% - var(--to)); }
    .v-codex-2 .tape-line.late { border-top: 2px dashed var(--bad); }
    .v-codex-2 .tape-dot { left: var(--at); transform: translate(-50%, -50%); width: 8px; height: 8px; border-radius: 50%; border: 1px solid var(--bg); background: var(--text); }
    .v-codex-2 .tape-dot.cluster { width: 10px; height: 10px; outline: 1px solid var(--text); }
  `,
  render() {
    const range = 89;
    const start = addDays(TODAYS, -range);
    const position = day => `${100 * Math.max(0, Math.min(range, range - days(day))) / range}%`;
    const ticks = [0, 15, 30, 45, 60, 75, 89].map(offset => addDays(start, offset));
    const tickMarks = labels => ticks.map(day => `<span class="tape-tick${day === TODAYS ? ' now' : ''}" style="--at:${position(day)}">${labels ? `<span>${day === TODAYS ? '今天 ' : ''}${md(day)}</span>` : ''}</span>`).join('');
    const gridLines = tickMarks(false);
    const track = (label, contents) => `<div class="tape-track" role="img" aria-label="${esc(label)}"><div class="tape-runway">${gridLines}${contents}</div></div>`;
    const marker = { 线索: '○', 初聊: '○', 深入: '◐', 立项: '◕', 尽调: '●', 投决: '●', 已投: '●', 放弃: '⊘', 观察池: '◌' };
    const eventDay = event => event.day || event.week;
    const describeEvents = list => list.map(e => `${eventDay(e)} · ${e.type} · ${e.text}`).join('；');
    const eventDots = list => {
      const byDay = new Map();
      list.forEach(e => {
        const day = eventDay(e);
        if (!byDay.has(day)) byDay.set(day, []);
        byDay.get(day).push(e);
      });
      return [...byDay].map(([day, sameDay]) => `<span class="tape-dot${sameDay.length > 1 ? ' cluster' : ''}" style="--at:${position(day)}" title="${esc(describeEvents(sameDay))}"></span>`).join('');
    };
    const line = (from, to, late = false) => `<span class="tape-line${late ? ' late' : ''}" style="--from:${position(from)};--to:${position(to)}"></span>`;
    const projects = deals.map(deal => {
      const all = evOfDeal(deal.id).sort((a, b) => eventDay(b).localeCompare(eventDay(a)));
      const followups = eOf(deal.id).sort((a, b) => Number(Boolean(a.outcome)) - Number(Boolean(b.outcome)));
      const recent = all.length ? eventDay(all[0]) : '';
      const lastActivity = recent || followups.map(e => e.started).sort().pop() || '';
      return { deal, all, recent, followups, lastActivity };
    }).sort((a, b) => a.lastActivity.localeCompare(b.lastActivity) || a.deal.name.localeCompare(b.deal.name, 'zh'));
    const renderRow = ({ deal, all, recent, followups, lastActivity }) => {
      const visible = all.filter(e => eventDay(e) >= start && eventDay(e) <= TODAYS);
      const followupIds = new Set(followups.map(e => e.id));
      const projectEvents = visible.filter(e => !followupIds.has(e.eng));
      const summary = recent ? `最近事件 ${recent}` : lastActivity ? `尚无事件 · 最近发起 ${lastActivity}` : '尚无事件或跟进';
      return `<div class="tape-row" data-tape-deal="${esc(deal.id)}"><div class="tape-lane">
        <div class="tape-key tape-project"><div class="tape-name">
          <button type="button" data-id="${esc(deal.id)}" aria-label="打开 ${esc(deal.name)} 详情">${esc(deal.name)}</button>
          <button type="button" data-f="${esc(deal.id)}" aria-label="在 Finder 中打开 ${esc(deal.name)} 的材料夹">材料夹</button>
        </div><small>${esc(summary)}</small></div>
        ${track(`${deal.name} · 项目事件${projectEvents.length ? ' · ' + describeEvents(projectEvents) : ' · 近 90 天无仅归属项目的事件'}`, eventDots(projectEvents))}</div>
        ${followups.map(e => {
          const status = e.outcome || e.stage;
          const stale = isStale(e);
          const cutoff = addDays(lastEng(e), 30);
          const heads = visible.filter(event => event.eng === e.id);
          const path = e.outcome || e.started > TODAYS ? '' : stale
            ? (e.started < cutoff && cutoff > start ? line(e.started, cutoff) : '') + line(cutoff < e.started ? e.started : cutoff, TODAYS, true)
            : line(e.started, TODAYS);
          const overdue = stale ? `超期 · ${days(lastEng(e))} 天未动` : '';
          return `<div class="tape-lane"><div class="tape-key tape-followup">
            <span class="${status === '已投' ? 'tape-invested' : ''}" aria-hidden="true">${marker[status] || '○'}</span>
            ${esc(e.fund)} · ${esc(status)}
            ${stale ? `<small class="tape-alert">${overdue}</small>` : ''}
            ${e.outcome === '放弃' && e.reason ? `<small>放弃原因 · ${esc(e.reason)}</small>` : ''}
          </div>${track([`${e.fund} · ${status}`, overdue, describeEvents(heads)].filter(Boolean).join(' · '), path + eventDots(heads))}</div>`;
        }).join('')}
      </div>`;
    };
    const staleCount = projects.reduce((count, p) => count + p.followups.filter(isStale).length, 0);
    return `<section class="v-codex-2"><header class="tape-head"><div><h1>时间带</h1>
      <p>最近 90 天 · ${esc(start)} 至 ${esc(TODAYS)} · 最久没动的项目在前</p></div>
      <button type="button" class="p" id="nd">＋ 新建项目</button></header>
      <ul class="tape-legend"><li><b>●</b> 事件</li><li><b>━</b> 进行中的跟进</li>
        <li><b class="tape-alert">┅</b> 超期未动 · ${staleCount} 条跟进</li></ul>
      ${projects.length ? `<div class="tape" tabindex="0" role="region" aria-label="项目跟进时间带，可横向滚动"><div class="tape-board">
        <div class="tape-axis"><div class="tape-key">项目 / 并行跟进</div><div class="tape-track"><div class="tape-runway">${tickMarks(true)}</div></div></div>
        ${projects.map(renderRow).join('')}</div></div>` : '<p>暂无项目。</p>'}
    </section>`;
  },
  bind(root) {
    const tape = root.querySelector('.tape');
    if (!tape) return;
    tape.addEventListener('keydown', event => {
      if (event.target === tape && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) event.stopPropagation();
    });
    tape.addEventListener('click', event => {
      if (event.target.closest('button')) return;
      const row = event.target.closest('[data-tape-deal]');
      if (row) openDeal(row.dataset.tapeDeal);
    });
  },
};
