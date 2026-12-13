import type { App } from 'obsidian';
import type { VaultFiles } from '../core/bases';
import { planComplete, planReschedule, readTodos } from '../core/todos';
import { randomHex, savePreparedReport } from './actions';

function checkExpected(files: VaultFiles, id: string, expected?: string): void {
  if (expected === undefined) return;
  const todo = readTodos(files).todos.find(item => item.id === id);
  if (!todo || files.get(todo.path) !== expected) throw new Error('待办已被别处修改，请重新打开核对。');
}

export function rescheduleTodo(app: App, id: string, plannedDay: string | null, expectedText?: string) {
  return savePreparedReport(app, files => {
    checkExpected(files, id, expectedText);
    return planReschedule(files, id, plannedDay);
  }, false);
}

export function completeTodo(
  app: App, id: string, completedDay: string,
  options: { projectOnly?: boolean; expectedText?: string } = {}, random: () => string = randomHex,
) {
  return savePreparedReport(app, files => {
    checkExpected(files, id, options.expectedText);
    return planComplete(files, id, completedDay, options, random);
  }, false);
}
