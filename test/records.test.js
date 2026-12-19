import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { GameSession } from '../server/game/session.js';
import { Writer } from '../server/game/codec.js';
import { money } from '../web/money.js';

function setup(t) {
  const s = new GameSession({});
  const sent = [];
  s.transport = {
    send(code, data) {
      sent.push([code, data.toString('hex')]);
    },
    close() {},
  };
  s.state = 'online';
  t.after(() => s.dispose());
  return { s, sent, data: s.records.data };
}

function pack(w) {
  const data = deflateSync(w.build());
  return new Writer().u16(data.length).bytes(data).build();
}

test('角色和宠物属性增量分开处理，金额按锭两文展示', t => {
  const { s, data } = setup(t);
  const role = new Writer().i32(11).i32(0).i32(0).string('角色').string('').string('帮会').i32(0)
    .string('男').string('侠客').bytes(Buffer.alloc(10)).string('100').string('200').i16(95)
    .i32(90).i32(150).i32(100).i32(100).i32(0).i32(100).i32(12034050).i32(15000).i32(1).i32(0)
    .bytes(Buffer.alloc(8 + 10 * 4 + 8 + 16)).i32(4).i32(80);
  s.handle(20, role.build());
  assert.equal(data.character.level, 95);
  assert.equal(data.character.skillPoints, 4);
  assert.equal(money(data.character.silver), '12锭34两50文');
  assert.equal(money(data.character.silverNote), '15两');
  data.pets = [{ id: 'abc', hp: 20 }];
  s.handle(76, new Writer().i32(2).string('abc').i32(1).i32(1).i32(30).build());
  s.handle(93, new Writer().i32(0).string('11').i32(1).i32(7).string('12345678901').build());
  assert.equal(data.pets[0].hp, 30);
  assert.equal(data.character.hp, 90);
  assert.equal(data.character.exp, '12345678901');
  s.handle(79, new Writer().string('abc').build());
  assert.equal(data.pets.length, 0);
});

test('角色技能按组追加，宠物同编号技能独立，退出后清空', t => {
  const { s } = setup(t);
  function skills(owner, id) {
    const w = new Writer().i16(owner === '11' ? 0 : 1).string(owner).i16(1);
    return pack(w.i32(id).string('心法').i16(1).i16(80).string('').i16(1).i32(12).i16(3).string('技能')
      .i16(0).string('说明').i16(0).i32(110).i32(120).string('消耗').string('').i16(1).i16(10));
  }
  s.handle(224, skills('11', 1));
  s.handle(224, skills('11', 2));
  s.handle(224, skills('abc', 1));
  assert.equal(s.records.skills.length, 3);
  assert.equal(s.records.skills[0].ranks[0].current, 110);
  s.handle(80, new Writer().i16(0).string('11').i32(1).i32(-1).i16(0).i16(80).build());
  assert.deepEqual(s.records.skills.map(row => row.owner), ['player', 'abc']);
  s.disconnect();
  assert.equal(s.records.skills.length, 0);
});

test('好友压缩列表排除黑名单，增量更新和删除只影响目标', t => {
  const { s, data } = setup(t);
  function friend(id, type, online) {
    return new Writer().i32(id).string('好友').string('刺客').i32(120).i16(online).string('皇城').string('')
      .i16(type).string('').i32(900).string('').string('').string('备注').string('').build();
  }
  s.handle(107, pack(new Writer().i16(2).bytes(friend(1, 1, 0)).bytes(friend(2, 0, 0))));
  s.handle(113, friend(1, 1, 1));
  assert.equal(data.friends.length, 1);
  assert.equal(data.friends[0].online, true);
  s.handle(114, new Writer().i32(1).i16(1).build());
  assert.equal(data.friends.length, 0);
});

test('日常任务显示地图编号与坐标，切图时清理旧地图 NPC', t => {
  const { s, data } = setup(t);
  const task = new Writer().i16(1).string('t').i16(0).string('任务').string('55').string('皇城').string('任务人')
    .i32(20).i32(13).i16(30).i16(100).i16(3).i16(1).i16(1);
  s.handle(122, pack(task));
  assert.equal(data.routines[0].mapId, 13);
  assert.equal(data.routines[0].finished, 1);
  const npc = new Writer().i16(1).i32(20).string('任务人').i16(1).i16(30).i16(100).string('').string('').i16(0);
  s.handle(28, npc.string('指引').build());
  assert.equal(data.npcs[0].x, 30);
  s.handle(85, new Writer().i32(3).string('新月村').i32(0).i32(0).i32(0).build());
  assert.equal(data.npcs.length, 0);
});

test('活动和首领数据按官方字段读取，60 秒内不重复请求首领', async t => {
  const { s, sent, data } = setup(t);
  const activities = s.daily.activities();
  s.handle(184, new Writer().i16(1).i32(2).string('活动').string('皇城').string('全天').i32(5).string('说明').build());
  await activities;
  assert.equal(data.activities[0].place, '皇城');
  const bosses = s.daily.bosses();
  s.handle(673, new Writer().i16(1).i32(1).string('首领').string('皇城').i32(10).i16(1).string('-1').string('').build());
  await bosses;
  assert.equal(data.bosses[0].available, true);
  assert.throws(() => s.daily.bosses(), /秒后/);
  assert.deepEqual(sent, [[46, '000000b6000000010000000100000001'], [46, '0000028c000000000000000000000000']]);
});

test('邮箱分批合并、正文按箱号与编号确认，附件仅展示，断线清空', async t => {
  const { s, sent, data } = setup(t);
  const header = new Writer().i32(17).string('来信者').i32(99).string('标题').string('').i32(2)
    .string('今天').i16(0).i16(0).build();
  const pending = s.daily.inbox();
  s.handle(185, new Writer().i16(1).bytes(header).i16(0).build());
  await pending;
  s.handle(186, new Writer().i16(0).bytes(header).build());
  s.handle(185, new Writer().i16(1).bytes(header).i16(1).build());
  assert.equal(data.letters.length, 2);
  await assert.rejects(s.records.read(18, 1), /选择邮件/);
  const opened = s.records.read(17, 0);
  const letter = box => new Writer().i32(17).string('来信者').i32(99).string('标题').string('内容')
    .i16(box).i32(7).i16(2).i32(1000).i16(0).i16(1).i16(1).i16(5).i16(1).string('鲜花').string('说明')
    .string('').string('').string('').i32(0).i32(0).i32(0).string('实例').build();
  s.handle(188, letter(1));
  assert.equal(s.waiters.size, 1);
  s.handle(188, letter(0));
  const result = await opened;
  assert.equal(result.items[0].count, 5);
  assert.equal(data.letters[0].read, true);
  assert.equal(JSON.stringify(data).includes('内容'), false);
  assert.equal(JSON.stringify(result).includes('实例'), false);
  assert.deepEqual(sent, [[46, '00000112000000000000000000000000'], [186, '000000110000']]);
  s.handle(187, new Writer().i32(17).i16(1).build());
  assert.equal(data.letters.length, 1);
  s.disconnect();
  assert.equal(s.records.data.letters.length, 0);
});
