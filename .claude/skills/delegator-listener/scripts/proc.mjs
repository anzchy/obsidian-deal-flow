// 进程身份与文件锁。锁文件用 link() 原子、独占地创建(内容一次写全);
// 所有者 = pid + 进程启动时间(ps)+ 随机令牌,pid 被复用或成了僵尸都不会被当成活着。
// 三态:alive(同一用户、未僵死、启动时间相符)| dead(不存在/僵尸/pid 被复用)| foreign(EPERM:别的用户的进程,
// 判断不了)。只有 dead 的锁才会被接管;foreign 一律当作仍被持有。
import { execFileSync } from 'node:child_process';
import { linkSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export const BREAKER_STALE_MS = 10000;   // 拆锁用的短锁:持有者已死且超过这么久没放,才强制拆
export const FRESH_LOCK_GRACE_MS = 5000; // 刚建、内容还读不出来的锁视为被持有

// 返回 { stat, start } 或 null(进程不存在)
export function procInfo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const out = execFileSync('ps', ['-o', 'stat=,lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (!out) return null;
    const m = out.match(/^(\S+)\s+(.*)$/);
    return m ? { stat: m[1], start: m[2].trim() } : null;
  } catch { return null; }
}

// 'alive' | 'dead' | 'foreign'
export function pidStatus(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return 'dead';
  try { process.kill(pid, 0); } catch (e) { return e.code === 'ESRCH' ? 'dead' : 'foreign'; }
  const info = procInfo(pid);
  return !info || info.stat.includes('Z') ? 'dead' : 'alive';
}
// 严格布尔:只有 'alive' 才是 true(foreign 不是)
export const pidAlive = (pid) => pidStatus(pid) === 'alive';
export const pidForeign = (pid) => pidStatus(pid) === 'foreign';

let selfStart;
export function selfOwner(role) {
  if (selfStart === undefined) selfStart = procInfo(process.pid)?.start ?? null;
  return { pid: process.pid, start: selfStart, token: randomBytes(8).toString('hex'), role, at: new Date().toISOString() };
}

// 'alive' | 'dead' | 'foreign'。启动时间对不上(pid 被复用)算 dead。
export function ownerStatus(owner) {
  if (!owner || !Number.isInteger(owner.pid) || !owner.start) return 'dead';
  const s = pidStatus(owner.pid);
  if (s !== 'alive') return s;
  return procInfo(owner.pid)?.start === owner.start ? 'alive' : 'dead';
}
export const ownerAlive = (owner) => ownerStatus(owner) === 'alive';

export function readOwner(path) {
  try { const o = JSON.parse(readFileSync(path, 'utf8')); return o && typeof o === 'object' ? o : null; } catch { return null; }
}

// 独占创建:先写全临时文件,再 link 到目标(目标已存在则失败)。返回 true/false。监听器的所有独占文件都走这里。
export function createExclusive(path, text, mode = 0o600) {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, text, { mode });
  try { linkSync(tmp, path); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } finally { try { unlinkSync(tmp); } catch {} }
}
const linkOwner = (path, owner) => createExclusive(path, JSON.stringify(owner));

function ageMs(path) { try { return Date.now() - statSync(path).mtimeMs; } catch { return Infinity; } }

// 'acquired' | 'held'
export function tryLock(path, owner) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (linkOwner(path, owner)) return 'acquired';
    const cur = readOwner(path);
    if (!cur) { if (ageMs(path) < FRESH_LOCK_GRACE_MS) return 'held'; }
    else if (ownerStatus(cur) !== 'dead') return 'held'; // alive 或 foreign(EPERM)都不接管
    if (!breakStale(path, cur?.token ?? null, owner)) return 'held';
  }
  return 'held';
}

// 只有拿到拆锁短锁、且锁里仍是同一个陈旧令牌时才删,避免删掉别人刚建好的新锁。
// 拆锁短锁本身被占:只有它的持有者确认已死(启动时间核对)且超过 BREAKER_STALE_MS,
// 并且删之前再读一次、令牌仍是刚才那个,才强制删。
function breakStale(path, staleToken, owner) {
  const breaker = `${path}.break`;
  const me = { ...owner, role: 'breaker' };
  if (!linkOwner(breaker, me)) {
    const holder = readOwner(breaker);
    if (ageMs(breaker) < BREAKER_STALE_MS) return false;
    if (holder && ownerStatus(holder) !== 'dead') return false;
    if ((readOwner(breaker)?.token ?? null) !== (holder?.token ?? null)) return false; // 已被别人换过
    try { unlinkSync(breaker); } catch {}
    if (!linkOwner(breaker, me)) return false;
  }
  try {
    const cur = readOwner(path);
    if ((cur?.token ?? null) !== staleToken) return true; // 已被别人换过:回去重试
    try { unlinkSync(path); } catch {}
    return true;
  } finally { if (readOwner(breaker)?.token === me.token) { try { unlinkSync(breaker); } catch {} } }
}

export function releaseLock(path, owner) {
  if (readOwner(path)?.token === owner.token) { try { unlinkSync(path); } catch {} }
}
