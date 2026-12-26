import fs from 'node:fs';
import path from 'node:path';

export class Secrets {
  constructor(electronSafeStorage, dataDir) {
    this.safeStorage = electronSafeStorage;
    this.file = path.join(dataDir, 'credentials.enc.json');
  }

  backend() {
    try {
      if (!this.safeStorage.isEncryptionAvailable()) return 'unavailable';
      return typeof this.safeStorage.getSelectedStorageBackend === 'function'
        ? this.safeStorage.getSelectedStorageBackend()
        : 'os-encrypted';
    } catch {
      return 'unavailable';
    }
  }

  available() {
    const backend = this.backend();
    return backend !== 'unavailable' && backend !== 'basic_text';
  }

  status() {
    return {
      available: this.available(),
      backend: this.backend(),
      hasSaved: fs.existsSync(this.file),
      message: this.available()
        ? '账号密码由系统安全存储加密保存'
        : '系统安全存储当前不可用；密码不会落盘，可打开登录窗口人工输入'
    };
  }

  save(account, password) {
    if (!this.available()) throw new Error('系统安全存储不可用，未保存密码；请使用人工登录窗口');
    const encrypted = this.safeStorage.encryptString(JSON.stringify({ account, password }));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ version: 1, backend: this.backend(), payload: encrypted.toString('base64') }), { mode: 0o600 });
  }

  clear() {
    fs.rmSync(this.file, { force: true });
  }

  load() {
    if (!fs.existsSync(this.file)) return null;
    if (!this.available()) throw new Error('系统安全存储当前不可用，无法读取已保存账号');
    const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    const decrypted = this.safeStorage.decryptString(Buffer.from(saved.payload, 'base64'));
    const parsed = JSON.parse(decrypted);
    return { account: String(parsed.account || ''), password: String(parsed.password || '') };
  }
}
