// 进程身份与文件锁。锁文件用 link() 原子、独占地创建(内容一次写全);
// 所有者 = pid + 进程启动时间(ps)+ 随机令牌,pid 被复用或成了僵尸都不会被当成活着。
// 四态:alive(同一用户、未僵死、启动时间相符)| dead(不存在/僵尸/pid 被复用)| foreign(EPERM:别的用户的进程)|
// unknown(进程在,但 ps 失败,判断不了)。只有 dead 的锁才会被接管;foreign/unknown 一律当作仍被持有。
import { execFileSync } from 'node:child_process';
import { linkSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export const BREAKER_STALE_MS = 10000;   // 拆锁用的短锁:持有者已死且超过这么久没放,才强制拆
export const FRESH_LOCK_GRACE_MS = 5000; // 刚建、内容还读不出来的锁视为被持有

// 返回 { stat, start }、null(ps 明确说没有这个进程:退出码 1、stdout 与 stderr 都为空——本机 macOS 实测的形状)
// 或 { error }(其余一切:ps 报错、超时、被杀、输出读不懂——判断不了,一律不当成死了)
export function procInfo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  let out;
  try { out = execFileSync('ps', ['-o', 'stat=,lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) {
    const gone = e.status === 1 && !String(e.stdout ?? '').trim() && !String(e.stderr ?? '').trim();
    return gone ? null : { error: e.code || e.signal || `ps exit ${e.status}: ${String(e.stderr ?? '').trim().slice(0, 120)}` };
  }
  const m = out.match(/^(\S+)\s+(.*)$/);
  return m ? { stat: m[1], start: m[2].trim() } : { error: 'unreadable ps output' };
}

// 一次 kill(0) + 一次 ps:返回 { status: 'alive'|'dead'|'foreign'|'unknown', info }。
// ps 失败(进程在,但读不到状态与启动时间)→ unknown,不当成死了。
function probe(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return { status: 'dead', info: null };
  try { process.kill(pid, 0); } catch (e) { return { status: e.code === 'ESRCH' ? 'dead' : 'foreign', info: null }; }
  const info = procInfo(pid);
  if (!info) return { status: 'dead', info };
  if (info.error) return { status: 'unknown', info };
  return { status: info.stat.includes('Z') ? 'dead' : 'alive', info };
}
// 'alive' | 'dead' | 'foreign' | 'unknown'
export const pidStatus = (pid) => probe(pid).status;
// 严格布尔:只有 'alive' 才是 true
export const pidAlive = (pid) => pidStatus(pid) === 'alive';

// 自己的启动时间只缓存**成功**读到的值;ps 失败时这次 start 为 null,下次再读(不把失败缓存下来)。
// start 为 null 的所有者,只要 pid 还在,别人判为 'unknown'(不接管)——见 ownerStatus。
let selfStart = null;
export function selfOwner(role) {
  if (!selfStart) { const info = procInfo(process.pid); if (info && !info.error) selfStart = info.start; }
  return { pid: process.pid, start: selfStart, token: randomBytes(8).toString('hex'), role, at: new Date().toISOString() };
}

// 'alive' | 'dead' | 'foreign' | 'unknown'。启动时间对不上(pid 被复用)算 dead。用同一次 ps 的结果核对启动时间。
export function ownerStatus(owner) {
  if (!owner || !Number.isInteger(owner.pid)) return 'dead';
  const { status, info } = probe(owner.pid);
  if (status !== 'alive') return status;
  if (!owner.start) return 'unknown'; // 登记时没读到启动时间:pid 还在就无法证明它已死
  return info.start === owner.start ? 'alive' : 'dead';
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

// 只在文件里的令牌仍是 token 时删掉它。先 rename 到自己独有的名字(原子地把它拿走),再核对:
// 令牌不对(核对前被别人换成了新锁)就用 link 放回原处;原处已有新文件则留下 .stolen 文件并返回 'conflict'。
// 返回 'removed' | 'gone' | 'mismatch' | 'conflict'
export function removeIfToken(path, token, mine) {
  const aside = `${path}.aside-${mine}`;
  try { renameSync(path, aside); } catch (e) { if (e.code === 'ENOENT') return 'gone'; throw e; }
  if ((readOwner(aside)?.token ?? null) === token) { try { unlinkSync(aside); } catch {} return 'removed'; }
  try { linkSync(aside, path); unlinkSync(aside); return 'mismatch'; }
  catch { try { renameSync(aside, `${path}.stolen-${mine}`); } catch {} return 'conflict'; }
}

function ageMs(path) { try { return Date.now() - statSync(path).mtimeMs; } catch { return Infinity; } }

// 'acquired' | 'held'
export function tryLock(path, owner) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (linkOwner(path, owner)) return 'acquired';
    const cur = readOwner(path);
    if (!cur) { if (ageMs(path) < FRESH_LOCK_GRACE_MS) return 'held'; }
    else if (ownerStatus(cur) !== 'dead') return 'held'; // alive、foreign(EPERM)、unknown(ps 失败)都不接管
    const r = breakStale(path, cur?.token ?? null, owner);
    if (r === 'held' || r === 'breaker-stuck') return 'held';
    // 'retry'(陈旧锁已拿走)或 'changed'(锁已被别人换掉,没有动它):回去重试
  }
  return 'held';
}

// 拆陈旧锁的协议(保守):
//   1. 先用 link 独占拿到短锁 <lock>.break。拿不到就算被持有——**短锁从不强拆**:它的持有者已死且超过 BREAKER_STALE_MS
//      时返回 'breaker-stuck'(status 报 lock-breaker-stuck,由人删掉),不自动处理。这样短锁是真正独占的。
//   2. 持有短锁后**重新读锁**:令牌不再是刚才看到的陈旧令牌,或持有者不再判为 dead → 'changed',**不移开任何东西**。
//   3. 否则 rename 移开。持有短锁期间,一个令牌仍是陈旧令牌的锁文件只能由短锁持有者移走(别人 link 不进已存在的路径,
//      已死的持有者也不会释放),所以第 2 步与第 3 步之间它不会被换掉——不会出现「移开别人的锁」。
// 返回 'retry' | 'changed' | 'held' | 'breaker-stuck'
export function breakStale(path, staleToken, owner) {
  const breaker = `${path}.break`;
  const me = { ...owner, role: 'breaker' };
  if (!linkOwner(breaker, me)) {
    const holder = readOwner(breaker);
    const age = ageMs(breaker);
    if (age !== Infinity && age >= BREAKER_STALE_MS && (!holder || ownerStatus(holder) === 'dead')) {
      try { process.stderr.write(`[lock] ${breaker} is held by a dead process; not breaking it automatically — remove it by hand after checking\n`); } catch {}
      return 'breaker-stuck';
    }
    return 'held';
  }
  try {
    const cur = readOwner(path);
    if ((cur?.token ?? null) !== staleToken) return 'changed';
    if (cur && ownerStatus(cur) !== 'dead') return 'changed';
    const r = removeIfToken(path, staleToken, me.token);
    return r === 'removed' || r === 'gone' ? 'retry' : 'changed';
  } finally { removeIfToken(breaker, me.token, me.token); }
}
export const breakerStuck = (lockPath) => {
  const breaker = `${lockPath}.break`;
  const age = ageMs(breaker);
  if (age === Infinity || age < BREAKER_STALE_MS) return false; // 没有短锁,或还新
  const holder = readOwner(breaker);
  return !holder || ownerStatus(holder) === 'dead';
};

export function releaseLock(path, owner) {
  if (readOwner(path)?.token === owner.token) removeIfToken(path, owner.token, owner.token);
}
