import test from 'node:test';
import assert from 'node:assert/strict';
import { GameSession } from '../server/game/session.js';
import { Reader, Writer } from '../server/game/codec.js';
import { MailService } from '../server/game/mail.js';

for (const result of ['success', 'wrong', 'unprotected'])
  test(`二级验证 ${result}：按服务器确认且最多验证一次`, async () => {
    const s = new GameSession({ registry: {} });
    s.state = 'online';
    s.inventoryAt = 1;
    s.loadItemDetails = async () => {};
    const sent = [];
    s.send = (command, writer) => {
      const r = new Reader(writer.build());
      const operation = r.i32();
      sent.push(operation);
      assert.equal(command, 181);
      if (operation === 961)
        queueMicrotask(() =>
          s.handle(975, new Writer().string(result === 'unprotected' ? '-1' : '').build()),
        );
      if (operation === 962) {
        assert.equal(r.string(), 'synthetic-secondary');
        queueMicrotask(() =>
          s.handle(975, new Writer().string(result === 'success' ? '-1' : '验证失败').build()),
        );
      }
    };
    try {
      await s.unlockProtection('synthetic-secondary');
      assert.deepEqual(sent, result === 'unprotected' ? [961] : [961, 962]);
      assert.equal(s.protection.status, result === 'wrong' ? 'failed' : 'unlocked');
      assert.equal(JSON.stringify(s.snapshot()).includes('synthetic-secondary'), false);
      assert.equal(JSON.stringify(s.logs).includes('synthetic-secondary'), false);
      if (result === 'wrong')
        assert.throws(
          () => new MailService(s, {}).start({ recipient: '测试', items: [{ name: '测试药草', quantity: 1 }] }),
          /二级/,
        );
    } finally {
      s.dispose();
    }
  });

test('未填写二级密码时保持锁定；验证中退出不恢复为在线', async () => {
  const s = new GameSession({ registry: {} });
  s.state = 'online';
  s.loadItemDetails = async () => {};
  s.send = () => queueMicrotask(() => s.handle(975, new Writer().string('').build()));
  try {
    await s.unlockProtection('');
    assert.equal(s.protection.status, 'locked');
    s.send = () => queueMicrotask(() => s.disconnect());
    await s.unlockProtection('synthetic-secondary');
    assert.equal(s.state, 'disconnected');
    assert.equal(s.protection.status, 'unknown');
  } finally {
    s.dispose();
  }
});

test('服务器明确返回未设置保护密码时视为无需解锁', async () => {
  const s = new GameSession({ registry: {} });
  s.state = 'online'; s.loadItemDetails = async () => {};
  let operationCount = 0;
  s.send = () => {
    operationCount++;
    queueMicrotask(() => s.handle(41, new Writer().i32(0).string('你还没有设定保护密码.').build()));
  };
  try {
    await s.unlockProtection('');
    assert.equal(operationCount, 1);
    assert.equal(s.protection.status, 'unlocked');
    assert.match(s.protection.message, /未设置/);
  } finally { s.dispose(); }
});
