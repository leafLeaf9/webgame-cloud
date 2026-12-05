import { randomUUID } from 'node:crypto';
import { Writer } from './codec.js';
import { bindingState } from './item-display.js';

export function planMail(items, requests) {
  if (!Array.isArray(requests) || !requests.length || requests.length > 100)
    throw new Error('请添加 1–100 种物品');
  const available = items.filter((i) => i.bagId === 1 && i.count > 0).map((i) => ({ ...i }));
  const moves = [];
  for (const request of requests) {
    const name = String(request.name ?? '').trim();
    const quantity = Number(request.quantity);
    if (!name || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000000)
      throw new Error('物品名称和数量无效');
    let candidates = available.filter(
      (i) =>
        i.name === name && (!request.templateId || i.templateId === Number(request.templateId)),
    );
    if (!candidates.length) throw new Error(`背包中没有「${name}」`);
    if (new Set(candidates.map((i) => i.templateId)).size > 1)
      throw new Error(`「${name}」存在不同模板，请从背包中选定具体物品`);
    candidates = candidates.filter(
      (i) =>
        i.protected === 0 &&
        bindingState(i) !== 'bound' &&
        !/不可交易|不可邮寄|不可寄送/.test(i.prop ?? ''),
    );
    const total = candidates.reduce((n, i) => n + i.count, 0);
    if (total < quantity)
      throw new Error(`「${name}」可用数量 ${total}，不足 ${quantity}（已排除保护/绑定物品）`);
    let remaining = quantity;
    // 优先取完整的大堆，减少附件格数；规划阶段只修改副本，不改真实背包。
    for (const item of candidates.sort((a, b) => b.count - a.count || a.index - b.index)) {
      if (!remaining) break;
      const count = Math.min(item.count, remaining, 9999);
      moves.push({
        index: item.index,
        templateId: item.templateId,
        instanceId: item.instanceId,
        name,
        count,
      });
      item.count -= count;
      remaining -= count;
    }
  }
  // 同一物品被重复添加时合并同一格，避免第二次操作使用过期的源位置。
  const merged = new Map();
  for (const move of moves) {
    const previous = merged.get(move.index);
    if (previous) previous.count += move.count;
    else merged.set(move.index, { ...move });
  }
  return [...merged.values()];
}

export class MailService {
  constructor(session, store) {
    this.session = session;
    this.store = store;
  }
  validate(input, { requireProtection = true } = {}) {
    const s = this.session;
    if (s.batchRunning && !this.batchInternal) throw new Error('批量邮寄执行中，请等待或停止批量任务');
    if (s.state !== 'online' || !s.inventoryAt) throw new Error('请先登录角色并等待背包加载');
    if (requireProtection && s.protection.status !== 'unlocked')
      throw new Error('请先成功解锁二级保护，再执行邮寄');
    if (s.busy) throw new Error('已有邮寄任务执行中');
    if (this.store.unresolved()) throw new Error('存在结果待确认任务，请先核对并处理历史任务');
    if ([...s.items.values()].some((i) => i.bagId === 110))
      throw new Error('邮件附件区已有物品，请先在官方客户端检查并清理');
    const recipient = String(input.recipient ?? '').trim();
    if (!recipient || recipient.length > 40 || /[\r\n\x00]/.test(recipient))
      throw new Error('请填写有效的收件角色名');
    const title = String(input.title || '物品邮寄').trim();
    const content = String(input.content || '请查收邮件附件。').trim();
    if (!title || title.length > 60 || !content || content.length > 500)
      throw new Error('邮件标题或正文长度无效');
    const moves = planMail([...s.items.values()], input.items);
    return {
      recipient,
      title,
      content,
      items: input.items.map((i) => ({
        name: String(i.name).trim(),
        quantity: Number(i.quantity),
        templateId: i.templateId ? Number(i.templateId) : undefined,
      })),
      moves,
    };
  }
  preview(input) {
    // 核对只按背包规划，不会修改游戏数据，因此不依赖二级保护状态。
    const payload = this.validate(input, { requireProtection: false });
    return {
      recipient: payload.recipient,
      moves: payload.moves.map(({ instanceId, ...m }) => m),
      letters: Math.ceil(payload.moves.length / 6),
      attachments: payload.moves.length,
      warning: payload.moves.some(m => bindingState(this.session.items.get(`1:${m.index}`)) === 'unknown')
        ? '部分物品绑定状态未知，将由游戏服务器判断是否允许邮寄。' : '',
    };
  }
  start(input) {
    const payload = this.validate(input);
    const now = new Date().toISOString();
    const order = {
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      status: 'preparing',
      payload: {
        ...payload,
        moves: undefined,
        role: this.session.selectedRole?.name,
        server: this.session.server?.code,
        line: this.session.line?.id,
      },
      detail: '正在准备附件',
    };
    // 任务落盘成功后才锁定会话；数据库不可写时不能开始移动物品。
    this.store.save(order);
    this.session.busy = true;
    this.session.mailStatus = { id: order.id, status: order.status, detail: order.detail };
    this.session.update();
    const completion = this.execute(order, payload).catch((error) =>
      this.session.log('error', `任务处理异常：${error.message}`),
    );
    // 完成信号仅供批量调度器等待，不进入接口或任务数据库。
    Object.defineProperty(order, 'completion', { value: completion });
    return order;
  }
  save(order, status, detail) {
    Object.assign(order, { status, detail, updatedAt: new Date().toISOString() });
    this.store.save(order);
    this.session.mailStatus = { id: order.id, status, detail };
    this.session.update();
  }
  async execute(order, payload) {
    const s = this.session;
    let submitted = false;
    let moveAttempted = false;
    let completed = 0;
    try {
      for (let offset = 0; offset < payload.moves.length; offset += 6) {
        const batch = payload.moves.slice(offset, offset + 6);
        submitted = false;
        moveAttempted = false;
        this.save(
          order,
          'preparing',
          `准备第 ${completed + 1} 封邮件，共 ${Math.ceil(payload.moves.length / 6)} 封`,
        );
        for (let slot = 0; slot < batch.length; slot++) {
          const move = batch[slot];
          const current = s.items.get(`1:${move.index}`);
          if (
            !current ||
            current.templateId !== move.templateId ||
            current.instanceId !== move.instanceId ||
            current.count < move.count ||
            current.protected !== 0 ||
            bindingState(current) === 'bound'
          )
            throw new Error(`「${move.name}」位置或数量已变化，请重新规划`);
          const confirmation = s.waitFor(
            'item',
            (event) =>
              event.kind === 'update' &&
              event.item.bagId === 110 &&
              event.item.index === slot &&
              event.item.templateId === move.templateId &&
              event.item.count === move.count,
          );
          try {
            // 移物请求发出后即可能产生副作用；即使回包超时，也不能视为未移动。
            moveAttempted = true;
            s.send(29, new Writer().i16(1).i16(move.index).i16(110).i16(slot).i16(move.count));
            await confirmation.promise;
          } catch (error) {
            confirmation.cancel();
            throw error;
          }
          s.log('info', `附件已确认：${move.name} × ${move.count}`, 'mail');
        }
        const staged = [...s.items.values()].filter((i) => i.bagId === 110);
        if (
          staged.length !== batch.length ||
          batch.some(
            (move, slot) =>
              !staged.some(
                (item) =>
                  item.index === slot &&
                  item.templateId === move.templateId &&
                  item.count === move.count,
              ),
          )
        )
          throw new Error('附件内容与任务不符，已阻止提交');
        const confirmation = s.waitFor(
          'system-message',
          (text) => {
            if (/邮件发送成功/.test(text)) return true;
            if (/(邮件|邮寄|收件|邮资).*(失败|不足|不存在|不能|已满|上限)/.test(text))
              throw new Error(text);
            return false;
          },
          15000,
        );
        // 在写入网络前持久化 sending；崩溃/超时一律待核对，不能自动重发。
        this.save(order, 'sending', `正在提交第 ${completed + 1} 封邮件`);
        submitted = true;
        try {
          s.send(
            185,
            new Writer()
              .string(payload.recipient)
              .string(payload.title)
              .string(payload.content)
              .i32(0)
              .i16(0),
          );
          await confirmation.promise;
        } catch (error) {
          confirmation.cancel();
          throw error;
        }
        completed++;
        submitted = false;
        // 成功提示之外，还要收到附件删除消息，防止下一批混入上一封物品。
        if ([...s.items.values()].some((i) => i.bagId === 110)) {
          const cleared = s.waitFor(
            'item',
            () => ![...s.items.values()].some((i) => i.bagId === 110),
          );
          await cleared.promise;
        }
        moveAttempted = false;
        s.log('success', `第 ${completed} 封邮件已获服务器成功确认，背包已同步`, 'mail');
      }
      this.save(order, 'success', `服务器已确认 ${completed} 封邮件发送成功`);
    } catch (error) {
      const attached = [...s.items.values()].some((i) => i.bagId === 110);
      const uncertain = submitted || moveAttempted || attached || s.state !== 'online';
      this.save(
        order,
        uncertain ? 'uncertain' : 'failed',
        `${error.message}；已确认 ${completed} 封。${uncertain ? '请核对附件及收件结果，禁止直接重试' : '未提交的物品未发送'}`,
      );
      s.log('error', order.detail, 'mail');
    } finally {
      s.busy = false;
      s.update();
    }
  }
  acknowledge(id) {
    if (this.session.busy) throw new Error('请等待当前任务结束');
    const order = this.store.list().find((o) => o.id === id && o.status === 'uncertain');
    if (!order) throw new Error('没有对应的待确认任务');
    this.save(order, 'reviewed', '用户已核对结果；此操作不会重发邮件或回退物品');
  }
}
