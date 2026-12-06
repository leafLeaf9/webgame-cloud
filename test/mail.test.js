import test from 'node:test';
import assert from 'node:assert/strict';
import { planMail, MailService } from '../server/game/mail.js';
import { Reader } from '../server/game/codec.js';
import { GameSession } from '../server/game/session.js';
import { sampleItem } from './helpers.js';

test('跨堆精确分配，重复需求合并且不修改原始背包', () => {
  const items = [sampleItem({ index: 14, count: 1904 }), sampleItem({ index: 18, count: 9999 })];
  const moves = planMail(items, [{ name: '测试药草', quantity: 10500 }]);
  assert.deepEqual(
    moves.map((m) => [m.index, m.count]),
    [
      [18, 9999],
      [14, 501],
    ],
  );
  assert.equal(items[0].count, 1904);
  assert.deepEqual(
    planMail(items, [
      { name: '测试药草', quantity: 2 },
      { name: '测试药草', quantity: 3 },
    ]).map((m) => m.count),
    [5],
  );
});
test('同名不同模板、保护物品、数量不足不能规划', () => {
  assert.throws(
    () =>
      planMail(
        [sampleItem(), sampleItem({ index: 1, templateId: 102 })],
        [{ name: '测试药草', quantity: 1 }],
      ),
    /不同模板/,
  );
  assert.throws(
    () => planMail([sampleItem({ protected: 1 })], [{ name: '测试药草', quantity: 1 }]),
    /不足/,
  );
  assert.throws(() => planMail([sampleItem()], [{ name: '测试药草', quantity: 13 }]), /不足/);
  assert.equal(
    planMail([sampleItem({ description: '<font>已绑定</font>' })], [
      { name: '测试药草', quantity: 1 },
    ])[0].count,
    1,
  );
});

class MemoryStore {
  orders = new Map();
  save(order) {
    this.orders.set(order.id, structuredClone(order));
  }
  list() {
    return [...this.orders.values()];
  }
  unresolved() {
    return this.list().some((o) => o.status === 'uncertain');
  }
}
function mockSession({ fail = false } = {}) {
  const s = new GameSession({ registry: {} });
  s.state = 'online';
  s.protection = { status: 'unlocked' };
  s.inventoryAt = Date.now();
  s.selectedRole = { name: '测试' };
  const item = sampleItem();
  s.items.set('1:0', item);
  const commands = [];
  s.send = (command, writer) => {
    commands.push(command);
    const r = new Reader(writer.build());
    if (command === 29) {
      const from = r.i16();
      const index = r.i16();
      const bag = r.i16();
      const slot = r.i16();
      const count = r.i16();
      assert.equal(from, 1);
      assert.equal(index, 0);
      queueMicrotask(() => {
        s.items.set('1:0', { ...item, count: item.count - count });
        const staged = { ...item, bagId: bag, index: slot, count };
        s.items.set(`${bag}:${slot}`, staged);
        s.emit('item', { kind: 'update', item: staged });
      });
    }
    if (command === 185)
      queueMicrotask(() => {
        if (fail) {
          s.emit('server-error', new Error('收件角色不存在'));
          return;
        }
        s.items.delete('110:0');
        s.emit('item', { kind: 'delete', item: { bagId: 110, index: 0 } });
        s.emit('system-message', '邮件发送成功！');
      });
  };
  return { s, commands };
}
test('附件确认后才提交邮件，成功后背包状态更新', async () => {
  const { s, commands } = mockSession();
  const store = new MemoryStore();
  const mail = new MailService(s, store);
  const order = mail.start({ recipient: '测试收件人', items: [{ name: '测试药草', quantity: 3 }] });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(commands, [29, 185]);
  assert.equal(store.orders.get(order.id).status, 'success');
  assert.equal(s.items.get('1:0').count, 9);
  assert.equal(s.busy, false);
  s.dispose();
});
test('提交失败后保留待核对任务，阻止重发', async () => {
  const { s } = mockSession({ fail: true });
  const store = new MemoryStore();
  const mail = new MailService(s, store);
  const input = { recipient: '不存在的角色', items: [{ name: '测试药草', quantity: 3 }] };
  const order = mail.start(input);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(store.orders.get(order.id).status, 'uncertain');
  assert.throws(() => mail.start(input), /待确认/);
  s.dispose();
});
test('连接断开会拒绝正在等待的确认，不遗留监听器', async () => {
  const s = new GameSession({ registry: {} });
  const before = s.listenerCount('item');
  const wait = s.waitFor('item', () => true);
  s.disconnect();
  await assert.rejects(wait.promise, /断开/);
  assert.equal(s.listenerCount('item'), before);
  s.dispose();
});

test('七格附件拆为两封，上一封清空后才开始下一封', async () => {
  const s = new GameSession({ registry: {} });
  const store = new MemoryStore();
  s.state = 'online';
  s.protection = { status: 'unlocked' };
  s.inventoryAt = Date.now();
  for (let index = 0; index < 7; index++)
    s.items.set(`1:${index}`, sampleItem({ index, count: 1, instanceId: `test-${index}` }));
  const commands = [];
  const sizes = [];
  s.send = (command, writer) => {
    commands.push(command);
    const r = new Reader(writer.build());
    if (command === 29) {
      assert.equal(r.i16(), 1);
      const index = r.i16();
      const bagId = r.i16();
      const slot = r.i16();
      const count = r.i16();
      const item = s.items.get(`1:${index}`);
      assert.ok(item);
      queueMicrotask(() => {
        s.items.delete(`1:${index}`);
        const staged = { ...item, bagId, index: slot, count };
        s.items.set(`${bagId}:${slot}`, staged);
        s.emit('item', { kind: 'update', item: staged });
      });
    }
    if (command === 185) {
      sizes.push([...s.items.values()].filter((i) => i.bagId === 110).length);
      queueMicrotask(() => {
        s.emit('system-message', '邮件发送成功！');
        setImmediate(() => {
          for (const item of [...s.items.values()].filter((i) => i.bagId === 110)) {
            s.items.delete(`110:${item.index}`);
            s.emit('item', { kind: 'delete', item });
          }
        });
      });
    }
  };
  try {
    const mail = new MailService(s, store);
    const finished = new Promise((resolve) =>
      s.on('state', () => {
        if (!s.busy) resolve();
      }),
    );
    const order = mail.start({
      recipient: '测试收件人',
      items: [{ name: '测试药草', quantity: 7 }],
    });
    await finished;
    assert.deepEqual(sizes, [6, 1]);
    assert.deepEqual(commands, [29, 29, 29, 29, 29, 29, 185, 29, 185]);
    assert.equal(store.orders.get(order.id).status, 'success');
    assert.equal(s.items.size, 0);
  } finally {
    s.dispose();
  }
});

test('未设置二级密码的角色仍可核对物品数量，但不能发送邮件', () => {
  const s = new GameSession({ registry: {} });
  s.state = 'online'; s.inventoryAt = Date.now(); s.protection = { status: 'locked' };
  s.items.set('1:0', sampleItem());
  const mail = new MailService(s, new MemoryStore());
  try {
    const preview = mail.preview({ recipient: '收件人', items: [{ name: '测试药草', quantity: 2 }] });
    assert.equal(preview.moves[0].count, 2);
    assert.throws(() => mail.start({ recipient: '收件人', items: [{ name: '测试药草', quantity: 2 }] }), /二级/);
  } finally { s.dispose(); }
});

test('任务无法落盘时不锁定会话、不发送网络消息', () => {
  const { s, commands } = mockSession();
  const store = new MemoryStore();
  store.save = () => {
    throw new Error('磁盘不可写');
  };
  try {
    assert.throws(
      () =>
        new MailService(s, store).start({
          recipient: '测试',
          items: [{ name: '测试药草', quantity: 1 }],
        }),
      /磁盘/,
    );
    assert.equal(s.busy, false);
    assert.deepEqual(commands, []);
  } finally {
    s.dispose();
  }
});

test('移物请求后即使没有附件回包，也不能直接重试', async () => {
  const { s } = mockSession();
  const store = new MemoryStore();
  s.send = () => {
    throw new Error('模拟写入后连接异常');
  };
  try {
    const mail = new MailService(s, store);
    const order = mail.start({ recipient: '测试', items: [{ name: '测试药草', quantity: 1 }] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.orders.get(order.id).status, 'uncertain');
    assert.equal(s.items.has('110:0'), false);
    assert.throws(
      () => mail.preview({ recipient: '测试', items: [{ name: '测试药草', quantity: 1 }] }),
      /待确认/,
    );
  } finally {
    s.dispose();
  }
});

test('未设置二级密码的角色仍可核对物品数量，但不能发送邮件', () => {
  const s = new GameSession({ registry: {} });
  s.state = 'online';
  s.inventoryAt = Date.now();
  s.protection = { status: 'locked' };
  s.items.set('1:0', sampleItem());
  const mail = new MailService(s, new MemoryStore());
  try {
    const preview = mail.preview({ recipient: '收件人', items: [{ name: '测试药草', quantity: 2 }] });
    assert.equal(preview.moves[0].count, 2);
    assert.throws(
      () => mail.start({ recipient: '收件人', items: [{ name: '测试药草', quantity: 2 }] }),
      /二级/,
    );
  } finally {
    s.dispose();
  }
});
