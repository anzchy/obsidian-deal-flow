// 进程身份与文件锁。锁文件用 link() 原子、独占地创建(内容一次写全);
// 所有者 = pid + 进程启动时间(ps)+ 随机令牌,pid 被复用或成了僵尸都不会被当成活着。
import { execFileSync } from 'node:child_process';
import { linkSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export const BREAKER_STALE_MS = 10000;   // 拆锁用的短锁:持有者超过这么久没放就当它死了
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

// 只用布尔:同一用户、未僵死、pid 存在。EPERM(别的用户的进程)一律 false——那不可能是我们的进程。
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch { return false; }
  const info = procInfo(pid);
  return !!info && !info.stat.includes('Z');
}
export function pidForeign(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'EPERM'; }
}

let selfStart;
export function selfOwner(role) {
  if (selfStart === undefined) selfStart = procInfo(process.pid)?.start ?? null;
  return { pid: process.pid, start: selfStart, token: randomBytes(8).toString('hex'), role, at: new Date().toISOString() };
}

// 所有者还活着:pid 活着,且启动时间与登记时相同
export function ownerAlive(owner) {
  if (!owner || !Number.isInteger(owner.pid) || !owner.start) return false;
  if (!pidAlive(owner.pid)) return false;
  return procInfo(owner.pid)?.start === owner.start;
}

export function readOwner(path) {
  try { const o = JSON.parse(readFileSync(path, 'utf8')); return o && typeof o === 'object' ? o : null; } catch { return null; }
}

function linkExclusive(path, owner) {
  const tmp = `${path}.tmp-${owner.token}`;
  writeFileSync(tmp, JSON.stringify(owner), { mode: 0o600 });
  try { linkSync(tmp, path); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } finally { try { unlinkSync(tmp); } catch {} }
}

function ageMs(path) { try { return Date.now() - statSync(path).mtimeMs; } catch { return Infinity; } }

// 'acquired' | 'held'
export function tryLock(path, owner) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (linkExclusive(path, owner)) return 'acquired';
    const cur = readOwner(path);
    if (!cur) { if (ageMs(path) < FRESH_LOCK_GRACE_MS) return 'held'; }
    else if (ownerAlive(cur)) return 'held';
    if (!breakStale(path, cur?.token ?? null, owner)) return 'held';
  }
  return 'held';
}

// 只有拿到拆锁短锁、且锁里仍是同一个陈旧令牌时才删,避免删掉别人刚建好的新锁
function breakStale(path, staleToken, owner) {
  const breaker = `${path}.break`;
  if (!linkExclusive(breaker, { ...owner, role: 'breaker' })) {
    if (ageMs(breaker) < BREAKER_STALE_MS) return false;
    try { unlinkSync(breaker); } catch {}
    if (!linkExclusive(breaker, { ...owner, role: 'breaker' })) return false;
  }
  try {
    const cur = readOwner(path);
    if ((cur?.token ?? null) !== staleToken) return true; // 已被别人换过:回去重试
    try { unlinkSync(path); } catch {}
    return true;
  } finally { try { unlinkSync(breaker); } catch {} }
}

export function releaseLock(path, owner) {
  if (readOwner(path)?.token === owner.token) { try { unlinkSync(path); } catch {} }
}
