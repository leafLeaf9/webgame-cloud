import test from 'node:test';
import assert from 'node:assert/strict';
import { GameSession } from '../server/game/session.js';
import { Writer } from '../server/game/codec.js';

function setup(t) {
  const session = new GameSession({});
  const sent = [];
  session.transport = {
    send(command, buffer) {
      assert.equal(command, 46);
      assert.equal(buffer.length, 16);
      sent.push([0, 4, 8, 12].map(offset => buffer.readInt32BE(offset)));
    },
    close() {},
  };
  session.state = 'online';
  t.after(() => session.dispose());
  return { session, daily: session.daily, sent };
}

function calendar(status) {
  const w = new Writer().i32(2).string('2026-12-02').i32(31);
  for (let i = 1; i <= 31; i++) {
    w.i32(i === 2 ? status : 0).string('123').string('奖励' + i).string('说明').i32(i);
  }
  return w.i32(0).i32(0).i32(0).i32(1).i32(1).i32(1).i32(1000).string('0.5').build();
}

async function loadMaps(session) {
  const pending = session.daily.refreshMaps();
  session.handle(168, new Writer().i32(2).string('皇城内').i32(13).string('新月村').i32(3).build());
  return pending;
}

function arrive(session, id, name) {
  session.handle(85, new Writer().i32(id).string(name).i32(1).i32(2).i32(175).build());
  session.handle(22, new Writer().i16(1).i16(2).build());
}

test('按服务器日期展示今日奖励，只发普通签到，统计包不能当成功', async t => {
  const { session, daily, sent } = setup(t);
  const query = daily.refreshCheckIn();
  session.handle(938, calendar(0));
  const state = await query;
  assert.deepEqual(state.today, { date: '2026-12-02', day: 2, signed: false, name: '奖励2', count: 2 });
  const pending = daily.checkIn();
  await assert.rejects(daily.checkIn(), /等待/);
  session.handle(939, new Writer().i32(1).i32(1).i32(0).i32(0).i32(0).i32(0).build());
  assert.equal(state.today.signed, false);
  session.handle(939, new Writer().i32(2).i32(2).i32(0).i32(2).i32(1).i32(0).build());
  await pending;
  assert.equal(state.today.signed, true);
  assert.equal(state.totals.days, 2);
  assert.throws(() => daily.checkIn(), /已签到/);
  assert.deepEqual(sent, [[934, 0, 0, 0], [934, 1, 0, 0]]);
});

test('直接签到识别服务器原文，忽略时装商城提示，断线清空角色数据', async t => {
  const { session, daily } = setup(t);
  const pending = daily.checkIn();
  session.handle(41, new Writer().i32(0).string('时装商城每天只能签到一次').build());
  assert.equal(daily.state.today, null);
  session.handle(41, new Writer().i32(0).string('今日已经签到成功').build());
  await pending;
  assert.equal(session.snapshot().daily.today.signed, true);
  session.disconnect();
  assert.equal(daily.state.today, null);
  await assert.rejects(daily.refreshCheckIn(), /登录/);
});

test('只向服务端列表内的目标传送，进度结束后等待对应地图和落点', async t => {
  const { session, daily, sent } = setup(t);
  const state = await loadMaps(session);
  assert.deepEqual(state.destinations.map(item => item.id), [3, 13]);
  assert.throws(() => daily.teleport(999), /选择其他地图/);
  arrive(session, 3, '新月村');
  assert.throws(() => daily.teleport(3), /选择其他地图/);
  const pending = daily.teleport(13);
  session.handle(167, new Writer().i32(0).build());
  assert.equal(state.canCancel, true);
  session.handle(167, new Writer().i32(1).build());
  assert.equal(state.canCancel, false);
  arrive(session, 3, '新月村');
  assert.equal(session.listenerCount('daily-result'), 1);
  arrive(session, 13, '皇城内');
  await pending;
  assert.equal(state.map.name, '皇城内');
  assert.equal(state.pending, '');
  assert.deepEqual(sent.map(row => row[0]), [171, 71, 172, 71, 71]);
  assert.deepEqual(sent[2], [172, 13, 0, 0]);
});

test('取消只在传送读条时有效，不触发其他活动，未开启或掉线不会误报到达', async t => {
  const { session, daily, sent } = setup(t);
  await loadMaps(session);
  const pending = daily.teleport(13);
  session.handle(167, new Writer().i32(3).build());
  assert.throws(() => daily.cancel(), /没有可取消/);
  session.handle(167, new Writer().i32(0).build());
  daily.cancel();
  assert.throws(() => daily.cancel(), /没有可取消/);
  session.handle(167, new Writer().i32(2).build());
  assert.deepEqual(await pending, { cancelled: true });
  assert.equal(session.logs.at(-1).message, '传送已取消');
  const locked = daily.teleport(13);
  session.handle(41, new Writer().i32(0).string('您尚未开启该地图传送点').build());
  await assert.rejects(locked, /尚未开启/);
  const disconnected = daily.teleport(13);
  session.disconnect();
  await assert.rejects(disconnected, /断开/);
  assert.equal(daily.state.destinations, null);
  assert.equal(session.waiters.size, 0);
  assert.deepEqual(sent.map(row => row[0]), [171, 172, 173, 172, 172]);
});

test('邮寄中禁止签到，超时不重发，不保留等待状态', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { session, daily, sent } = setup(t);
  session.batchRunning = true;
  await assert.rejects(daily.checkIn(), /等待/);
  session.batchRunning = false;
  const pending = daily.checkIn();
  t.mock.timers.tick(10000);
  await assert.rejects(pending, /超时/);
  assert.equal(daily.state.pending, '');
  assert.equal(daily.state.today, null);
  assert.deepEqual(sent, [[934, 1, 0, 0]]);
});
