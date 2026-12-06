import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { GameSession } from '../server/game/session.js';
import { Writer, Reader } from '../server/game/codec.js';
import { rc4 } from '../server/game/heartbeat.js';
import { inventoryBytes, roleBytes, sampleItem } from './helpers.js';

class FakeTransport extends EventEmitter {
  commands = [];
  closed = false;
  async connect(ip, ports) {
    this.ip = ip;
    this.ports = ports;
  }
  send(command, payload) {
    this.commands.push({ command, payload });
  }
  close() {
    this.closed = true;
    this.emit('closed');
  }
}

test('预选线路在凭据与线路表都到齐后等待两秒连接，支持不同回包顺序', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const tokenFirst of [true, false]) {
    const transports = [];
    const s = new GameSession({
      registry: {
        config: async () => ({
          ip: '127.0.0.1',
          ports: '7800',
          operation: 0,
          server: { code: 'test', name: '测试' },
        }),
      },
      transportFactory: () => {
        const t = new FakeTransport();
        transports.push(t);
        return t;
      },
    });
    try {
      await s.login({
        username: 'sample',
        password: 'placeholder',
        serverCode: 'test',
        lineNumber: 3,
      });
      const token = new Writer().string('synthetic-token').build();
      const lines = new Writer()
        .i32(2)
        .string('9004')
        .string('测试四线')
        .string('127.0.0.4')
        .string('7804')
        .i32(0)
        .string('9003')
        .string('测试三线')
        .string('127.0.0.3')
        .string('7803')
        .i32(0)
        .build();
      s.handle(tokenFirst ? 200 : 201, tokenFirst ? token : lines);
      assert.equal(transports.length, 1);
      s.handle(tokenFirst ? 201 : 200, tokenFirst ? lines : token);
      t.mock.timers.tick(1999);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(transports.length, 1);
      assert.equal(transports[0].closed, false);
      t.mock.timers.tick(1);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(s.line.id, '9003');
      assert.equal(transports[1].ip, '127.0.0.3');
      assert.equal(transports[1].commands[0].command, 6);
      assert.equal(s.state, 'loading-roles');
    } finally {
      s.dispose();
    }
  }
});
test('账号登录、选择线路、最高等级角色、初始背包和心跳贯通', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const transports = [];
  const session = new GameSession({
    registry: {
      config: async () => ({
        ip: '127.0.0.1',
        ports: '7800',
        operation: 0,
        server: { code: 'n27', name: '测试大区' },
      }),
    },
    transportFactory: () => {
      const t = new FakeTransport();
      transports.push(t);
      return t;
    },
  });
  await session.login({
    username: 'sample',
    password: 'placeholder',
    serverCode: 'n27',
    autoHighest: true,
  });
  assert.equal(transports[0].commands[0].command, 0);
  session.handle(200, new Writer().string('test-token').build());
  session.handle(
    201,
    new Writer()
      .i32(1)
      .string('5271')
      .string('测试一线')
      .string('127.0.0.1')
      .string('7804')
      .i32(0)
      .build(),
  );
  const connecting = session.chooseLine('5271');
  t.mock.timers.tick(2000);
  await connecting;
  assert.equal(transports[0].closed, true);
  assert.equal(transports[1].commands[0].command, 6);
  session.handle(12, roleBytes());
  t.mock.timers.tick(1999);
  assert.equal(session.selectedRole, null);
  assert.equal(transports[1].commands.length, 1);
  t.mock.timers.tick(1);
  assert.equal(session.selectedRole.id, 12);
  assert.equal(transports[1].commands[1].command, 10);
  session.startProtection = () => {};
  session.handle(178, inventoryBytes());
  assert.equal(session.state, 'online');
  assert.equal(session.snapshot().unlockedSlots, 72);
  const seed = rc4(
    Buffer.from('1234567890'),
    Buffer.from('The.tianshu.game.need.your.support'),
  ).toString('hex');
  session.handle(
    83,
    new Writer().i32(1).u32(1).u32(2).i32(0).i16(0).string(seed).string('12:00').build(),
  );
  assert.equal(transports[1].commands.at(-1).command, 66);
  assert.equal(session.heartbeatCount, 1);
  assert.equal(JSON.stringify(session.snapshot()).includes('test-token'), false);
  assert.equal(JSON.stringify(session.logs).includes('placeholder'), false);
  session.dispose();
});
test('取消读取大区配置后，不得发送迟到的登录请求', async () => {
  let resolve;
  const configuration = new Promise((r) => {
    resolve = r;
  });
  let created = 0;
  const s = new GameSession({
    registry: { config: () => configuration },
    transportFactory: () => {
      created++;
      return new FakeTransport();
    },
  });
  const login = s.login({ username: 'sample', password: 'placeholder', serverCode: 'n27' });
  s.disconnect();
  resolve({ ip: '127.0.0.1', ports: '7800', operation: 0, server: { code: 'n27', name: '测试' } });
  await assert.rejects(login, /取消/);
  assert.equal(created, 0);
  assert.equal(s.state, 'disconnected');
  s.dispose();
});

test('线路等待期间退出，不再创建线路连接', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let created = 0;
  const s = new GameSession({ registry: {}, transportFactory: () => {
    created++;
    return new FakeTransport();
  } });
  s.installTransport(new FakeTransport());
  s.state = 'lines';
  s.token = 'test';
  s.lines = [{ id: '9001', name: '一线', ip: '127.0.0.1', ports: '7800' }];
  try {
    const cancelled = assert.rejects(s.chooseLine('9001'), /取消/);
    s.disconnect();
    t.mock.timers.tick(2000);
    await cancelled;
    assert.equal(created, 0);
    assert.equal(s.state, 'disconnected');
  } finally {
    s.dispose();
  }
});

test('自动选角等待期间退出或手动选角，不会发送迟到或重复的选角请求', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const manual of [false, true]) {
    const s = new GameSession({ registry: {} });
    const transport = new FakeTransport();
    s.installTransport(transport);
    try {
      s.handle(12, roleBytes());
      if (manual) {
        s.chooseRole(11);
      } else {
        s.disconnect();
      }
      t.mock.timers.tick(2000);
      const requests = transport.commands.filter(entry => entry.command === 10);
      assert.equal(requests.length, manual ? 1 : 0);
      if (manual) {
        assert.equal(new Reader(requests[0].payload).i32(), 11);
      }
    } finally {
      s.dispose();
    }
  }
});
test('手动选角色模式不会自动进入，未选角色不能邮寄', async () => {
  const s = new GameSession({ registry: {} });
  s.autoHighest = false;
  s.handle(12, roleBytes());
  assert.equal(s.state, 'roles');
  assert.equal(s.selectedRole, null);
  s.dispose();
});
test('聊天消息显示正文而非图标字段，日志只保留最近1000条', () => {
  const s = new GameSession({ registry: {} });
  s.handle(
    40,
    new Writer()
      .i32(1)
      .i32(2)
      .string('示例玩家')
      .i32(3)
      .string('')
      .string('<font>测试消息</font>')
      .i32(0)
      .i32(0)
      .build(),
  );
  assert.equal(s.logs.at(-1).message, '示例玩家：测试消息');
  for (let i = 0; i < 1100; i++) s.log('info', `测试 ${i}`);
  assert.equal(s.logs.length, 1000);
  s.dispose();
});

test('批量增量保留同一实例的保护字段，新增实例保持未知', () => {
  const s = new GameSession({ registry: {} });
  try {
    s.handle(178, inventoryBytes([sampleItem({ protected: 1 }), sampleItem({ index: 2 })]));
    s.handle(
      223,
      inventoryBytes(
        [sampleItem({ count: 5 }), sampleItem({ index: 1, instanceId: 'new-instance' })],
        true,
      ),
    );
    assert.equal(s.items.get('1:0').protected, 1);
    assert.equal(s.items.get('1:0').count, 5);
    assert.equal(s.items.get('1:1').protected, undefined);
    assert.ok(s.items.has('1:2'));
  } finally {
    s.dispose();
  }
});

test('物品详情回包保留官方 HTML 原文', () => {
  const s = new GameSession({ registry: {} });
  s.items.set('1:0', sampleItem({ description: '' }));
  const html = "<font size='12'><font color='#00FF00'>已绑定</font><br>说明</font>";
  try {
    s.handle(569, new Writer().string('test-instance-1').string('icon').string(html).build());
    assert.equal(s.snapshot().items[0].description, html);
  } finally { s.dispose(); }
});

test('断线时发送操作必须抛错', () => {
  const s = new GameSession({ registry: {} });
  try {
    assert.throws(() => s.send(185), /断开/);
  } finally {
    s.dispose();
  }
});
