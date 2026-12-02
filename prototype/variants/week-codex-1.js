// 把一段话整理进按公司分节的周报原文，逐行核对后用底部保存条收尾。
VARIANTS.week['codex-1'] = {
  name: '文档式大纲',
  css: `
    .v-codex-1 { max-width: 1040px; margin: 0 auto; min-height: 100%; padding-bottom: 64px; display: flex; flex-direction: column; container-type: inline-size; }
    .v-codex-1 [hidden] { display: none; }
    .v-codex-1 button:focus-visible, .v-codex-1 summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .v-codex-1 .outline-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(224px, 260px); gap: 24px; flex: 1; align-items: start; }
    .v-codex-1 .outline-layout.closed { grid-template-columns: minmax(0, 1fr) auto; }
    .v-codex-1 .outline-page { width: 100%; max-width: 760px; margin: 0 auto; }
    .v-codex-1 .outline-title { border-bottom: 1px solid var(--border); padding-bottom: 12px; }
    .v-codex-1 .outline-title h1 { font-size: 22px; line-height: 1.3; margin: 0 0 7px; font-weight: 600; }
    .v-codex-1 .outline-meta, .v-codex-1 .outline-actions, .v-codex-1 .outline-assign { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 9px; }
    .v-codex-1 .outline-meta { justify-content: space-between; color: var(--muted); }
    .v-codex-1 .outline-actions { margin: 10px 0 14px; }
    .v-codex-1 .outline-actions summary, .v-codex-1 .outline-tools summary { width: fit-content; cursor: pointer; }
    .v-codex-1 .outline-actions summary { padding: 5px 10px; border: 1px solid var(--border); border-radius: 8px; }
    .v-codex-1 .outline-add { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 7px; }
    .v-codex-1 .outline-section { margin: 19px 0 22px; }
    .v-codex-1 .outline-section h2 { margin: 0 0 3px; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
    .v-codex-1 .outline-section ul { list-style: none; margin: 0; padding: 0 0 0 12px; border-left: 1px solid var(--border); }
    .v-codex-1 .outline-section li { border-bottom: 1px solid var(--border); padding: 6px 0; }
    .v-codex-1 .outline-line { display: grid; grid-template-columns: 86px minmax(0, 1fr) 84px; align-items: baseline; gap: 7px; }
    .v-codex-1 .outline-line > * { min-width: 0; }
    .v-codex-1 .outline-line input { width: 100%; min-height: 32px; padding-inline: 7px; }
    .v-codex-1 .outline-line select { width: 100%; padding: 0 4px; }
    .v-codex-1 .outline-line input, .v-codex-1 .outline-line select { background: transparent; border-color: var(--border); }
    .v-codex-1 .outline-line input:focus, .v-codex-1 .outline-line select:focus { background: var(--field); }
    .v-codex-1 .outline-line span { overflow-wrap: anywhere; }
    .v-codex-1 .outline-assign { margin: 3px 0 0; color: var(--muted); font-size: 12px; }
    .v-codex-1 .outline-assign select, .v-codex-1 .outline-assign button { height: 26px; max-width: 100%; padding-inline: 6px; }
    .v-codex-1 .outline-assign summary { cursor: pointer; }
    .v-codex-1 .outline-assign input[type="checkbox"], .v-codex-1 .outline-retry input { height: auto; vertical-align: middle; }
    .v-codex-1 .outline-reason { width: min(100%, 320px); margin-top: 5px; }
    .v-codex-1 .outline-message, .v-codex-1 .outline-label { font-size: 12px; color: var(--muted); margin: 4px 0; }
    .v-codex-1 .outline-message { font-weight: 600; }
    .v-codex-1 .outline-todos { margin-top: 16px; border-top: 1px solid var(--border); padding-top: 8px; }
    .v-codex-1 .outline-todos summary, .v-codex-1 .outline-retry summary { cursor: pointer; color: var(--muted); }
    .v-codex-1 .outline-todos p { margin: 4px 0; }
    .v-codex-1 .outline-todos button { height: 26px; }
    .v-codex-1 .outline-tools { min-width: 0; border-left: 1px solid var(--border); padding-left: 14px; }
    .v-codex-1 .outline-tools-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 9px; }
    .v-codex-1 .outline-tools h2 { margin: 0; font-size: 13px; font-weight: 600; }
    .v-codex-1 .outline-tools button { height: 28px; padding-inline: 7px; }
    .v-codex-1 .outline-tools textarea { min-height: 104px; margin-top: 5px; }
    .v-codex-1 .outline-assistant { border-bottom: 1px solid var(--border); padding-bottom: 12px; margin-bottom: 10px; }
    .v-codex-1 .outline-month { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; text-align: center; }
    .v-codex-1 .outline-month button { padding: 0; height: 27px; background: transparent; position: relative; font-size: 12px; }
    .v-codex-1 .outline-month .in-week { background: var(--field); }
    .v-codex-1 .outline-month button[aria-pressed="true"] { border-color: var(--accent); font-weight: 600; }
    .v-codex-1 .outline-month .has-events::after { content: ''; width: 3px; height: 3px; background: currentColor; border-radius: 50%; position: absolute; left: calc(50% - 1.5px); bottom: 2px; }
    .v-codex-1 .outline-month span { font-size: 11px; color: var(--muted); }
    .v-codex-1 .outline-save { position: sticky; bottom: 60px; z-index: 4; display: flex; gap: 12px; justify-content: space-between; align-items: center; background: var(--bg); border-top: 1px solid var(--border); padding: 10px 0; margin-top: 24px; }
    .v-codex-1 .outline-save button { flex-shrink: 0; }
    .v-codex-1 .outline-retry { margin-top: 4px; font-size: 12px; }
    @container (max-width: 650px) {
      .v-codex-1 .outline-layout, .v-codex-1 .outline-layout.closed { display: flex; flex-direction: column; gap: 12px; }
      .v-codex-1 .outline-tools { order: -1; padding: 0; border: 0; width: 100%; }
      .v-codex-1 .outline-month { max-width: 260px; }
    }
    @container (max-width: 410px) {
      .v-codex-1 .outline-line { grid-template-columns: 76px minmax(0, 1fr) 70px; gap: 4px; }
      .v-codex-1 .outline-section ul { padding-left: 6px; }
    }
  `,
  issues(it) {
    const issues = problems(it);
    const options = it.deal ? cand(it.deal) : [];
    if (it.deal && it.eng && it.eng !== '_none' && !options.some(e => e.id === it.eng)) issues.push('请重新选择归属');
    if (it.actOn && it.sug && !this.canApply(it)) issues.push('请取消无法应用的阶段建议');
    return issues;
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
  savePreview() {
    const removed = wk.saved.filter(it => it.remove).length;
    const pending = wk.items.filter(it => this.issues(it).length).length;
    const changes = wk.items.filter(it => it.actOn && it.sug && this.canApply(it)).map(it => `${D_(it.deal)?.name} · ${E_(it.eng).fund} · ${it.sug.label}`);
    const text = `保存预览 · 新增 ${wk.items.length} · 保留 ${wk.saved.length - removed} · 移除 ${removed}`;
    return { text: [text, ...changes, pending ? `${pending} 条待补充` : ''].filter(Boolean).join('；'), disabled: Boolean(pending || wk.loading || (!wk.items.length && !removed)) };
  },
  render() {
    if (!wk.saved) loadSaved();
    const option = (value, label, selected, disabled = false) => `<option value="${esc(value)}"${selected ? ' selected' : ''}${disabled ? ' disabled' : ''}>${esc(label)}</option>`;
    const types = { 进展: '○', 决策: '◆', 待办: '□' };
    const savedAssignment = id => {
      const engagement = E_(id);
      if (!engagement) return '仅项目';
      return engagement.outcome && engagement.outcome !== '已投' ? `${engagement.fund} · ${engagement.outcome}` : cl(engagement);
    };
    const labelDate = date => date ? `周${WD[(new Date(date).getUTCDay() + 6) % 7]} ${md(date)}` : '—';
    const dates = Array.from({ length: 7 }, (_, offset) => addDays(wk.week, offset));
    const groups = new Map();
    const collect = (it, index, saved) => {
      const key = it.newName ? `new:${it.newName}` : it.deal || '';
      if (!groups.has(key)) groups.set(key, { deal: it.deal, name: it.newName || D_(it.deal)?.name || '待选公司', lines: [] });
      groups.get(key).lines.push({ it, index, saved });
    };
    wk.saved.forEach((it, i) => collect(it, i, true));
    wk.items.forEach((it, i) => collect(it, i, false));
    const savedLine = (it, i) => `<li><div class="outline-line${it.remove ? ' rm' : ''}">
      <span>${types[it.type] || '○'} ${esc(it.type)}</span><span>${esc(it.text)}</span><span>${labelDate(it.day)}</span>
      </div><div class="outline-assign"><span>${it.remove ? '待移除' : '已保存'}</span>
      <span>${esc(savedAssignment(it.eng))}</span>
      ${it.lock ? '<span class="lock">🔒 已记录的阶段或结局</span>' : `<button type="button" class="ghost" data-rms="${i}">${it.remove ? '撤销移除' : '移除'}</button>`}</div></li>`;
    const draftLine = (it, i) => {
      const choices = it.deal ? cand(it.deal) : [];
      const hasPicker = choices.length > 1 || (it.deal && it.eng && it.eng !== '_none' && !choices.some(e => e.id === it.eng));
      const company = `<select class="it-co" data-i="${i}" aria-label="公司">${option('', '选择公司…', !it.deal && !it.newName)}
        ${deals.map(deal => option(deal.id, deal.name, deal.id === it.deal)).join('')}
        ${option('_n', it.newName ? `新公司 · ${it.newName}` : '新公司', Boolean(it.newName), !it.newName)}</select>`;
      const applicable = it.sug && this.canApply(it);
      return `<li data-outline-row="${i}"><div class="outline-line">
        <select data-outline-type="${i}" aria-label="记录类型">${Object.entries(types).map(([type, mark]) => option(type, `${mark} ${type}`, type === it.type)).join('')}</select>
        ${Object.keys(types).map(type => `<button type="button" hidden data-i="${i}" data-ty="${type}"></button>`).join('')}
        <input class="it-tx" data-i="${i}" aria-label="记录内容" placeholder="写一句进展、决策或待办" value="${esc(it.text)}">
        <select class="it-dy" data-i="${i}" aria-label="记录日期">${dates.map(day => option(day, labelDate(day), day === (it.day || wk.focus))).join('')}</select>
        </div><div class="outline-assign">
        ${it.deal || it.newName ? `<details><summary>换公司</summary>${company}</details>` : company}
        ${it.newName ? '<span>保存时建项目 · 线索</span>' : hasPicker ? `<label>归属 <select class="it-en" data-i="${i}">
          ${option('', '请选择…', !choices.some(e => e.id === it.eng) && it.eng !== '_none', true)}
          ${choices.map(e => option(e.id, cl(e), e.id === it.eng)).join('')}${option('_none', '仅项目', it.eng === '_none')}
        </select></label>` : it.deal ? `<span>归属 · ${esc(choices.length === 1 && it.eng !== '_none' ? cl(choices[0]) : '仅项目')}</span>` : ''}
        <button type="button" class="ghost" data-rmi="${i}">删行</button></div>
        ${it.sug ? `<div class="outline-assign"><label><input type="checkbox" class="it-sg" data-i="${i}"${it.actOn ? ' checked' : ''}${!applicable && !it.actOn ? ' disabled' : ''}>
          采纳 AI 建议 · ${esc(it.sug.label)}${applicable ? '' : '（当前归属不可用）'}</label></div>
          ${it.actOn && it.sug.need ? `<input class="it-rs outline-reason" data-i="${i}" aria-label="变更原因" placeholder="填写原因（必填）" value="${esc(it.reason)}">` : ''}` : ''}
        ${it.note && it.conf !== 'high' ? `<p class="outline-label">请核对 · ${esc(it.note)}</p>` : ''}
        <p class="outline-message" data-outline-issue="${i}"${this.issues(it).length ? '' : ' hidden'}>${esc(this.issues(it).join(' · '))}</p>
      </li>`;
    };
    const [year, month] = wk.month.split('-').map(Number);
    const first = `${wk.month}-01`;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const monthDays = Array.from({ length: last }, (_, i) => addDays(first, i));
    const writtenDays = new Map();
    events.filter(e => e.author === wk.author).forEach(e => writtenDays.set(e.day, (writtenDays.get(e.day) || 0) + 1));
    const monthMarkup = `<div class="outline-tools-head"><button type="button" data-mnav="-1" aria-label="上个月">‹</button>
      <h2>${year} 年 ${month} 月</h2><button type="button" data-mnav="1" aria-label="下个月">›</button><button type="button" data-today>今天</button></div>
      <div class="outline-month">${[...WD].map(day => `<span>${day}</span>`).join('')}
      ${'<span></span>'.repeat((new Date(first).getUTCDay() + 6) % 7)}
      ${monthDays.map(day => `<button type="button" data-day="${day}" aria-pressed="${day === wk.focus}" aria-label="${day}${writtenDays.has(day) ? ` · 已写 ${writtenDays.get(day)} 条` : ''}"
        class="${dates.includes(day) ? 'in-week ' : ''}${writtenDays.has(day) ? 'has-events' : ''}">${Number(day.slice(8))}</button>`).join('')}</div>`;
    const examples = ['已有项目', '阶段推进', '新公司'];
    const common = deals.filter(deal => cand(deal.id).length).slice(0, 5);
    const todos = events.filter(e => e.week === addDays(wk.week, -7) && e.author === wk.author && e.type === '待办');
    const preview = this.savePreview();
    return `<section class="v-codex-1"><div class="outline-layout${ai.open ? '' : ' closed'}">
      <div class="outline-page"><header class="outline-title"><h1>${wkLabel()}周报</h1>
      <div class="outline-meta"><span>${esc(wk.week)} 至 ${esc(dates[6])} · 默认记在${labelDate(wk.focus)}</span>
        <label>作者 <select id="au">${AU.map(a => option(a, a, a === wk.author)).join('')}</select></label></div></header>
      <div class="outline-actions"><details><summary>＋ 添加项目块</summary><div class="outline-add">
        ${common.map(deal => `<button type="button" data-common="${esc(deal.id)}">${esc(deal.name)}</button>`).join('')}
        <button type="button" id="addmore">选择其他公司…</button></div></details></div>
      ${groups.size ? [...groups.values()].map(group => `<section class="outline-section"><h2>${esc(group.name)}</h2><ul>
        ${group.lines.map(({it, index, saved}) => saved ? savedLine(it, index) : draftLine(it, index)).join('')}</ul>
        ${group.deal ? `<button type="button" class="ghost" data-common="${esc(group.deal)}">＋ 加一行</button>` : ''}</section>`).join('')
        : `<p class="outline-label">用 AI 整理一段话，或先添加一个项目块。</p>`}
      ${todos.length ? `<details class="outline-todos"><summary>带入上周待办 · ${todos.length} 条</summary>${todos.map(e => `<p>
        <b>${esc(D_(e.deal)?.name)}</b> ${esc(e.text)} <button type="button" data-todo="done" data-u="${esc(e.uid)}">已完成</button>
        <button type="button" data-todo="keep" data-u="${esc(e.uid)}">继续跟进</button></p>`).join('')}</details>` : ''}
      </div><aside class="outline-tools" aria-label="整理与日期">
      ${ai.open ? `<div class="outline-assistant"><div class="outline-tools-head"><h2>AI 整理</h2>
        <div><button type="button" id="gear" class="ghost" aria-label="AI 设置">⚙</button><button type="button" data-aitog>收起</button></div></div>
        <label for="wtx">把这周做的事说一遍</label><textarea id="wtx"${wk.loading ? ' disabled' : ''} placeholder="像跟同事一样说，或粘贴一段话">${esc(wk.text)}</textarea>
        <button type="button" id="aigo"${wk.items.length ? '' : ' class="p"'}${!ai.on || wk.loading ? ' disabled' : ''}>${wk.loading ? '正在整理…' : '整理成记录'}</button>
        ${!ai.on ? '<small>AI 已关闭</small>' : ''}
        <p class="outline-label" role="status">${wk.loading ? '正在拆成多条记录。' : wk.aiNote ? '整理完成，请在文档中逐条确认。' : ''}</p>
        <details><summary>试一个示范</summary><div class="outline-add">${examples.map((name, i) => `<button type="button" data-ex="${i}">${name}</button>`).join('')}
        <button type="button" id="tour"${!ai.on || wk.loading ? ' disabled' : ''}>照着示范走一遍</button></div></details>
      </div>${monthMarkup}` : '<button type="button" data-aitog>展开 AI 与日历</button>'}</aside></div>
      <footer class="outline-save"><div><div data-outline-preview aria-live="polite">${esc(preview.text)}</div>
        <details class="outline-retry"><summary>演示工具</summary><label><input type="checkbox" id="fl"${wk.fail ? ' checked' : ''}> 模拟保存失败</label></details></div>
        <button type="button" id="save2" class="p"${preview.disabled ? ' disabled' : ''}>保存周报</button></footer>
    </section>`;
  },
  bind(root) {
    const outline = root.querySelector('.v-codex-1');
    const focusLine = (i, selector) => queueMicrotask(() => root.querySelector(`[data-outline-row="${i}"] ${selector}`)?.focus());
    if (wk.loading && this.aiStart == null) this.aiStart = wk.items.length;
    if (!wk.loading && this.aiStart != null) {
      if (wk.items[this.aiStart]?.ai) focusLine(this.aiStart, '.it-tx');
      this.aiStart = null;
    }
    outline.addEventListener('input', event => {
      const field = event.target;
      if (!field.matches('.it-tx, .it-rs')) return;
      queueMicrotask(() => {
        if (!outline.isConnected) return;
        const issue = outline.querySelector(`[data-outline-issue="${field.dataset.i}"]`);
        const messages = this.issues(wk.items[Number(field.dataset.i)]);
        issue.textContent = messages.join(' · ');
        issue.hidden = !messages.length;
        const preview = this.savePreview();
        const summary = outline.querySelector('[data-outline-preview]');
        if (summary.textContent !== preview.text) summary.textContent = preview.text;
        outline.querySelector('#save2').disabled = preview.disabled;
      });
    });
    outline.addEventListener('change', event => {
      const control = event.target;
      if (control.matches('[data-outline-type]')) {
        control.closest('li').querySelector(`[data-ty="${control.value}"]`)?.click();
        focusLine(control.dataset.outlineType, '[data-outline-type]');
      } else if (control.matches('.it-co, .it-en, .it-dy, .it-sg')) {
        focusLine(control.dataset.i, control.matches('.it-co') ? '.it-tx' : `.${control.classList[0]}`);
      }
    });
    outline.addEventListener('click', event => {
      if (event.target.closest('#addmore, [data-common], [data-todo]')) {
        focusLine(wk.items.length, event.target.id === 'addmore' ? '.it-co' : '.it-tx');
      } else if (event.target.closest('[data-ex]')) {
        queueMicrotask(() => root.querySelector('#wtx')?.focus());
      }
    });
  },
};
