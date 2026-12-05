import { inflateSync } from 'node:zlib';
import { Reader } from './codec.js';

export function parseLines(buffer) {
  const r = new Reader(buffer);
  const count = r.i32();
  if (count < 0 || count > 1000) throw new Error('线路数量异常');
  const lines = Array.from({ length: count }, () => ({
    id: r.string(),
    name: r.string(),
    ip: r.string(),
    ports: r.string(),
    state: r.i32(),
  }));
  r.end();
  // state=4 是重复的推荐/上次线路条目，按线路 ID 合并，优先保留正常条目。
  const unique = new Map();
  for (const line of lines) if (!unique.has(line.id) || line.state !== 4) unique.set(line.id, line);
  return [...unique.values()].sort((a, b) =>
    a.id.localeCompare(b.id, undefined, { numeric: true }),
  );
}

export function parseRoles(buffer) {
  const r = new Reader(buffer);
  const count = r.u16();
  if (count > 100) throw new Error('角色数量异常');
  const roles = Array.from({ length: count }, () => {
    const role = {
      id: r.i32(),
      name: r.string(),
      sex: r.string(),
      job: r.string(),
      level: r.i32(),
      portrait: r.string(),
      body: r.string(),
      guild: r.string(),
      nick: r.string(),
    };
    const stats = Array.from({ length: 12 }, () => r.i32());
    role.hp = stats[0];
    role.mp = stats[1];
    role.honor = r.string();
    role.status = r.i16();
    return role;
  });
  r.end();
  return roles;
}

export function parseItem(r, { compact = false } = {}) {
  const item = {
    bagId: r.i16(),
    index: r.i16(),
    count: r.i16(),
    type: r.i16(),
    name: r.string(),
    description: r.string(),
    image: r.string(),
    imageDescription: r.string(),
    prop: r.string(),
    price: r.i32(),
    repairPrice: r.i32(),
    templateId: r.i32(),
    instanceId: r.string(),
    precious: r.i16(),
  };
  if (!compact) {
    item.linkName = r.string();
    item.protected = r.i16();
  }
  item.expCurrent = r.i32();
  item.expMax = r.i32();
  return item;
}

export function parseInventory(buffer, { compressed = true, compact = false } = {}) {
  let r = new Reader(buffer);
  if (compressed) {
    const block = r.take(r.u16());
    r.end();
    // 防止畸形压缩流无限膨胀，正常完整背包通常只有数百 KB。
    r = new Reader(inflateSync(block, { maxOutputLength: 8 * 1024 * 1024 }));
  }
  const bags = [];
  const count = r.u16();
  if (count > 1000) throw new Error('背包容器数量异常');
  for (let i = 0; i < count; i++) bags.push({ id: r.i16(), maximum: r.i16(), unlocked: r.i16() });
  const itemCount = r.u16();
  const items = [];
  for (let i = 0; i < itemCount; i++) items.push(parseItem(r, { compact }));
  r.end();
  return { bags, items };
}

export function plainText(value) {
  return String(value)
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ');
}
