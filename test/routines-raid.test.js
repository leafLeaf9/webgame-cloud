import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { GameSession } from '../server/game/session.js';
import { raidTeamAction } from '../server/game/raid-team.js';
import { Writer } from '../server/game/codec.js';

function setup(t) {
  const s = new GameSession({});
  const sent = [];
  s.transport = { send: (cmd, payload) => sent.push([cmd, payload]), close() {} };
  s.state = 'online';
  s.selectedRole = { id: 7, name: '甲' };
  s.daily.state.map = { id: 1, x: 64, y: 32 };
  const data = s.records.data;
  data.routines = [{ id: 'task', title: '日常', mapId: 1, npcId: 8, x: 1, y: 2, count: 1, finished: 0 }];
  data.npcs = [{ id: 8, name: '使者', type: 1, x: 1, y: 2 }];
  const rows = [{ source: 'routines', id: 'task', npcId: 8 }];
  const run = options => s.records.runRoute({ roleId: 7, rows, accept: true, ...options });
  const raid = (panel, action, id) => s.records.raid({ roleId: 7, version: panel.version, action, id });
  t.after(() => s.dispose());
  return { s, sent, data, run, raid, info: data.raid };
}

function packet(op, a, b = 0, c = 0) {
  return [46, new Writer().i32(op).i32(a).i32(b).i32(c).build()];
}

function menu() {
  return new Writer().i32(8).string('使者').string('').string('').string('').i16(2)
    .string('其他').string('other').i16(1).string('').i16(0)
    .string('日常').string('task').i16(1).string('').i16(0).build();
}

function detail(action, cost = '') {
  return new Writer().i32(8).string('使者').string('').string('').string('task').string('日常').string('')
    .i16(action).string('').string('').i16(1).i16(20).string('').string('').string('').string('').string('使者')
    .i32(0).i32(0).i16(0).i32(0).string(cost).string('').i16(0).build();
}

function taskInfo() {
  return new Writer().string('task').i16(0).string('组').string('日常').string('').string('').string('使者')
    .string('20').string('').i16(1).i16(20).string('').string('').i32(0).i32(0).string('').string('').build();
}

test('日常按任务编号选择，确认接取与交付，忽略其他任务的删除', async t => {
  const { s, sent, run } = setup(t);
  const taking = run();
  await tick();
  assert.equal(sent[0][0], 22);
  s.handle(29, menu());
  await tick();
  assert.deepEqual(sent[1], [23, new Writer().i32(8).string('task').build()]);
  s.handle(30, detail(0));
  await tick();
  assert.equal(sent[2][0], 24);
  s.handle(39, new Writer().string('task').i32(0).build());
  await tick();
  assert.equal(s.daily.state.pending, '接取任务');
  s.handle(62, taskInfo());
  assert.equal((await taking).done, 1);
  const giving = run({ submit: true });
  await tick();
  assert.equal(sent.at(-1)[0], 22);
  s.handle(30, detail(1));
  await tick();
  s.handle(63, new Writer().string('other').build());
  assert.equal(s.daily.state.route.done, 0);
  s.handle(63, new Writer().string('task').build());
  assert.equal((await giving).done, 1);
  assert.equal(s.daily.state.route, null);
});

test('同一 NPC 接交每轮重新取对话，不超过剩余日常次数', async t => {
  const { s, data, sent, run } = setup(t);
  await assert.rejects(run({ repeat: 2 }), /同时勾选/);
  data.routines[0].count = 3;
  data.routines[0].finished = 1;
  let taking = true;
  const send = s.transport.send;
  s.transport.send = (cmd, body) => {
    send(cmd, body);
    if (cmd === 22) {
      s.handle(30, detail(taking ? 0 : 1));
    } else if (cmd === 24) {
      if (taking) {
        s.handle(62, taskInfo());
      } else {
        s.handle(63, new Writer().string('task').build());
      }
      taking = !taking;
    }
  };
  const result = await run({ repeat: 10, submit: true });
  assert.equal(result.done, 1);
  assert.deepEqual(sent.map(row => row[0]), [22, 24, 22, 24, 22, 24, 22, 24]);
  assert.equal(data.tasks.length, 0);
});

test('跨图等候 NPC 列表并按真实坐标飞行，读条结束不能代替到达', async t => {
  const { s, sent, data, run } = setup(t);
  data.routines[0].mapId = 2;
  const job = run({ fly: true });
  assert.deepEqual(sent[0], packet(171, 0));
  s.handle(168, new Writer().i32(1).string('村庄').i32(2).build());
  await tick();
  assert.deepEqual(sent[1], packet(172, 2));
  s.handle(85, new Writer().i32(2).string('村庄').i32(0).i32(0).i32(0).build());
  s.handle(22, new Writer().i16(640).i16(320).build());
  await tick();
  assert.equal(s.daily.state.pending, '等待地图加载');
  s.handle(28, new Writer().i16(1).i32(8).string('使者').i16(1).i16(1).i16(2)
    .string('').string('').i16(0).string('').build());
  await tick();
  assert.deepEqual(sent.at(-1), packet(169, 0, 1, 2));
  s.handle(166, new Writer().i32(1).build());
  await tick();
  assert.equal(s.daily.state.pending, '飞行');
  s.handle(22, new Writer().i16(64).i16(32).build());
  await tick();
  assert.equal(sent.at(-1)[0], 22);
  s.handle(30, detail(0, '消耗声望'));
  await assert.rejects(job, /消耗/);
  assert.equal(sent.at(-1)[0], 22);
  assert.equal(s.daily.state.pending, '');
});

test('次数用尽跳过，未知任务、非队长、手动停止和战斗都不继续执行', async t => {
  const { s, data, sent, run } = setup(t);
  await assert.rejects(run({ rows: [{ source: 'routines', id: 'other', npcId: 8 }] }), /目标/);
  data.routines[0].finished = 1;
  await run();
  data.routines[0].finished = 0;
  data.group = [{ id: 9 }, { id: 7 }];
  await assert.rejects(run(), /队长/);
  data.group = [];
  assert.equal(sent.length, 0);
  const immediate = run();
  s.records.stopRoute();
  assert.equal((await immediate).stopped, true);
  assert.deepEqual(sent, []);
  const job = run();
  await tick();
  s.records.stopRoute();
  s.handle(29, menu());
  assert.equal((await job).stopped, true);
  const again = run();
  await tick();
  s.handle(42, new Writer().i16(1).build());
  assert.equal((await again).stopped, true);
  assert.deepEqual(sent.map(row => row[0]), [22, 22]);
});

test('帮会任务按页签匹配，保留物品、声望和消耗', async t => {
  const { s, data, sent } = setup(t);
  const job = s.records.task({ roleId: 7, action: 'guild', tab: 3 });
  assert.deepEqual(sent[0], packet(238, 0, 0, 3));
  s.handle(662, new Writer().i16(0).i32(0).i16(0).build());
  assert.equal(s.daily.state.pending, '查询帮会任务');
  s.handle(662, new Writer().i16(3).i32(0).i16(1).string('task').string('补给').string('30').string('村')
    .string('使者').i32(8).i32(1).i16(1).i16(2).i16(1).i16(0).i16(1).string('0').string('')
    .i32(5).i32(8).i16(1).i32(1).i32(2).string('花').string('').string('材料')
    .i32(20).i32(10).string('').i32(1500).build());
  await job;
  assert.equal(data.guildTasks[3][0].costRep, 1500);
  assert.equal(data.guildTasks[3][0].rewards[0].count, 2);
  assert.deepEqual(data.guildTasks[0], []);
});

function roster(...ids) {
  const w = new Writer().string('a').string('b').i32(5).i32(ids.length);
  for (const id of ids) {
    w.i32(id).string('成员' + id).i32(80).string('侠客');
  }
  return w.build();
}

test('刷新团队不阻塞，保留旧名单直到服务端推送新名单', t => {
  const { s, sent, data } = setup(t);
  s.handle(270, roster(7));
  const result = raidTeamAction(s.records, { roleId: 7, action: 'refresh' });
  assert.deepEqual(sent[0], packet(299, 0));
  assert.equal(result.sent, true);
  assert.equal(s.daily.state.pending, '');
  assert.equal(data.raidTeam.refreshRequested, true);
  assert.equal(data.raidTeam.members.length, 1);
  s.handle(270, roster(7, 8));
  assert.equal(data.raidTeam.refreshRequested, false);
  assert.equal(data.raidTeam.members.length, 2);
});

test('帮会任务列明声望消耗时不自动接取', async t => {
  const { s, sent, data, run } = setup(t);
  data.guildTasks[3] = [{ ...data.routines[0], costRep: 5 }];
  const job = run({ rows: [{ source: 'guild', tab: 3, id: 'task', npcId: 8 }] });
  await tick();
  s.handle(30, detail(0));
  await assert.rejects(job, /消耗声望/);
  assert.deepEqual(sent.map(row => row[0]), [22]);
  assert.equal(data.dialog.label, '接取任务');
});

test('创建副本团队、审批、移交、退出不改动普通队伍，非团长不能邀请或移人', async t => {
  const { s, sent, data } = setup(t);
  const act = (action, id, accept) => raidTeamAction(s.records, { roleId: 7, action, id, accept });
  data.group = [{ id: 7 }, { id: 10 }];
  const creating = act('create');
  assert.deepEqual(sent.at(-1), packet(289, 0));
  s.handle(270, roster(7));
  await creating;
  s.handle(271, new Writer().i32(8).string('乙').string('侠客').i32(80).build());
  act('review', 8, true);
  assert.deepEqual(sent.at(-1), packet(294, 8, 1));
  assert.throws(() => act('review', 8, true));
  s.handle(270, roster(7, 8));
  const transfer = act('transfer', 8);
  assert.deepEqual(sent.at(-1), packet(293, 8));
  s.handle(270, roster(8, 7));
  await transfer;
  assert.throws(() => act('kick', 8));
  assert.throws(() => act('invite', 10));
  const leave = act('leave');
  s.handle(274, Buffer.alloc(0));
  await leave;
  assert.deepEqual(data.raidTeam.members, []);
  assert.deepEqual(data.group, [{ id: 7 }, { id: 10 }]);
});

test('同进度查询使用实例编号，申请入团仅允许当前结果中的团队', async t => {
  const { s, sent, data } = setup(t);
  const act = (action, id, teamId) => raidTeamAction(s.records, { roleId: 7, action, id, teamId });
  s.handle(277, new Writer().i32(1).string('raid').string('inst').string('副本').i32(50).build());
  assert.throws(() => act('same', 'raid'));
  const same = act('same', 'inst');
  assert.deepEqual(sent[0], [181, new Writer().i32(304).string('inst').string('0').string('0').build()]);
  s.handle(278, new Writer().string('team').i32(8).string('乙').i32(90).string('侠客').i32(1).i32(5).build());
  await same;
  assert.throws(() => act('join', 8, 'old'));
  act('join', 8, 'team');
  assert.deepEqual(sent[1], [181, new Writer().i32(290).string('team').string('0').string('0').build()]);
  assert.equal(data.raidTeam.members.length, 0);
});

test('副本邀请仅能回复最新一条，招募列表过期后不能继续邀请', t => {
  const { s, sent, data } = setup(t);
  const reply = teamId => raidTeamAction(s.records, { roleId: 7, action: 'reply', teamId, id: 9, accept: false });
  s.handle(272, new Writer().string('a').string('9').string('乙').build());
  s.handle(272, new Writer().string('b').string('9').string('乙').build());
  assert.throws(() => reply('a'));
  reply('b');
  assert.deepEqual(sent[0], [181, new Writer().i32(295).string('b').string('0').string('9').build()]);
  assert.throws(() => reply('b'));
  s.handle(270, roster(7));
  data.raids = [{ id: 'raid' }];
  s.handle(675, new Writer().string('raid').i32(1).i32(8).string('成员').i32(90).string('侠客').i32(0).build());
  const invite = () => raidTeamAction(s.records, { roleId: 7, action: 'invite', id: 8 });
  invite();
  assert.deepEqual(sent.at(-1), packet(292, 8));
  s.handle(675, new Writer().string('raid').i32(0).build());
  assert.throws(invite);
});

function entry() {
  return new Writer().string('副本').i16(30).i32(1).i32(2)
    .string('').string('甲').string('乙').string('第一关').string('1').string('0').build();
}

test('从 NPC 确认进入副本，进度表与准备状态同步，旧入场按钮不可复用', async t => {
  const { s, data, sent, raid, info } = setup(t);
  const talk = s.records.talk({ roleId: 7, mapId: 1, npcId: 8 });
  s.handle(92, new Writer().i32(8).string('入场').string('确认？').string('entry')
    .i32(1).string('确定').string('yes').build());
  await talk;
  const next = s.records.respond({ roleId: 7, version: data.dialog.version, option: 0 });
  assert.deepEqual(sent[1], [76, new Writer().i32(8).string('entry').string('yes').string('').build()]);
  s.handle(235, entry());
  assert.equal((await next).command, 235);
  const old = info.entry;
  s.handle(237, new Writer().string('乙').build());
  assert.deepEqual(old.ready, ['乙']);
  assert.deepEqual(old.cells, [['第一关', '1', '0']]);
  raid(old, 'ready');
  assert.deepEqual(sent.at(-1), packet(251, 1));
  assert.throws(() => raid(old, 'ready'));
  s.handle(236, Buffer.alloc(0));
  s.handle(235, entry());
  assert.throws(() => raid(old, 'decline'));
  raid(info.entry, 'decline');
  assert.deepEqual(sent.at(-1), packet(251, 2));
});

test('副本主支线同编号互不覆盖，忽略其他副本推送与过期关闭', t => {
  const { s, info } = setup(t);
  const goal = (main, state) => new Writer().i32(main).i32(1).string('目标').i32(3).i32(state).build();
  s.handle(680, new Writer().string('a').i32(0).i32(2).bytes(goal(1, 4)).bytes(goal(0, 1)).build());
  const push = (id, op) => s.handle(678, new Writer().string(id).i32(op).bytes(goal(1, 3)).build());
  push('b', 3);
  push('a', 2);
  assert.deepEqual(info.active.goals.map(row => row.state), [3, 1]);
  push('a', 3);
  s.handle(679, new Writer().string('b').build());
  assert.equal(info.active.goals.length, 1);
  s.handle(679, new Writer().string('a').build());
  assert.equal(info.active, null);
});

test('结算只选一次宝箱，不发送付费查看，最终回包显示奖励', t => {
  const { s, info, raid, sent } = setup(t);
  const bonus = phase => new Writer().i32(phase).i32(3).i32(90).string('10')
    .string('').string('材料').string('说明').string('5').string('').string('甲').i16(1)
    .string('').string('奖励').string('2').i32(phase === 1 ? -1 : 0).i32(0).build();
  s.handle(735, bonus(1));
  assert.throws(() => raid(info.bonus, 'box', 4));
  raid(info.bonus, 'box', 0);
  assert.deepEqual(sent, [packet(825, 0)]);
  assert.throws(() => raid(info.bonus, 'box', 1));
  s.handle(735, bonus(3));
  assert.equal(info.bonus.self.boxes[0].description, '奖励');
  assert.throws(() => raid(info.bonus, 'box', 0));
});

test('挑战读取奖励和消耗，限制翻页，自动挑战按服务端报告计次与停止', t => {
  const { s, info, raid, sent } = setup(t);
  s.handle(763, new Writer().i32(1).i32(6).string('第一关').string('').i32(0).i32(1).i16(0)
    .string('银两').string('活力').i32(0).i16(-1).build());
  assert.equal(info.levels.rows[0].cost, '活力');
  assert.throws(() => raid(info.levels, 'previous'));
  raid(info.levels, 'openAuto');
  const update = n => s.handle(764, new Writer().i32(6).i16(n).i32(10).string(n ? '战报' : '').build());
  update(0);
  raid(info.auto, 'startAuto');
  update(1);
  assert.equal(info.levels.rows[0].done, 1);
  raid(info.auto, 'stopAuto');
  update(0);
  assert.throws(() => raid(info.levels, 'challenge', 6));
  assert.deepEqual(sent, [packet(827, 5), packet(827, 1), packet(827, 2)]);
});

test('修行塔只允许免费切换与刷新，扫荡倒计时期间仅可停止', t => {
  const { s, info, raid, sent } = setup(t);
  s.handle(790, new Writer().i32(0).i32(11).i32(0).i32(0).i32(1).i32(300).i32(15).build());
  assert.throws(() => raid(info.tower, 'refresh'));
  assert.throws(() => raid(info.tower, 'switch'));
  raid(info.tower, 'sweep');
  s.handle(792, new Writer().i32(60).build());
  assert.throws(() => raid(info.tower, 'climb'));
  raid(info.tower, 'stopSweep');
  assert.deepEqual(sent, [packet(834, 5), packet(834, 6)]);
});
