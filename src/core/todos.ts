import type { VaultFiles } from './bases';
import { isSimplePropertyArea, setFrontmatterKey, type Value } from './frontmatter';
import { listEngagements, isAttributable } from './engagements';
import { buildSave, loadReport, PROJECT_ONLY, type BuiltSave, type ReportInput } from './reports';
import { isValidDate, mondayOf } from './weeks';
import { readTodos, type Todo } from './todo-state';
export { readTodos, nextSteps, type Todo, type TodoProblem } from './todo-state';

export interface TodoPlan { input: ReportInput; built: BuiltSave; verify(files: VaultFiles): void }

function find(files: VaultFiles, id: string): Todo {
  const read = readTodos(files);
  const todo = read.todos.find(item => item.id === id);
  if (!todo) throw new Error(read.problems.map(p => `「${p.path}」${p.message}`).join('；') || '找不到这条待办，请刷新后重试。');
  return todo;
}

function edit(files: VaultFiles, todo: Todo, fields: Record<string, Value>): string {
  let raw = files.get(todo.path)!;
  const safe = isSimplePropertyArea(raw);
  if (!safe.ok) throw new Error(`「${todo.path}」第 ${safe.line} 行无法安全改写：${safe.why}`);
  for (const [key, value] of Object.entries(fields)) raw = setFrontmatterKey(raw, key, value);
  return raw;
}

function inputFor(files: VaultFiles, author: string, day: string): ReportInput {
  const loaded = loadReport(files, author, mondayOf(day));
  return {
    author, week: mondayOf(day), rows: loaded?.rows ?? [], affairs: loaded?.affairs ?? [],
    ...(loaded ? { base: loaded.snapshot } : {}),
  };
}

export function planReschedule(files: VaultFiles, id: string, plannedDay: string | null): TodoPlan {
  const todo = find(files, id);
  if (todo.completedDay) throw new Error('待办已经完成，不能改期或重开。');
  if (plannedDay !== null && !isValidDate(plannedDay)) throw new Error('请选择有效的计划日期，或明确留空。');
  const input = inputFor(files, todo.author, todo.day);
  const built = buildSave(files, input, () => { throw new Error('改期不应新建事件'); });
  if (todo.plannedDay !== plannedDay) {
    built.replaces.push({ path: todo.path, before: files.get(todo.path)!, after: edit(files, todo, { planned_day: plannedDay }) });
    delete built.plan.noop;
  }
  return {
    input, built,
    verify: now => {
      if (find(now, id).plannedDay !== plannedDay) throw new Error('待办计划在保存期间发生变化，已取消。');
    },
  };
}

export function planComplete(
  files: VaultFiles, id: string, day: string, options: { projectOnly?: boolean } = {}, random: () => string,
): TodoPlan {
  if (!isValidDate(day)) throw new Error('请选择有效的完成日。');
  const todo = find(files, id);
  if (todo.completedDay) {
    const input = inputFor(files, todo.author, todo.completedDay);
    const built = buildSave(files, input, random);
    return {
      input, built,
      verify: now => {
        if (find(now, id).completionEventId !== todo.completionEventId) throw new Error('待办完成信息已变化。');
      },
    };
  }
  if (day < todo.day) throw new Error('完成日不能早于待办记录日。');
  if (todo.engagementId && !options.projectOnly) {
    const original = listEngagements(files).find(e => e.id === todo.engagementId && e.dealId === todo.dealId);
    if (!original || !isAttributable(original)) {
      throw new Error('原跟进已结束或不可归属；不会自动转到新跟进，请明确选择「仅项目」后再完成。');
    }
  }
  const input = inputFor(files, todo.author, day);
  input.rows = [...input.rows, {
    dealId: todo.dealId, type: '进展', text: `完成待办：${todo.text}`, day,
    engagementId: options.projectOnly || !todo.engagementId ? PROJECT_ONLY : todo.engagementId,
  }];
  const built = buildSave(files, input, random);
  const completionId = built.plan.add.at(-1)!.id;
  const progress = built.writes.find(write => write.path.endsWith(`/${completionId}.md`))!;
  progress.content = setFrontmatterKey(progress.content, 'completed_todo_id', id);
  built.replaces.push({
    path: todo.path, before: files.get(todo.path)!,
    after: edit(files, todo, { completed_day: day, completion_event_id: completionId }),
  });
  return {
    input, built,
    verify: now => {
      const current = find(now, id);
      if (current.completedDay !== day || current.completionEventId !== completionId) {
        throw new Error('待办与关联进展未完整提交，已取消。');
      }
    },
  };
}
