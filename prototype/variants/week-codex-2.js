// 把 AI 草稿直接铺成可用键盘逐格确认的工作表，下方即时预览本次保存的变化。
VARIANTS.week['codex-2'] = {
  name: '表格录入',
  css: `
    .v-codex-2 { max-width: 1080px; margin: 0 auto; padding-bottom: 60px; }
    .v-codex-2 [hidden] { display: none; }
    .v-codex-2 button:focus-visible, .v-codex-2 summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .v-codex-2 .sheet-head, .v-codex-2 .sheet-meta, .v-codex-2 .sheet-add, .v-codex-2 .sheet-ai-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 7px 10px; }
    .v-codex-2 .sheet-head { justify-content: space-between; margin-bottom: 14px; }
    .v-codex-2 .sheet-head h1 { margin: 0; font-size: 22px; font-weight: 600; }
    .v-codex-2 .sheet-meta { color: var(--muted); }
    .v-codex-2 .sheet-calendar { position: relative; }
    .v-codex-2 .sheet-calendar summary { cursor: pointer; border: 1px solid var(--border); border-radius: 8px; padding: 5px 8px; }
    .v-codex-2 .sheet-popup { position: absolute; z-index: 5; right: 0; top: calc(100% + 5px); width: min(320px, 82vw); background: var(--bg); border: 1px solid var(--border); border-radius: 14px; padding: 10px; box-shadow: 0 8px 24px #0003; }
    .v-codex-2 .sheet-cal-nav { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px; margin-bottom: 5px; }
    .v-codex-2 .sheet-cal-nav button { height: 26px; padding-inline: 6px; }
    .v-codex-2 .sheet-days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 3px; text-align: center; }
    .v-codex-2 .sheet-days span { font-size: 11px; color: var(--muted); }
    .v-codex-2 .sheet-days button { height: 30px; padding: 0; background: transparent; position: relative; font-size: 12px; }
    .v-codex-2 .sheet-days button.in-week, .v-codex-2 .sheet-days button:hover { background: var(--field); }
    .v-codex-2 .sheet-days button[aria-pressed="true"] { border-color: var(--accent); font-weight: 600; }
    .v-codex-2 .sheet-days .has-events::after { content: ''; width: 3px; height: 3px; border-radius: 50%; background: currentColor; position: absolute; left: calc(50% - 1.5px); bottom: 2px; }
    .v-codex-2 .sheet-ai { padding: 10px 12px; border: 1px solid var(--border); border-radius: 16px; background: var(--surface); margin-bottom: 15px; }
    .v-codex-2 .sheet-ai-form { display: flex; align-items: stretch; gap: 8px; margin: 5px 0; }
    .v-codex-2 .sheet-ai-form textarea { min-height: 55px; flex: 1; min-width: 0; }
    .v-codex-2 .sheet-ai-form button { align-self: flex-end; }
    .v-codex-2 .sheet-ai-actions button { height: 26px; }
    .v-codex-2 .sheet-hint { color: var(--muted); font-size: 12px; margin: 4px 0; }
    .v-codex-2 .sheet-add { margin-bottom: 5px; }
    .v-codex-2 .sheet-add button { border-color: var(--border); }
    .v-codex-2 .sheet-add [data-common] { height: 26px; border-radius: 999px; background: transparent; }
    .v-codex-2 .sheet-scroll { overflow-x: auto; border-block: 1px solid var(--border); }
    .v-codex-2 .sheet-table { table-layout: fixed; min-width: 890px; }
    .v-codex-2 .sheet-table th { background: var(--surface); color: var(--muted); padding: 8px 6px; }
    .v-codex-2 .sheet-table td { padding: 5px 6px; vertical-align: top; font-weight: 400; overflow-wrap: anywhere; }
    .v-codex-2 .sheet-table tbody tr:focus-within { background: var(--surface); }
    .v-codex-2 .sheet-table select, .v-codex-2 .sheet-table input:not([type="checkbox"]) { width: 100%; padding-inline: 5px; }
    .v-codex-2 .sheet-table input[type="checkbox"], .v-codex-2 .sheet-test input { height: auto; vertical-align: middle; }
    .v-codex-2 .sheet-status { display: block; font-size: 11px; line-height: 1.4; margin-top: 3px; color: var(--muted); }
    .v-codex-2 .sheet-status[hidden] { display: none; }
    .v-codex-2 .sheet-table .sheet-remove { height: 23px; padding-inline: 5px; font-size: 11px; }
    .v-codex-2 .sheet-table .sheet-reason { height: 26px; margin-top: 4px; }
    .v-codex-2 .sheet-table .sheet-saved { color: var(--muted); }
    .v-codex-2 .sheet-details { margin-top: 8px; color: var(--muted); font-size: 12px; }
    .v-codex-2 .sheet-details summary, .v-codex-2 .sheet-test summary { cursor: pointer; }
    .v-codex-2 .sheet-details button { height: 26px; }
    .v-codex-2 .sheet-preview { display: flex; justify-content: space-between; align-items: start; gap: 8px 18px; padding: 12px 0; margin-top: 12px; border-top: 1px solid var(--border); }
    .v-codex-2 .sheet-preview h2 { margin: 0 0 3px; font-size: 15px; font-weight: 600; }
    .v-codex-2 .sheet-preview p { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
    .v-codex-2 .sheet-preview button { flex-shrink: 0; }
    .v-codex-2 .sheet-test { color: var(--muted); font-size: 12px; }
    @media (max-width: 540px) {
      .v-codex-2 .sheet-popup { right: auto; left: 0; }
      .v-codex-2 .sheet-ai-form { flex-wrap: wrap; }
      .v-codex-2 .sheet-ai-form textarea { flex-basis: 100%; }
    }
  `,
  calendarOpen: false,
  validate(it) {
    const messages = problems(it);
    if (it.deal && it.eng && it.eng !== '_none' && !cand(it.deal).some(e => e.id === it.eng)) messages.push('请重新选择归属');
    if (it.sug && it.actOn && !this.canApply(it)) messages.push('请取消无法应用的阶段建议');
    return messages;
  },
  canApply(it) {
    const engagement = E_(it.eng);
    if (!engagement || engagement.outcome) return false;
    const [action, value] = it.sug.act.split(':');
    if (action === 'out') return OUTS.includes(value);
    const current = STAGES.indexOf(engagement.stage);
    const target = STAGES.indexOf(value);
    return current >= 0 && (action === 'fwd' ? target === current + 1 : action === 'back' && target >= 0 && target < current);
  },
  preview() {
    const removed = wk.saved.filter(it => it.remove).length;
    const pending = wk.items.filter(it => this.validate(it).length).length;
    const changes = wk.items.filter(it => it.sug && it.actOn && this.canApply(it)).map(it => `${D_(it.deal)?.name} · ${E_(it.eng).fund} · ${it.sug.label}`);
    const counts = `新增 ${wk.items.length} 条 · 保留 ${wk.saved.length - removed} 条 · 移除 ${removed} 条`;
    return {
      text: [counts, pending ? `${pending} 条待补充` : ''].filter(Boolean).join(' · '),
      changes: changes.length ? `将更新跟进 · ${changes.join('；')}` : '',
      disabled: Boolean(wk.loading || pending || (!wk.items.length && !removed)),
    };
  },
  render() {
    if (!wk.saved) loadSaved();
    const option = (value, title, selected, disabled = false) => `<option value="${esc(value)}"${selected ? ' selected' : ''}${disabled ? ' disabled' : ''}>${esc(title)}</option>`;
    const dateLabel = day => day ? `周${WD[(new Date(day).getUTCDay() + 6) % 7]} ${md(day)}` : '—';
    const weekDays = Array.from({ length: 7 }, (_, i) => addDays(wk.week, i));
    const types = { 进展: '○', 决策: '◆', 待办: '□' };
    const savedAssignment = id => {
      const engagement = E_(id);
      if (!engagement) return '仅项目';
      return engagement.outcome && engagement.outcome !== '已投' ? `${engagement.fund} · ${engagement.outcome}` : cl(engagement);
    };
    const isMonth = wk.cal === 'month';
    const first = `${wk.month}-01`;
    const [year, month] = wk.month.split('-').map(Number);
    const monthDays = Array.from({ length: new Date(Date.UTC(year, month, 0)).getUTCDate() }, (_, i) => addDays(first, i));
    const dayCounts = new Map();
    events.filter(e => e.author === wk.author).forEach(e => dayCounts.set(e.day, (dayCounts.get(e.day) || 0) + 1));
    const calendar = `<details class="sheet-calendar"${this.calendarOpen ? ' open' : ''}><summary>${wkLabel()} · ${md(wk.week)}–${md(weekDays[6])}</summary>
      <div class="sheet-popup"><div class="sheet-cal-nav"><div class="seg">
        <button type="button" data-cal="week" class="${isMonth ? '' : 'on'}" aria-pressed="${!isMonth}">周历</button>
        <button type="button" data-cal="month" class="${isMonth ? 'on' : ''}" aria-pressed="${isMonth}">月历</button>
      </div><button type="button" data-today>今天</button></div>
      <div class="sheet-cal-nav"><button type="button" ${isMonth ? 'data-mnav' : 'data-wnav'}="-1" aria-label="${isMonth ? '上个月' : '上一周'}">‹</button>
        <b>${isMonth ? `${year} 年 ${month} 月` : wkLabel()}</b>
        <button type="button" ${isMonth ? 'data-mnav' : 'data-wnav'}="1" aria-label="${isMonth ? '下个月' : '下一周'}">›</button></div>
      <div class="sheet-days">${[...WD].map(day => `<span>${day}</span>`).join('')}
        ${isMonth ? '<span></span>'.repeat((new Date(first).getUTCDay() + 6) % 7) : ''}
        ${(isMonth ? monthDays : weekDays).map(day => `<button type="button" data-day="${day}" aria-label="${day}${dayCounts.has(day) ? ` · 已写 ${dayCounts.get(day)} 条` : ''}" aria-pressed="${day === wk.focus}"
          class="${weekDays.includes(day) ? 'in-week ' : ''}${dayCounts.has(day) ? 'has-events' : ''}">${Number(day.slice(8))}</button>`).join('')}</div>
      </div></details>`;
    const draft = (it, i) => {
      const choices = it.deal ? cand(it.deal) : [];
      const hasPicker = choices.length > 1 || (it.deal && it.eng && it.eng !== '_none' && !choices.some(e => e.id === it.eng));
      const applicable = it.sug && this.canApply(it);
      const issues = this.validate(it);
      return `<tr data-sheet-row="${i}">
        <td><select class="it-co" data-i="${i}" aria-label="公司">${option('', '选择公司…', !it.deal && !it.newName)}
          ${deals.map(deal => option(deal.id, deal.name, it.deal === deal.id)).join('')}
          ${option('_n', it.newName ? `新公司 · ${it.newName}` : '新公司', Boolean(it.newName), !it.newName)}</select></td>
        <td><select data-sheet-type="${i}" aria-label="记录类型">${Object.entries(types).map(([type, mark]) => option(type, `${mark} ${type}`, type === it.type)).join('')}</select>
          ${Object.keys(types).map(type => `<button type="button" hidden data-ty="${type}" data-i="${i}"></button>`).join('')}</td>
        <td><input class="it-tx" data-i="${i}" aria-label="内容" value="${esc(it.text)}" placeholder="写一句进展、决策或待办">
          ${it.note && it.conf !== 'high' ? `<small class="sheet-status">请核对 · ${esc(it.note)}</small>` : ''}
          <small class="sheet-status" data-sheet-issue="${i}"${issues.length ? '' : ' hidden'}>${esc(issues.join(' · '))}</small></td>
        <td><select class="it-dy" data-i="${i}" aria-label="日期">${weekDays.map(day => option(day, dateLabel(day), day === (it.day || wk.focus))).join('')}</select></td>
        <td>${it.newName ? '新建项目 · 线索' : hasPicker ? `<select class="it-en" data-i="${i}" aria-label="归属">${option('', '选择归属…', !choices.some(e => e.id === it.eng) && it.eng !== '_none', true)}
          ${choices.map(e => option(e.id, cl(e), e.id === it.eng)).join('')}${option('_none', '仅项目', it.eng === '_none')}</select>`
          : it.deal ? esc(choices.length === 1 && it.eng !== '_none' ? cl(choices[0]) : '仅项目') : '—'}</td>
        <td>${it.sug ? `<label class="sheet-status"><input type="checkbox" class="it-sg" data-i="${i}"${it.actOn ? ' checked' : ''}${!applicable && !it.actOn ? ' disabled' : ''}>
          ${esc(it.sug.label)}${applicable ? '' : '（当前归属不可用）'}</label>
          ${it.actOn && it.sug.need ? `<input class="it-rs sheet-reason" data-i="${i}" aria-label="变更原因" value="${esc(it.reason)}" placeholder="原因（必填）">` : ''}` : '<span class="sheet-status">—</span>'}
          <button type="button" class="ghost sheet-remove" data-rmi="${i}">删行</button></td></tr>`;
    };
    const savedRow = (it, i) => `<tr class="sheet-saved"><td>${esc(D_(it.deal)?.name)}</td>
      <td>${types[it.type] || '○'} ${esc(it.type)}</td><td><span${it.remove ? ' class="rm"' : ''}>${esc(it.text)}</span>
      <small class="sheet-status">${it.remove ? '待移除' : '已保存'}</small></td><td>${dateLabel(it.day)}</td>
      <td>${esc(savedAssignment(it.eng))}</td>
      <td>${it.lock ? '<span class="lock">🔒 已记录的阶段或结局</span>' : `<button type="button" class="ghost sheet-remove" data-rms="${i}">${it.remove ? '撤销移除' : '移除'}</button>`}</td></tr>`;
    const common = deals.filter(deal => cand(deal.id).length).slice(0, 5);
    const todos = events.filter(e => e.week === addDays(wk.week, -7) && e.author === wk.author && e.type === '待办');
    const preview = this.preview();
    return `<section class="v-codex-2"><header class="sheet-head"><h1>录入周报</h1><div class="sheet-meta">
      ${calendar}<label>作者 <select id="au">${AU.map(author => option(author, author, author === wk.author)).join('')}</select></label></div></header>
      <div class="sheet-ai"><label for="wtx"><b>说一段话，整理成多行</b></label><div class="sheet-ai-form">
        <textarea id="wtx" rows="2"${wk.loading ? ' disabled' : ''} placeholder="输入或粘贴本周进展、决定和待办">${esc(wk.text)}</textarea>
        <button type="button" id="aigo"${wk.items.length ? '' : ' class="p"'}${!ai.on || wk.loading ? ' disabled' : ''}>${wk.loading ? '正在整理…' : '整理成多行'}</button></div>
      <div class="sheet-ai-actions"><button type="button" class="ghost" id="gear">AI 设置</button>
        ${['已有项目', '阶段推进', '新公司'].map((title, i) => `<button type="button" class="ghost" data-ex="${i}">${title}示范</button>`).join('')}
        <button type="button" class="ghost" id="tour"${!ai.on || wk.loading ? ' disabled' : ''}>照着示范走一遍</button></div>
      <p class="sheet-hint" role="status">${!ai.on ? 'AI 已关闭。' : wk.loading ? '正在拆成多条记录。' : wk.aiNote ? '整理完成，请逐行确认公司、归属及阶段建议。' : ''}</p></div>
      <div class="sheet-add"><button type="button" id="addmore">＋ 新增一行</button>
        ${common.length ? '<span class="sheet-hint">常用项目</span>' : ''}${common.map(deal => `<button type="button" data-common="${esc(deal.id)}">${esc(deal.name)}</button>`).join('')}</div>
      <p class="sheet-hint">Tab 到下一格 · 内容输入框按 Enter 新增一行 · 新记录默认记在${dateLabel(wk.focus)}</p>
      <div class="sheet-scroll"><table class="sheet-table" aria-label="周报记录">
        <colgroup><col style="width:16%"><col style="width:9%"><col style="width:34%"><col style="width:10%"><col style="width:15%"><col style="width:16%"></colgroup>
        <thead><tr>${['公司', '类型', '内容', '日期', '归属', '阶段建议'].map(col => `<th scope="col">${col}</th>`).join('')}</tr></thead>
        <tbody>${wk.items.map(draft).join('')}${wk.saved.map(savedRow).join('')}
          ${wk.items.length || wk.saved.length ? '' : '<tr><td colspan="6" class="sheet-hint">整理一段话，或新增一行开始。</td></tr>'}</tbody></table></div>
      ${todos.length ? `<details class="sheet-details"><summary>带入上周待办 · ${todos.length} 条</summary>${todos.map(e => `<p>
        <b>${esc(D_(e.deal)?.name)}</b> ${esc(e.text)} <button type="button" data-todo="done" data-u="${esc(e.uid)}">已完成</button>
        <button type="button" data-todo="keep" data-u="${esc(e.uid)}">继续跟进</button></p>`).join('')}</details>` : ''}
      <section class="sheet-preview" aria-label="保存预览"><div><h2>保存预览</h2><p data-sheet-preview aria-live="polite">${esc(preview.text)}</p>
        <p>${esc(preview.changes)}</p></div><button type="button" id="save2" class="p"${preview.disabled ? ' disabled' : ''}>保存周报</button></section>
      <details class="sheet-test"><summary>演示工具</summary><label><input type="checkbox" id="fl"${wk.fail ? ' checked' : ''}> 模拟保存失败</label></details>
    </section>`;
  },
  bind(root) {
    const sheet = root.querySelector('.v-codex-2');
    const calendar = sheet.querySelector('.sheet-calendar');
    const add = sheet.querySelector('#addmore');
    const focusRow = (i, selector) => queueMicrotask(() => root.querySelector(`[data-sheet-row="${i}"] ${selector}`)?.focus());
    if (wk.loading && this.aiStart == null) this.aiStart = wk.items.length;
    if (!wk.loading && this.aiStart != null) {
      if (wk.items[this.aiStart]?.ai) focusRow(this.aiStart, '.it-co');
      this.aiStart = null;
    }
    calendar.addEventListener('toggle', () => { if (calendar.isConnected) this.calendarOpen = calendar.open; });
    calendar.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !calendar.open) return;
      calendar.open = this.calendarOpen = false;
      calendar.querySelector('summary').focus();
    });
    sheet.addEventListener('click', event => {
      const target = event.target;
      if (target.closest('[data-day], [data-today]')) {
        this.calendarOpen = false;
        queueMicrotask(() => root.querySelector('.sheet-calendar summary')?.focus());
      } else if (target.closest('[data-cal], [data-wnav], [data-mnav]')) {
        this.calendarOpen = true;
        const hook = ['data-cal', 'data-wnav', 'data-mnav'].find(name => target.hasAttribute(name));
        if (hook) queueMicrotask(() => root.querySelector(`[${hook}="${target.getAttribute(hook)}"]`)?.focus());
      } else if (target.closest('#addmore, [data-common], [data-todo]')) {
        focusRow(wk.items.length, target.id === 'addmore' ? '.it-co' : '.it-tx');
      } else if (target.closest('[data-ex]')) {
        queueMicrotask(() => root.querySelector('#wtx')?.focus());
      }
    });
    sheet.addEventListener('keydown', event => {
      const field = event.target;
      if (!field.matches('.it-tx, .it-rs') || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) add.click();
      } else if (event.key === 'Tab' && !event.shiftKey && field.matches('.it-rs')) {
        const next = sheet.querySelector(`[data-sheet-row="${Number(field.dataset.i) + 1}"] .it-co`);
        if (next) { event.preventDefault(); next.focus(); }
      }
    });
    sheet.addEventListener('change', event => {
      const field = event.target;
      if (field.matches('[data-sheet-type]')) {
        field.closest('td').querySelector(`[data-ty="${field.value}"]`)?.click();
        focusRow(field.dataset.sheetType, '[data-sheet-type]');
      } else if (field.matches('.it-co, .it-en, .it-dy, .it-sg')) {
        focusRow(field.dataset.i, `.${field.classList[0]}`);
      }
    });
    sheet.addEventListener('input', event => {
      const field = event.target;
      if (!field.matches('.it-tx, .it-rs')) return;
      queueMicrotask(() => {
        if (!sheet.isConnected) return;
        const issue = sheet.querySelector(`[data-sheet-issue="${field.dataset.i}"]`);
        const messages = this.validate(wk.items[Number(field.dataset.i)]);
        issue.hidden = !messages.length;
        issue.textContent = messages.join(' · ');
        const preview = this.preview();
        const summary = sheet.querySelector('[data-sheet-preview]');
        if (summary.textContent !== preview.text) summary.textContent = preview.text;
        sheet.querySelector('#save2').disabled = preview.disabled;
      });
    });
  },
};
