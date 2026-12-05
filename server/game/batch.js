import { randomUUID } from 'node:crypto';
import { planMail } from './mail.js';

export function parseRecipients(text) {
  if (typeof text !== 'string' || text.length > 100000) throw new Error('名单过长或格式无效');
  const numbered = text.split(/\r?\n/).map(line => line.match(/^\s*\d+\s*[.、．]\s*(.*?)\s*$/)?.[1]).filter(Boolean);
  const names = numbered.length ? numbered : text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  if (!names.length || names.length > 1000 || names.some(n => n.length > 40 || /[\x00-\x1f]/.test(n))) throw new Error('请提供 1–1000 个有效角色名，每行一个，支持接龙编号');
  const recipients = [...new Set(names)];
  return { recipients, duplicates: names.length - recipients.length };
}

export class BatchService {
  constructor(session, mail, settings) {
    this.session = session; this.mail = mail; this.settings = settings;
    this.state = settings.get('batch') ?? { running: false, entries: [] };
    session.on('disconnected', () => this.wake?.());
  }
  snapshot() { return this.state; }
  save() { this.settings.set('batch', this.state); this.session.update(); }
  prepare(input) {
    const event = this.settings.presets().find(p => p.id === input.eventId);
    if (!event) throw new Error('请选择活动预设');
    const { recipients, duplicates } = parseRecipients(input.text);
    const interval = Number(input.interval);
    if (!Number.isSafeInteger(interval) || interval < 0 || interval > 3600000) throw new Error('间隔应为 0–3600000 毫秒');
    // 使用和单封邮件相同的校验，再按全部收件人的总量规划，提前显示缺料。
    this.mail.validate({ recipient: recipients[0], title: event.name, items: event.items });
    const totals = event.items.map(item => ({ ...item, quantity: item.quantity * recipients.length }));
    planMail([...this.session.items.values()], totals);
    return { event: structuredClone(event), recipients, duplicates, interval, totals };
  }
  start(input) {
    if (this.state.running) throw new Error('批量任务正在执行');
    const prepared = this.prepare(input);
    this.state = { id: randomUUID(), running: true, status: 'running', message: '正在准备首位收件人',
      event: prepared.event, interval: prepared.interval, createdAt: new Date().toISOString(),
      entries: prepared.recipients.map(name => ({ name, status: 'pending' })) };
    this.stopRequested = false;
    this.save();
    this.session.batchRunning = true;
    void this.run().catch(error => this.session.log('error', error.message, 'mail'));
    return this.state;
  }
  stop() {
    this.stopRequested = true;
    this.wake?.();
    if (this.state.running) { this.state.message = '停止请求已收到，当前收件人处理完成后停止'; this.save(); }
    return this.state;
  }
  async run() {
    try {
      for (const entry of this.state.entries) {
        if (this.stopRequested) break;
        if (this.session.state !== 'online') throw new Error('游戏已离线');
        entry.status = 'sending'; this.state.message = `正在邮寄给「${entry.name}」`; this.save();
        let order;
        try {
          // 内部标记只在同步创建任务期间打开，其他接口无法插入批量队列。
          this.mail.batchInternal = true;
          order = this.mail.start({ recipient: entry.name, title: this.state.event.name, items: this.state.event.items });
        } finally { this.mail.batchInternal = false; }
        entry.orderId = order.id; this.save();
        await order.completion;
        entry.status = order.status;
        entry.detail = order.detail;
        this.save();
        if (order.status !== 'success') throw new Error(`「${entry.name}」${order.detail}`);
        if (this.stopRequested) break;
        if (entry !== this.state.entries.at(-1)) {
          this.state.message = `已完成「${entry.name}」，等待 ${this.state.interval} 毫秒`; this.save();
          await new Promise(resolve => {
            const timer = setTimeout(() => { this.wake = null; resolve(); }, this.state.interval);
            this.wake = () => { clearTimeout(timer); this.wake = null; resolve(); };
          });
        }
      }
      this.state.status = this.stopRequested ? 'stopped' : 'success';
      this.state.message = this.stopRequested ? '批量任务已停止，未发送的名单不会自动续发' : '全部收件人已获服务器发送成功确认';
    } catch (error) {
      const active = this.state.entries.find(e => e.status === 'sending');
      if (active) { active.status = active.orderId ? 'uncertain' : 'failed'; active.detail = error.message; }
      this.state.status = 'failed'; this.state.message = `批量已停止：${error.message}`;
      this.session.log('error', this.state.message, 'mail');
    } finally {
      this.state.running = false; this.session.batchRunning = false; this.save();
    }
  }
}
