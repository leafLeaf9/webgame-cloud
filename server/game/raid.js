import { list } from './record-fields.js';
import { Writer } from './codec.js';
import { plainText } from './parsers.js';

// 副本入场表的第一行是队员名，第一列是关卡名。准备状态另由 S237 逐人推送。
function readEntry(r) {
  const title = plainText(r.string());
  const seconds = r.i16();
  const rows = r.i32();
  const columns = r.i32();
  const cells = [];
  if (rows < 0 || columns < 0 || (rows + 1) * (columns + 1) > r.remaining / 2) {
    throw new Error('副本进度表大小异常');
  }
  for (let i = 0; i <= rows; i++) {
    cells.push(Array.from({ length: columns + 1 }, () => plainText(r.string())));
  }
  const members = cells.shift().slice(1);
  return { title, expires: Date.now() + seconds * 1000, members, cells, ready: [] };
}

function readGoal(r) {
  const main = r.i32() === 1;
  const id = r.i32();
  const text = plainText(r.string());
  const minutes = r.i32();
  const state = r.i32();
  return { main, id, text, state, expires: state === 4 && minutes > 0 ? Date.now() + minutes * 60000 : 0 };
}

function readBonus(r) {
  const phase = r.i32();
  const grade = r.i32();
  const score = r.i32();
  const cost = plainText(r.string());
  r.string();
  const fixed = { name: plainText(r.string()), description: plainText(r.string()), count: r.string() };
  const member = () => {
    r.string();
    const name = plainText(r.string());
    const boxes = [];
    const count = r.i16();
    for (let i = 0; i < count; i++) {
      r.string();
      boxes.push({ description: plainText(r.string()), count: r.string() });
    }
    return { name, boxes, selected: r.i32() };
  };
  const self = member();
  const others = [];
  const count = r.i32();
  for (let i = 0; i < count; i++) {
    others.push(member());
  }
  return { phase, grade, score, cost, fixed, self, others };
}

function readLevels(r) {
  const count = r.i32();
  const rows = [];
  for (let i = 0; i < count; i++) {
    const id = r.i32();
    const title = plainText(r.string());
    r.string();
    const done = r.i32();
    const total = r.i32();
    const passed = r.i16() !== 0;
    // 按官方面板实际的“奖励、消耗”两栏顺序读取。
    rows.push({ id, title, done, total, passed, reward: plainText(r.string()), cost: plainText(r.string()) });
  }
  return { rows, page: r.i32(), edge: r.i16() };
}

export function receiveRaid(records, command, r) {
  const s = records.session;
  const data = records.data;
  const raid = data.raid;
  const version = ++records.raidVersion;
  switch (command) {
    case 277: {
      const rows = list(r, r.i32(), () => {
        const id = r.string();
        const instance = r.string();
        return { id, instance, name: plainText(r.string()), progress: r.i32() };
      });
      r.end();
      data.progress = rows;
      data.raidTeam.match = null;
      break;
    }
    case 674: {
      const rows = list(r, r.i32(), () => ({ id: r.string(), name: plainText(r.string()), players: r.i32() }));
      r.end();
      data.raids = rows;
      data.recruitment = null;
      records.raidRefreshAt = Date.now() + 300000;
      break;
    }
    case 675:
    case 676: {
      const id = r.string();
      const teams = command === 676;
      const rows = list(r, r.i32(), () => {
        const teamId = teams ? r.string() : null;
        const id = r.i32();
        const name = plainText(r.string());
        const level = r.i32();
        const detail = plainText(r.string());
        const progress = r.i32();
        const jobs = teams ? r.i32() : null;
        return { id, teamId, name, level, detail, progress, jobs };
      });
      r.end();
      if (data.raids?.some(row => row.id === id)) {
        data.recruitment = { id, teams, rows };
      }
      break;
    }
    case 235: {
      const entry = readEntry(r);
      r.end();
      raid.entry = { ...entry, version };
      raid.bonus = null;
      s.log('info', '等待副本入场确认 · ' + entry.title, 'daily');
      break;
    }
    case 236:
      raid.entry = null;
      break;
    case 237: {
      const name = plainText(r.string());
      if (raid.entry?.members.includes(name) && !raid.entry.ready.includes(name)) {
        raid.entry.ready.push(name);
      }
      break;
    }
    case 680: {
      const id = r.string();
      r.i32();
      const count = r.i32();
      const goals = [];
      for (let i = 0; i < count; i++) {
        goals.push(readGoal(r));
      }
      r.end();
      raid.active = { id, goals };
      raid.entry = null;
      raid.bonus = null;
      break;
    }
    case 678: {
      const id = r.string();
      const remove = r.i32() === 3;
      const goal = readGoal(r);
      r.end();
      if (!raid.active && !remove) {
        raid.active = { id, goals: [] };
      }
      if (raid.active?.id === id) {
        const goals = raid.active.goals;
        const index = goals.findIndex(g => g.id === goal.id && g.main === goal.main);
        if (remove && index !== -1) {
          goals.splice(index, 1);
        } else if (!remove) {
          goals[index === -1 ? goals.length : index] = goal;
        }
      }
      break;
    }
    case 679:
      if (r.string() === raid.active?.id) {
        raid.active = null;
      }
      break;
    case 735: {
      const bonus = readBonus(r);
      r.end();
      raid.bonus = { ...bonus, version };
      if (bonus.phase === 3) {
        s.log('success', '副本结算 · 评分 ' + bonus.score + ' · ' + bonus.fixed.name, 'daily');
      }
      break;
    }
    case 763: {
      const levels = readLevels(r);
      r.end();
      raid.levels = { ...levels, version };
      break;
    }
    case 764: {
      const id = r.i32();
      const running = r.i16() !== 0;
      const seconds = r.i32();
      const report = plainText(r.string());
      r.end();
      if (raid.levels) {
        raid.levels.sent = false;
      }
      raid.auto = { id, running, expires: Date.now() + seconds * 1000, report, version };
      if (report) {
        const row = raid.levels?.rows.find(item => item.id === id);
        if (row) {
          row.done++;
          row.passed = true;
        }
        s.log('info', report, 'daily');
      }
      break;
    }
    case 790: {
      const tower = {
        index: r.i32(), floor: r.i32(), freeSwitch: r.i32(), freeRefresh: r.i32(),
        sweep: r.i32() !== 0, income: r.i32(), next: r.i32(),
      };
      r.end();
      raid.tower = { ...tower, version, expires: raid.tower?.expires || 0 };
      break;
    }
    case 792: {
      const seconds = r.i32();
      if (raid.tower) {
        raid.tower.expires = Date.now() + seconds * 1000;
        raid.tower.version = version;
        raid.tower.sent = false;
      }
      break;
    }
  }
  s.emit('records', { command });
}

function operateRaid(records, { roleId, action, version, id }) {
  records.checkAction(roleId);
  const s = records.session;
  const { entry, bonus, levels, auto, tower } = records.data.raid;
  const valid = panel => panel && panel.version === version && !panel.sent;
  const send = (panel, code, op, a = 0, b = 0) => {
    if (!valid(panel) || s.inBattle) {
      throw new Error('当前状态不能操作，请查看最新副本面板');
    }
    s.send(46, new Writer().i32(code).i32(op).i32(a).i32(b));
    // 同一轮入场确认、选箱等操作只能提交一次，不用发送成功代替结算。
    panel.sent = true;
    s.emit('records');
    s.log('info', '已提交副本操作，等待服务器更新', 'daily');
    return { sent: true };
  };
  if (['ready', 'decline'].includes(action) && entry && entry.expires > Date.now()) {
    if (!entry.ready.includes(s.selectedRole.name)) {
      return send(entry, 251, action === 'ready' ? 1 : 2);
    }
  }
  if (action === 'box' && bonus?.phase === 1 && Number.isInteger(id) && id >= 0 && id < 4) {
    return send(bonus, 825, id);
  }
  if (valid(levels) && !auto?.running) {
    const row = levels.rows.find(item => item.id === id);
    if (action === 'challenge' && row && row.done < row.total) {
      return send(levels, 827, 0, levels.page, id);
    }
    if (action === 'previous' && levels.page > 0 && levels.edge !== -1) {
      return send(levels, 827, 3);
    }
    if (action === 'next' && [-1, 0].includes(levels.edge)) {
      return send(levels, 827, 4);
    }
    if (action === 'openAuto') {
      return send(levels, 827, 5);
    }
  }
  if (valid(auto) && action === (auto.running ? 'stopAuto' : 'startAuto')) {
    return send(auto, 827, auto.running ? 2 : 1);
  }
  if (valid(tower)) {
    if (tower.expires > Date.now()) {
      if (action === 'stopSweep') {
        return send(tower, 834, 6);
      }
    } else if (action === 'sweep' && tower.sweep) {
      return send(tower, 834, 5);
    } else if (action === 'climb') {
      return send(tower, 834, 4);
    } else if (action === 'switch' && tower.freeSwitch > 0) {
      return send(tower, 834, 0);
    } else if (action === 'refresh' && tower.freeRefresh > 0) {
      return send(tower, 834, 2);
    }
  }
  throw new Error('副本操作已过期、次数不足或状态不允许');
}

export function raidAction(records, input) {
  const { roleId, action, id } = input;
  if (!['progress', 'list', 'teams', 'players'].includes(action)) {
    return operateRaid(records, input);
  }
  if (action === 'progress') {
    const packet = [46, new Writer().i32(299).i32(1).i32(0).i32(0)];
    return records.perform('查询副本进度', roleId, packet, event => event.command === 277);
  }
  if (action === 'list') {
    // 官方招募面板的副本目录缓存五分钟，不影响按副本查询报名情况。
    if (records.data.raids && Date.now() < records.raidRefreshAt) {
      records.checkAction(roleId);
      return { cached: true };
    }
    const packet = [46, new Writer().i32(655).i32(0).i32(0).i32(0)];
    return records.perform('读取副本目录', roleId, packet, event => event.command === 674);
  }
  if (!['teams', 'players'].includes(action) || !records.data.raids?.some(row => row.id === id)) {
    throw new Error('请从当前副本目录中选择副本');
  }
  const teams = action === 'teams';
  const packet = [181, new Writer().i32(teams ? 657 : 656).string(id).string('').string('')];
  return records.perform(teams ? '查询招募队伍' : '查询报名玩家', roleId, packet, event =>
    event.command === (teams ? 676 : 675) && records.data.recruitment?.id === id);
}
