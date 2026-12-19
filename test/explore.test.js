import test from 'node:test';
import assert from 'node:assert/strict';
import { GameSession } from '../server/game/session.js';
import { Reader, Writer } from '../server/game/codec.js';
import { readDialog, dialogCommand } from '../server/game/dialog.js';

function setup(t) {
  const s = new GameSession({});
  const sent = [];
  s.transport = { send: (command, data) => sent.push([command, data]), close() {} };
  s.state = 'online';
  s.selectedRole = { id: 7, name: '角色' };
  s.daily.state.map = { id: 1, name: '村庄', x: 64, y: 32 };
  t.after(() => s.dispose());
  return { s, sent, data: s.records.data };
}

test('可接任务隐藏无地点记录，帮会和个人日常各自保留', t => {
  const { s, data } = setup(t);
  s.handle(121, new Writer().i16(2).i32(8).string('甲').i16(1).i16(1).i16(2).string('村庄')
    .i32(9).string('乙').i16(0).i16(0).i16(0).string('').build());
  assert.deepEqual(data.available.map(row => row.id), [8]);
  data.routines = [{ id: '1' }];
  s.handle(123, new Writer().i16(1).string('2').i16(1).string('巡逻').string('30级').string('村庄').string('甲')
    .i32(8).i32(1).i16(1).i16(2).i16(3).i16(2).i16(1).build());
  assert.equal(data.routines[0].id, '1');
  assert.equal(data.guildRoutines[0].npcId, 8);
  assert.equal(data.guildRoutines[0].team, true);
});

test('世界地图按编号匹配，异步详情不能串到当前选择', async t => {
  const { s, sent, data } = setup(t);
  const opened = s.daily.world();
  assert.equal(sent[0][1].readInt32BE(), 315);
  s.handle(290, new Writer().i16(2).i16(1).i16(2).i16(3).i16(0).i16(2)
    .i16(2).i16(3).i16(4).i16(1).i16(0).build());
  await opened;
  assert.throws(() => s.daily.mapDetail(77), /世界地图/);
  const reading = s.daily.mapDetail(2);
  assert.equal(sent[1][1].readInt32BE(), 316);
  s.handle(291, new Writer().i16(1).string('村庄').string('').i32(0).string('').i16(0).build());
  assert.equal(s.daily.state.pending, '查询地图 2');
  s.handle(291, new Writer().i16(2).string('山林').string('10').i32(1).string('野外').i16(1)
    .string('山狼').i32(1).string('物理').string('15').i32(1).i32(0).string('').string('').build());
  await reading;
  s.handle(289, new Writer().i32(2).i32(1).build());
  assert.equal(data.world[1].state, 1);
  assert.equal(data.world[1].detail.monsters[0].name, '山狼');
  s.disconnect();
  assert.equal(s.records.data.world.length, 0);
});

function detail(action, equipment = 0, hide = 0) {
  return new Writer().i32(8).string('甲').string('').string('').string('t').string('巡逻').string('对话')
    .i16(action).string('描述').string('').i16(1).i16(20).string('条件').string('').string('').string('').string('乙')
    .i32(0).i32(1).i32(12).i32(5).string('材料').string('').string('说明').i16(0)
    .i16(hide).i32(0).string('消耗说明').string('').i16(equipment).build();
}

test('交谈仅限身旁 NPC，任务列表选择、交付选奖、禁止过期对话重放', async t => {
  const { s, sent, data } = setup(t);
  const input = { roleId: 7, npcId: 8, mapId: 1 };
  data.npcs = [{ id: 8, type: 1, x: 50, y: 2 }];
  assert.throws(() => s.records.talk(input), /身旁/);
  data.npcs[0].x = 1;
  const start = s.records.talk(input);
  s.handle(29, new Writer().i32(8).string('甲').string('').string('').string('您好')
    .i16(1).string('巡逻').string('t').i16(1).string('').i16(0).build());
  await start;
  const select = s.records.respond({ roleId: 7, option: 0, version: data.dialog.version });
  assert.deepEqual(sent[1], [23, new Writer().i32(8).string('t').build()]);
  s.handle(30, detail(1));
  await select;
  const submit = { roleId: 7, version: data.dialog.version, reward: 12 };
  assert.equal(data.dialog.cost, '消耗说明');
  assert.throws(() => s.records.respond({ ...submit, reward: 999 }), /奖励/);
  const finish = s.records.respond(submit);
  assert.deepEqual(sent[2], [24, new Writer().i32(8).string('t').i16(1).i16(1).string('12').build()]);
  assert.throws(() => s.records.respond(submit), /已更新/);
  s.handle(63, new Writer().string('other').build());
  assert.equal(s.daily.state.pending, '交付任务');
  s.handle(63, new Writer().string('t').build());
  await finish;
  assert.equal(s.daily.state.pending, '');
});

test('接取与继续使用不同动作，装备上交和不可接任务不展示操作', () => {
  for (const action of [0, 2]) {
    const row = readDialog(30, new Reader(detail(action)));
    const expected = new Writer().i32(8).string('t').i16(action).i16(0).string('').build();
    assert.deepEqual(dialogCommand(row, {})[1].build(), expected);
  }
  for (const packet of [detail(1, 1), detail(0, 0, 1)]) {
    assert.throws(() => dialogCommand(readDialog(30, new Reader(packet)), {}), /没有可执行/);
  }
});

test('分支选项只使用服务器提供的值，切图后对话失效', t => {
  const { s, data } = setup(t);
  s.handle(105, new Writer().i32(8).string('').string('选项').string('tag').i32(1).string('task')
    .string('选一').string('a').build());
  const dialog = data.dialog;
  assert.deepEqual(dialogCommand(dialog, { option: 0 })[1].build(),
    new Writer().i32(8).string('tag').string('a').string('task').build());
  s.handle(85, new Writer().i32(2).string('山林').i32(0).i32(0).i32(0).build());
  assert.equal(data.dialog, null);
});

test('宠物出战必须确认绑定，指定宠物回包后才确认，断开后停止等待', async t => {
  const { s, data, sent } = setup(t);
  data.pets = [{ id: 'a', state: 0, bind: 0 }];
  const input = { roleId: 7, id: 'a', battle: true };
  assert.throws(() => s.records.pet(input), /绑定/);
  const start = s.records.pet({ ...input, confirmBind: true });
  assert.deepEqual(sent[0], [181, new Writer().i32(62).string('a').string('0').string('0').build()]);
  s.handle(76, new Writer().i32(2).string('a').i32(2).i32(1012).i32(1).i32(49).i32(1).build());
  await start;
  assert.equal(data.pets[0].bind, 1);
  const stop = s.records.pet({ ...input, battle: false });
  assert.equal(sent[1][1].readInt32BE(), 63);
  s.disconnect();
  await assert.rejects(stop, /断开/);
});

test('队伍创建与退出等待成员或退队消息，拒绝过期角色', async t => {
  const { s, data, sent } = setup(t);
  await assert.rejects(s.records.group({ roleId: 9, action: 'create' }), /角色/);
  const create = s.records.group({ roleId: 7, action: 'create' });
  assert.equal(sent[0][1].readInt32BE(), 47);
  s.handle(67, new Writer().string('').i32(7).i32(1).i32(7).string('队长').string('').string('帮会')
    .i16(0).i16(0).i32(1).string('').string('').string('').string('').i32(80).string('侠客')
    .i16(1).string('').string('').string('').i32(0).string('').i16(0).string('').i32(0)
    .string('').i32(0).string('').i32(0).build());
  await create;
  assert.equal(data.group[0].job, '侠客');
  const exit = s.records.group({ roleId: 7, action: 'exit' });
  assert.equal(sent[1][1].readInt32BE(), 49);
  s.handle(70, Buffer.alloc(0));
  await exit;
  assert.equal(data.group.length, 0);
});

test('采集只响应自己角色的状态，别人的采集推送不能确认或结束本次操作', async t => {
  const { s, data, sent } = setup(t);
  data.npcs = [{ id: 9, type: 5, x: 1, y: 2 }];
  const input = { roleId: 7, mapId: 1, npcId: 9, x: 1, y: 2 };
  const status = (id, value) => new Writer().i32(id).i32(value).string('').string('').string('')
    .i16(0).string('').string('').i32(0).i32(0).build();
  const started = s.records.gather(input);
  assert.deepEqual(sent[0], [22, new Writer().i32(9).build()]);
  s.handle(71, status(8, 65536));
  assert.equal(data.gathering, null);
  s.handle(72, new Writer().i32(2).bytes(status(7, 262144)).bytes(status(8, 0)).build());
  await started;
  assert.equal(data.gathering, '采药');
  assert.throws(() => s.records.gather(input), /未采集/);
  s.handle(71, status(7, 0));
  assert.equal(data.gathering, null);
});
