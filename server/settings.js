import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';

export const DEFAULT_EVENT = {
  id: 'wanjia', name: '万家灯火材料',
  items: [{ name: '雪莲花(五等)', quantity: 10500 }, { name: '活灵芝(五等)', quantity: 1400 }],
};
export const TRAVEL_EVENT = {
  id: 'travel-wanjia', name: '游历万家材料',
  items: [
    { name: '铁锭(五等)', quantity: 100 },
    { name: '雪莲花(五等)', quantity: 750 },
    { name: '野猫变身卡', quantity: 2 },
    { name: '寒铁矿石(三等)', quantity: 10 },
    { name: '何首乌(五等)', quantity: 2100 },
  ],
};

/** 账号密文保存在本机数据库；密钥独立存放在 data，发行包禁止携带整个 data。 */
export class Settings {
  constructor(store, directory) {
    this.db = store.db;
    this.db.exec('CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const keyFile = join(directory, 'accounts.key');
    try { this.key = readFileSync(keyFile); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.key = randomBytes(32);
      writeFileSync(keyFile, this.key, { flag: 'wx', mode: 0o600 });
    }
    if (this.key.length !== 32) throw new Error('账号库密钥损坏，请恢复 data/accounts.key');
    const presets = this.get('presets');
    if (!presets) this.set('presets', [DEFAULT_EVENT, TRAVEL_EVENT]);
    else if (!presets.some(p => p.id === TRAVEL_EVENT.id)) this.set('presets', [...presets, TRAVEL_EVENT]);
    const batch = this.get('batch');
    if (batch?.running) {
      batch.running = false;
      batch.status = 'interrupted';
      batch.message = '程序曾中断，请核对最近邮件任务；不会自动续发';
      this.set('batch', batch);
    }
  }
  get(id) { const row = this.db.prepare('SELECT value FROM settings WHERE id=?').get(id); return row ? JSON.parse(row.value) : null; }
  set(id, value) { this.db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(id, JSON.stringify(value)); }
  seal(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  }
  open(value) {
    const b = Buffer.from(value, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12));
    cipher.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString('utf8'));
  }
  accounts() { return (this.get('accounts') ?? []).map(({ secret, ...account }) => account); }
  account(id) {
    const account = (this.get('accounts') ?? []).find(a => a.id === id);
    if (!account) throw new Error('账号记录不存在');
    return { ...this.open(account.secret), id: account.id };
  }
  saveAccount(input) {
    const username = String(input.username ?? '').trim();
    if (!username || username.length > 100 || !input.password || input.password.length > 200 ||
        typeof input.protectionPassword !== 'string' || input.protectionPassword.length > 100 ||
        !/^[\w-]{1,30}$/.test(input.serverCode ?? '')) throw new Error('账号资料不完整或格式无效');
    const all = this.get('accounts') ?? [];
    const existing = input.id ? all.find(a => a.id === input.id) : all.find(a => a.username === username && a.serverCode === input.serverCode);
    if (input.id && !existing) throw new Error('账号记录不存在');
    const duplicate = all.find(a => a !== existing && a.username === username && a.serverCode === input.serverCode);
    if (duplicate) throw new Error('相同大区和账号已经存在');
    const account = { id: existing?.id ?? randomUUID(), username, serverCode: input.serverCode, updatedAt: new Date().toISOString(),
      secret: this.seal({ username, password: input.password, protectionPassword: input.protectionPassword,
        serverCode: input.serverCode, lineNumber: Number(input.lineNumber) || 1, autoHighest: input.autoHighest !== false }) };
    if (existing) all[all.indexOf(existing)] = account; else all.push(account);
    this.set('accounts', all);
    return this.accounts();
  }
  deleteAccount(id) { this.set('accounts', (this.get('accounts') ?? []).filter(a => a.id !== id)); return this.accounts(); }
  presets() { return this.get('presets') ?? []; }
  savePreset(input) {
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 60 || !Array.isArray(input.items) || !input.items.length || input.items.length > 100) throw new Error('请填写活动名称与材料');
    const items = input.items.map(i => ({ name: String(i.name ?? '').trim(), quantity: Number(i.quantity) }));
    if (items.some(i => !i.name || i.name.length > 100 || !Number.isSafeInteger(i.quantity) || i.quantity < 1 || i.quantity > 10000000)) throw new Error('活动材料名称或数量无效');
    const presets = this.presets();
    const previous = input.id ? presets.find(p => p.id === input.id) : null;
    if (input.id && !previous) throw new Error('活动预设不存在');
    const value = { id: previous?.id ?? randomUUID(), name, items };
    if (previous) presets[presets.indexOf(previous)] = value; else presets.push(value);
    this.set('presets', presets); return presets;
  }
  deletePreset(id) { this.set('presets', this.presets().filter(p => p.id !== id)); return this.presets(); }
}
