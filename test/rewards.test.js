import test from 'node:test';
import assert from 'node:assert/strict';
import { GameSession } from '../server/game/session.js';
import { Writer } from '../server/game/codec.js';

function setup(t) {
  const s = new GameSession({});
  const sent = [];
  s.state = 'online';
  s.selectedRole = { id: 11 };
  s.transport = {
    send(code, data) {
      assert.equal(code, 46);
      sent.push([0, 4, 8, 12].map(offset => data.readInt32BE(offset)));
    },
    close() {},
  };
  t.after(() => s.dispose());
  return { s, daily: s.daily, sent };
}

function loginGift(type, price) {
  return new Writer().i32(9).i32(5).i16(1).string('礼包').string('1').string('说明')
    .i32(type).i32(price).i32(0).build();
}

test('登录礼包只接受免费档，其他档位的回包不确认领取', async t => {
  const { s, daily, sent } = setup(t);
  for (const [type, price] of [[2, 0], [1, 5000], [0, 5000]]) {
    s.handle(240, loginGift(type, price));
    assert.throws(() => daily.loginGift(), /暂无免费/);
  }
  s.handle(240, loginGift(0, 0));
  const pending = daily.loginGift();
  s.handle(241, new Writer().i16(2).i32(3).build());
  assert.equal(s.waiters.size, 1);
  s.handle(241, new Writer().i16(0).i32(6).build());
  await pending;
  assert.equal(daily.state.login.freeTimes, 6);
  assert.throws(() => daily.loginGift(), /暂无免费/);
  assert.deepEqual(sent, [[259, 0, 0, 0]]);
});

test('活动只提交服务端给出的免费物品，在线奖励计时结束后才能领取', async t => {
  const { s, daily, sent } = setup(t);
  assert.throws(() => daily.eventGift(), /先查询/);
  const query = daily.event();
  const event = new Writer().string('活动').i16(1).i32(71).string('礼包').string('').string('').i32(0).i32(0);
  s.handle(694, event.build());
  await query;
  const claim = daily.eventGift();
  s.handle(694, new Writer().string('').i16(0).build());
  await claim;
  s.handle(714, new Writer().string('60').string('奖励').string('0').build());
  assert.throws(() => daily.onlineGift(), /尚未/);
  s.handle(714, new Writer().string('0').string('奖励').string('0').build());
  const online = daily.onlineGift();
  s.handle(714, new Writer().string('0').string('').string('1').build());
  await online;
  assert.equal(daily.state.onlineGift, null);
  assert.deepEqual(sent, [[678, 0, 0, 0], [679, 0, 71, 0], [802, 0, 0, 0]]);
});

test('时装商城与普通签到互不影响，祝福瓶只在进度满后领取', async t => {
  const { s, daily, sent } = setup(t);
  const pending = daily.fashion();
  s.handle(891, new Writer().i32(2).i32(20).build());
  s.handle(41, new Writer().i32(0).string('时装商城每天只能签到一次').build());
  await pending;
  assert.equal(daily.state.today, null);
  assert.equal(daily.state.fashionPoints, 20);
  assert.throws(() => daily.fashion(), /已签到/);
  const wish = value => new Writer().i16(value).i16(10).string('').string('宝箱').build();
  s.handle(744, wish(9));
  assert.throws(() => daily.wishGift(), /已满/);
  const refresh = daily.wish();
  s.handle(744, wish(10));
  await refresh;
  const claim = daily.wishGift();
  s.handle(744, wish(0));
  await claim;
  assert.deepEqual(sent, [[894, 1, 0, 0], [693, 1, 0, 0], [693, 2, 0, 0]]);
});

test('按官方顺序请求活跃奖励与进度，只领取已开放档位并核对返回状态', async t => {
  const { s, daily, sent } = setup(t);
  const pending = daily.liveness();
  s.handle(750, new Writer().i16(1).i16(18).i32(30).string('').string('活跃礼盒').i32(2).build());
  await new Promise(resolve => setImmediate(resolve));
  const task = new Writer().i16(1).i16(0).i32(1).i32(0).string('每日任务').i32(5).i32(5).string('').i32(2).string('');
  s.handle(749, task.build());
  await pending;
  assert.equal(daily.state.liveness.tasks[0].current, 5);
  await assert.rejects(daily.liveness(), /3 秒/);
  const status = value => new Writer().i32(30).i16(1).i32(value).build();
  assert.throws(() => daily.livenessGift(18), /不可领取/);
  s.handle(977, status(1));
  assert.throws(() => daily.livenessGift(19), /不可领取/);
  const claim = daily.livenessGift(18);
  s.handle(977, status(1));
  assert.equal(s.waiters.size, 1);
  s.handle(977, status(2));
  await claim;
  assert.throws(() => daily.livenessGift(18), /不可领取/);
  assert.deepEqual(sent, [[695, 1, 0, 0], [695, 2, 0, 0], [696, 18, 0, 0]]);
});

test('所选日常逐项确认、间隔一秒，不能传入任意命令、重复项目或旧角色', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { s, daily, sent } = setup(t);
  await assert.rejects(daily.runSelected(['check-in'], 12), /角色/);
  await assert.rejects(daily.runSelected(['teleport'], 11), /不支持/);
  await assert.rejects(daily.runSelected(['fashion', 'fashion'], 11), /重复/);
  const pending = daily.runSelected(['fashion', 'check-in'], 11);
  await assert.rejects(daily.runSelected(['fashion'], 11), /等待/);
  s.handle(41, new Writer().i32(0).string('今日已经签到成功').build());
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(999);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  s.handle(891, new Writer().i32(3).i32(1).build());
  assert.equal((await pending).done, 2);
  assert.deepEqual(sent, [[934, 1, 0, 0], [894, 1, 0, 0]]);
  assert.equal(daily.state.queue, null);
});

test('停止、断线换角色或超时均不会继续下一项', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const reason of ['停止', '断线', '超时']) {
    const { s, daily, sent } = setup(t);
    const pending = daily.runSelected(['check-in', 'fashion'], 11);
    if (reason === '超时') {
      t.mock.timers.tick(10000);
      await assert.rejects(pending, /超时/);
    } else {
      s.handle(41, new Writer().i32(0).string('今日已经签到成功').build());
      await new Promise(resolve => setImmediate(resolve));
      if (reason === '停止') {
        daily.stopSelected();
      } else {
        s.disconnect();
        s.state = 'online';
        s.selectedRole = { id: 12 };
      }
      t.mock.timers.tick(1000);
      assert.equal((await pending).done, 1);
    }
    assert.equal(sent.length, 1);
    assert.equal(daily.state.queue, null);
  }
});
