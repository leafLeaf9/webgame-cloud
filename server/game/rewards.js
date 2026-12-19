import { plainText } from './parsers.js';

// 官方登录奖励和活动奖励使用同一个面板，只有活动奖励带物品编号。
export function readBonus(r, event) {
  const bonus = event ? { text: plainText(r.string()) } : { days: r.i32(), freeTimes: r.i32() };
  const count = r.i16();
  for (let i = 0; i < count; i++) {
    const id = event ? r.i32() : null;
    const name = plainText(r.string());
    r.string();
    const description = plainText(r.string());
    const type = r.i32();
    const price = r.i32();
    if (!event) {
      r.i32(); // 折扣
    }
    // 官方 FREE 按钮编号为 0。银票、金子等付费档不进入可领取列表。
    if (type === 0 && price === 0 && (!event || id > 0)) {
      bonus.free = { id, name, description };
    }
  }
  r.end();
  return bonus;
}

export function readLiveness(r) {
  const count = r.i16();
  r.i16(); // 未完成项数
  const tasks = [];
  for (let i = 0; i < count; i++) {
    const id = r.i32();
    r.i32();
    const name = plainText(r.string());
    const current = r.i32();
    const max = r.i32();
    const tips = plainText(r.string());
    const status = r.i32();
    r.string(); // NPC 链接不在网页执行
    tasks.push({ id, name, current, max, tips, status });
  }
  r.end();
  return tasks;
}

export function readLivenessGifts(r) {
  const count = r.i16();
  const gifts = [];
  for (let i = 0; i < count; i++) {
    const id = r.i16();
    const required = r.i32();
    r.string();
    const description = plainText(r.string());
    gifts.push({ id, required, description, count: r.i32() });
  }
  r.end();
  return gifts;
}

export function readLivenessState(r) {
  const value = r.i32();
  const count = r.i16();
  const states = [];
  for (let i = 0; i < count; i++) {
    states.push(r.i32());
  }
  r.end();
  return { value, states };
}

export function readOnlineGift(r) {
  const seconds = Number(r.string());
  const description = plainText(r.string());
  const hidden = r.string();
  r.end();
  if (hidden === '1' || !Number.isFinite(seconds)) {
    return null;
  }
  return { readyAt: Date.now() + Math.max(0, seconds) * 1000, description };
}
