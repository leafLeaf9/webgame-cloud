import test from 'node:test';
import assert from 'node:assert/strict';
import { GameSession } from '../server/game/session.js';
import { Writer } from '../server/game/codec.js';

function setup(t) {
  const s = new GameSession({});
  const sent = [];
  s.transport = { send: (code, payload) => sent.push([code, payload]), close() {} };
  s.state = 'online';
  s.selectedRole = { id: 7 };
  s.daily.state.map = { id: 1, x: 64, y: 32 };
  s.records.data.npcs = [{ id: 2, name: '药草', type: 5, x: 1, y: 2 }];
  t.after(() => s.dispose());
  return { s, sent, data: s.records.data };
}

function person(id) {
  return new Writer().i32(id).string('成员' + id).string('侠客').i32(90).build();
}

function team(...ids) {
  const w = new Writer().string('').i32(ids[0]).i32(ids.length);
  for (const id of ids) {
    w.i32(id).string('成员' + id).string('').string('').i16(0).i16(0).i32(0).string('').string('').string('')
      .string('').i32(90).string('侠客').i16(1).string('').string('').string('').i32(0).string('').i16(0)
      .string('').i32(0).string('').i32(0).string('').i32(0);
  }
  return w.build();
}

function command(code, first, second = 0) {
  return [46, new Writer().i32(code).i32(first).i32(second).i32(0).build()];
}

test('队长审批和移交只在正确的人员列表到达后确认', async t => {
  const { s, sent, data } = setup(t);
  s.handle(67, team(7));
  s.handle(68, person(9));
  s.handle(68, person(9));
  assert.equal(data.requests.length, 1);
  const request = { roleId: 7, action: 'request', id: 9, accept: true };
  assert.throws(() => s.records.group({ ...request, id: 10 }), /变更/);
  const join = s.records.group(request);
  assert.deepEqual(sent[0], command(52, 9, 1));
  s.handle(115, new Writer().i32(9).build());
  assert.equal(data.requests.length, 0);
  assert.equal(s.daily.state.pending, '批准入队');
  s.handle(67, team(7, 9));
  await join;
  const transfer = s.records.group({ roleId: 7, action: 'transfer', id: 9 });
  assert.deepEqual(sent[1], command(51, 9));
  s.handle(67, team(9, 7));
  await transfer;
  assert.throws(() => s.records.group({ roleId: 7, action: 'mode', mode: 1 }), /变更/);
});

test('邀请替换、拒绝、接受，退出后清空入队设置及待处理申请', async t => {
  const { s, sent, data } = setup(t);
  s.handle(69, person(9));
  s.handle(69, person(10));
  const input = { roleId: 7, action: 'invitation', id: 9, accept: false };
  assert.throws(() => s.records.group(input), /变更/);
  s.records.group({ ...input, id: 10 });
  assert.deepEqual(sent[0], command(53, 10));
  assert.equal(data.invitation, null);
  s.handle(69, person(9));
  const joining = s.records.group({ ...input, accept: true });
  assert.deepEqual(sent[1], command(53, 9, 1));
  s.handle(67, team(9, 7));
  await joining;
  s.handle(68, person(11));
  const decline = { roleId: 7, action: 'request', id: 11, accept: false };
  assert.throws(() => s.records.group(decline), /变更/);
  s.handle(116, new Writer().i32(2).build());
  s.records.group(decline);
  assert.deepEqual(sent[2], command(52, 11, 0));
  s.handle(70, Buffer.alloc(0));
  assert.equal(data.groupMode, 0);
  assert.deepEqual(data.requests, []);
});

test('修改入队模式限制为当前队长和有效模式', async t => {
  const { s, sent } = setup(t);
  s.handle(67, team(7));
  const change = mode => s.records.group({ roleId: 7, action: 'mode', mode });
  assert.throws(() => change(3), /变更/);
  const reply = change(1);
  assert.deepEqual(sent[0], command(245, 1));
  s.handle(116, new Writer().i32(1).build());
  await reply;
  assert.throws(() => change(1), /变更/);
});

test('单人和队长场景逃跑可在进场和宠物回合提交，不触发宠物召回', t => {
  const { s, data, sent } = setup(t);
  for (const group of [[], [7, 9]]) {
    if (group.length) {
      s.handle(67, team(...group));
    }
    s.handle(42, new Writer().i16(1).build());
    const flee = () => s.flee({ roleId: 7, version: data.battle.version });
    flee();
    assert.throws(flee, /不可逃跑/);
    s.handle(44, new Writer().i16(1).i32(2048).build());
    flee();
    s.handle(47, Buffer.alloc(0));
  }
  assert.deepEqual(sent, Array(4).fill(command(1012, 0)));
});

test('观战不能逃跑，普通队员按回合权限逃跑，拒绝重复提交和旧回合', t => {
  const { s, data, sent } = setup(t);
  const choose = (actor, mask) => s.handle(44, new Writer().i16(actor).i32(mask).build());
  const flee = (version = data.battle?.version) => s.flee({ roleId: 7, version });
  s.handle(42, new Writer().i16(4).build());
  choose(0, 512);
  assert.throws(() => flee(), /不可逃跑/);
  s.handle(47, Buffer.alloc(0));
  s.handle(67, team(9, 7));
  s.handle(42, new Writer().i16(1).build());
  choose(1, 512);
  assert.throws(() => flee(), /不可逃跑/);
  choose(0, 1);
  assert.throws(() => flee(), /不可逃跑/);
  choose(0, 513);
  const old = data.battle.version;
  s.handle(46, Buffer.alloc(0));
  choose(0, 512);
  assert.throws(() => flee(old), /不可逃跑/);
  flee();
  assert.deepEqual(sent, [[39, Buffer.alloc(0)]]);
  assert.throws(() => flee(), /不可逃跑/);
  s.handle(47, Buffer.alloc(0));
  assert.throws(() => flee(), /未在战斗/);
  assert.equal(data.battle, null);
});

test('骑宠列表、绑定确认、骑乘回包和宝鉴更新', async t => {
  const { s, data, sent } = setup(t);
  const w = new Writer().i32(7).i32(1).string('m').string('测试骑宠').i32(8).i32(80).i32(400).i32(500)
    .bytes(Buffer.alloc(80)).string('').string('').i32(0).i32(4).i32(100).bytes(Buffer.alloc(44))
    .string('1.5').bytes(Buffer.alloc(20)).i32(0).i32(0).i32(120).bytes(Buffer.alloc(68)).string('')
    .bytes(Buffer.alloc(12)).i16(0).i32(0).i16(2).i16(5).i16(6).i16(0).i16(0).i32(42).bytes(Buffer.from([0]));
  s.handle(293, w.build());
  assert.equal(data.mounts[0].model, 42);
  const ride = { roleId: 7, action: 'ride', id: 'm', enable: true };
  assert.throws(() => s.records.mount(ride), /绑定/);
  const riding = s.records.mount({ ...ride, confirmBind: true });
  assert.deepEqual(sent[0], [181, new Writer().i32(325).string('m').string('1').string('').build()]);
  s.handle(76, new Writer().i32(1).string('m').i32(1).i32(1011).i32(1).build());
  await riding;
  assert.equal(data.mounts[0].riding, 1);
  const collection = s.records.mount({ roleId: 7, action: 'collection' });
  s.handle(990, new Writer().i32(1).i32(0).i32(1).i32(42).string('测试').i32(0).bytes(Buffer.from([0])).build());
  await collection;
  assert.equal(data.collection.entries[0].active, false);
  s.handle(991, new Writer().i32(2).i32(0).i32(42).bytes(Buffer.from([1])).build());
  assert.equal(data.collection.entries[0].active, true);
});

test('副本进度、目录缓存与按副本匹配招募回包', async t => {
  const { s, data, sent } = setup(t);
  const raid = action => s.records.raid({ roleId: 7, action, id: 'a' });
  const progress = raid('progress');
  assert.deepEqual(sent[0], command(299, 1));
  s.handle(277, new Writer().i32(1).string('a').string('').string('甲').i32(5).build());
  await progress;
  assert.equal(data.progress[0].progress, 5);
  const list = raid('list');
  s.handle(674, new Writer().i32(2).string('a').string('甲').i32(1).string('b').string('乙').i32(0).build());
  await list;
  assert.equal(raid('list').cached, true);
  assert.equal(sent.length, 2);
  const teams = raid('teams');
  s.handle(676, new Writer().string('b').i32(0).build());
  assert.equal(s.daily.state.pending, '查询招募队伍');
  s.handle(676, new Writer().string('a').i32(1).string('t').i32(9).string('队长').i32(90)
    .string('3/5').i32(1).i32(3).build());
  await teams;
  assert.equal(data.recruitment.rows[0].jobs, 3);
  const players = raid('players');
  s.handle(675, new Writer().string('a').i32(1).i32(8).string('成员').i32(90).string('侠客').i32(5).build());
  await players;
  assert.equal(data.recruitment.rows[0].detail, '侠客');
});

test('首次查询活力兼容模板后到，后续查询不沿用旧值确认', async t => {
  const { s, sent, data } = setup(t);
  const query = () => s.records.energy({ roleId: 7, action: 'query' });
  const task = query();
  assert.deepEqual(sent, [command(351, 4)]);
  const reply = multiple => s.handle(585, new Writer().i32(3000).i32(60).i32(0).i32(multiple).string('20').build());
  reply(0);
  assert.equal(s.daily.state.pending, '读取活力');
  s.handle(588, new Writer().i32(120).i32(300).i32(1).i32(2).i32(10).build());
  await task;
  assert.equal(data.energy.template.seconds, 10);
  const refresh = query();
  assert.deepEqual(sent[1], command(351, 3));
  s.handle(586, new Writer().i32(3000).i32(59).string('20').build());
  assert.equal(s.daily.state.pending, '读取活力');
  reply(1);
  await refresh;
  assert.throws(() => s.records.energy({ roleId: 7, action: 'start', amount: 50, income: 0 }), /普通倍率/);
  assert.equal(sent.length, 2);
});

test('活力挂机校验数量和角色，设置完成不等于开始，停止以服务器为准', async t => {
  const { s, sent, data } = setup(t);
  const start = (amount, roleId = 7) => s.records.energy({ roleId, action: 'start', income: 1, amount });
  const query = s.records.energy({ roleId: 7, action: 'query' });
  s.handle(588, new Writer().i32(120).i32(300).i32(1).i32(2).i32(10).build());
  s.handle(585, new Writer().i32(3000).i32(60).i32(0).i32(0).string('20').build());
  await query;
  assert.throws(() => start(50, 8), /角色/);
  assert.throws(() => start(100), /不足/);
  assert.throws(() => start(25), /参数/);
  status(s, 262144);
  assert.throws(() => start(50), /采集/);
  status(s, 0);
  const task = start(50);
  assert.deepEqual(sent.slice(1), [
    [46, new Writer().i32(351).i32(5).i32(0).i32(1).build()],
    [46, new Writer().i32(351).i32(5).i32(1).i32(1).build()],
    command(351, 1),
  ]);
  assert.equal(data.energy.running, false);
  s.handle(587, new Writer().i32(1).build());
  await task;
  assert.throws(() => start(50), /当前状态/);
  assert.throws(() => s.records.gather(gather), /挂机/);
  s.handle(586, new Writer().i32(3000).i32(58).string('20').build());
  assert.equal(data.energy.available, 58);
  const stop = s.records.energy({ roleId: 7, action: 'stop' });
  assert.deepEqual(sent.at(-1), command(351, 0));
  assert.equal(data.energy.running, true);
  s.handle(587, new Writer().i32(0).build());
  await stop;
  assert.equal(data.energy.running, false);
});

const gather = { roleId: 7, mapId: 1, npcId: 2, x: 1, y: 2, count: 2 };

function status(s, value) {
  s.handle(71, new Writer().i32(7).i32(value).string('').string('').string('').i16(0)
    .string('').string('').i32(0).i32(0).build());
}

test('连续采集只统计当前角色的完整周期，间隔内不重复发送', async t => {
  const { s, sent } = setup(t);
  assert.throws(() => s.records.gather({ ...gather, count: 0 }), /正整数/);
  const task = s.records.gather(gather);
  assert.throws(() => s.records.gather(gather), /等待/);
  status(s, 262144);
  status(s, 0);
  assert.equal(sent.length, 1);
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(sent.length, 2);
  status(s, 262144);
  status(s, 0);
  assert.equal((await task).done, 2);
  assert.equal(s.daily.state.pending, '');
});

test('切图或手动停止后取消下一次采集，不把开始消息当成完成', async t => {
  const { s, sent } = setup(t);
  const stopped = s.records.gather(gather);
  status(s, 262144);
  s.records.stopGather();
  assert.equal((await stopped).done, 0);
  status(s, 0);
  const switched = s.records.gather(gather);
  s.handle(85, new Writer().i32(2).string('新地图').i32(0).i32(0).i32(0).build());
  assert.equal((await switched).stopping, true);
  assert.equal(sent.length, 2);
  assert.equal(s.daily.state.collect, null);
});
