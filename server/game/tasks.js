import { Writer } from './codec.js';
import { plainText } from './parsers.js';
import { readDialog } from './dialog.js';
import { list, replaceById } from './record-fields.js';

function readRoutine(r) {
  const id = r.string();
  const team = r.i16() === 1;
  const title = plainText(r.string());
  const level = r.string();
  const location = plainText(r.string());
  const npc = plainText(r.string());
  const npcId = r.i32();
  const mapId = r.i32();
  const x = r.i16();
  const y = r.i16();
  const count = r.i16();
  const finished = r.i16();
  r.i16(); // 官方面板的显示标记
  return { id, team, title, level, location, npc, npcId, mapId, x, y, count, finished };
}

// 帮会任务面板 S662 比日常简表 S123 多了接取条件、声望消耗和奖励明细。
function readGuildTask(r) {
  const row = {
    id: r.string(), title: plainText(r.string()), level: r.string(), location: plainText(r.string()),
    npc: plainText(r.string()), npcId: r.i32(), mapId: r.i32(), x: r.i16(), y: r.i16(),
    count: r.i16(), finished: r.i16(),
  };
  r.i16();
  row.exp = plainText(r.string());
  row.coin = plainText(r.string());
  row.reputation = r.i32();
  row.activity = r.i32();
  row.rewards = list(r, r.i16(), () => {
    r.i32();
    const count = r.i32();
    const name = plainText(r.string());
    r.string();
    return { count, name, description: plainText(r.string()) };
  });
  row.requiredLevel = r.i32();
  row.requiredRep = r.i32();
  row.requiredMoney = plainText(r.string());
  row.costRep = r.i32();
  return row;
}

function readTaskReward(r) {
  r.i32();
  const count = r.i32();
  const name = plainText(r.string());
  r.string();
  r.string();
  r.i16();
  return { count, name };
}

function readTask(r) {
  const id = r.string();
  r.i16(); // 是否可放弃
  const group = plainText(r.string());
  const title = plainText(r.string());
  const description = plainText(r.string());
  const location = plainText(r.string());
  const npc = plainText(r.string());
  const level = r.string();
  r.string();
  r.i16();
  r.i16();
  const objective = plainText(r.string());
  const finishNpc = plainText(r.string());
  const rewards = list(r, r.i32(), readTaskReward);
  const choices = list(r, r.i32(), readTaskReward);
  r.string();
  r.string();
  return { id, group, title, description, location, npc, level, objective, finishNpc, rewards, choices };
}

function readNpc(r) {
  const id = r.i32();
  const name = plainText(r.string());
  const type = r.i16();
  const x = r.i16();
  const y = r.i16();
  r.string();
  r.string();
  r.i16();
  const description = plainText(r.string());
  return { id, name, type, x, y, description };
}

export function receiveTask(records, command, r) {
  const s = records.session;
  const data = records.data;
  let taskId;
  switch (command) {
    case 28: {
      const rows = list(r, r.i16(), readNpc);
      r.end();
      data.npcs = rows.filter(row => row.type !== 15);
      break;
    }
    case 29:
    case 30:
    case 31:
    case 92:
    case 105: {
      const dialog = readDialog(command, r);
      data.dialog = { ...dialog, version: ++records.dialogVersion };
      break;
    }
    case 121: {
      const rows = list(r, r.i16(), () => ({
        id: r.i32(), name: plainText(r.string()), mapId: r.i16(),
        x: r.i16(), y: r.i16(), location: plainText(r.string()),
      }));
      r.end();
      data.available = rows.filter(row => row.location);
      break;
    }
    case 122:
    case 123: {
      // 日常和帮会任务字段相同，只有日常列表带压缩块。两份推送互不覆盖。
      const rows = list(r, r.i16(), readRoutine);
      r.end();
      data[command === 122 ? 'routines' : 'guildRoutines'] = rows;
      break;
    }
    case 662: {
      const tab = r.i16();
      r.i32();
      const rows = list(r, r.i16(), readGuildTask);
      r.end();
      data.guildTasks[tab] = rows;
      s.emit('records', { command, tab });
      return;
    }
    case 61: {
      const rows = list(r, r.i16(), readTask);
      r.end();
      data.tasks = rows;
      break;
    }
    case 62: {
      const task = readTask(r);
      r.end();
      taskId = task.id;
      replaceById(data.tasks, task);
      break;
    }
    case 63: {
      const id = r.string();
      taskId = id;
      data.tasks = data.tasks.filter(row => row.id !== id);
      break;
    }
    case 39: {
      const id = r.string();
      const task = data.tasks.find(row => row.id === id);
      const progress = list(r, r.i32(), () => ({ text: plainText(r.string()), status: r.i32() }));
      r.end();
      taskId = id;
      if (task) {
        task.progress = progress;
      }
      break;
    }
  }
  s.emit('records', { command, taskId });
}

export function queryTasks(records, { roleId, action, tab }) {
  if (action === 'available' || action === 'routines') {
    // 可接 NPC 和日常任务只有主动打开面板才保证收到列表。
    const code = action === 'available' ? 121 : 122;
    const packet = [46, new Writer().i32(804).i32(code).i32(0).i32(0)];
    return records.perform(code === 121 ? '查询可接任务' : '查询日常任务', roleId, packet, e => e.command === code);
  }
  if (action === 'guild' && [0, 1, 2, 3].includes(tab)) {
    const packet = [46, new Writer().i32(238).i32(0).i32(0).i32(tab)];
    return records.perform('查询帮会任务', roleId, packet, e => e.command === 662 && e.tab === tab);
  }
  throw new Error('任务状态已变化或不支持此操作');
}
