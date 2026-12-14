/**
 * API key 只放 Obsidian 的安全存储(`app.secretStorage`,ADR-0004 S0 已验证)。**没有明文回退**:
 * 安全存储不存在或报告加密不可用时,不保存 key,AI 整理不可用,只能手动整理(ADR-0006 对 ADR-0004 的收紧)。
 * key 不写插件数据、不写日志、不写进任何错误信息。本模块不引用 obsidian,按结构类型使用注入的存储。
 */
export interface SecretStorageLike {
  setSecret(id: string, secret: string): void;
  getSecret(id: string): string | null;
  deleteSecret?(id: string): void;
  isEncryptionAvailable?(): boolean;
}

export class KeyVault {
  constructor(private readonly storage: SecretStorageLike | undefined) {}

  /** 能否安全保存 key。不能时界面只提供手动整理。 */
  available(): boolean {
    const s = this.storage;
    if (!s || typeof s.setSecret !== 'function' || typeof s.getSecret !== 'function') return false;
    try { return typeof s.isEncryptionAvailable === 'function' ? s.isEncryptionAvailable() === true : true; } catch { return false; }
  }

  has(id: string): boolean { return this.get(id) !== null; }

  get(id: string): string | null {
    if (!this.available()) return null;
    try { const v = this.storage!.getSecret(id); return v && v.trim() ? v.trim() : null; } catch { return null; }
  }

  set(id: string, key: string): void {
    if (!this.available()) throw new Error('Obsidian 的安全存储不可用,不能保存 key;插件不会改存成明文。可继续用「按行整理(离线)」。');
    const k = key.trim();
    if (!k) throw new Error('key 是空的。');
    if (/\s/.test(k)) throw new Error('key 里不应有空格或换行,请重新复制。');
    this.storage!.setSecret(id, k);
  }

  clear(id: string): void {
    if (!this.storage) return;
    if (typeof this.storage.deleteSecret === 'function') this.storage.deleteSecret(id);
    else this.storage.setSecret(id, '');
  }
}
