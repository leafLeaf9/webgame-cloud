import { setTimeout as pause } from 'node:timers/promises';

// 只从角色当前的任务表或 NPC 列表取地点，不使用网页直接传来的飞行坐标。
function resolveRow(data, input, map) {
  const { source, id, tab, npcId, x, y } = input;
  if (source === 'npcs') {
    const npc = data.npcs.find(n => n.type === 1 && n.id === npcId && n.x === x && n.y === y);
    if (npc && map?.id === input.mapId) {
      return { mapId: map.id, npcId, x, y, title: npc.name, talkOnly: true };
    }
    return;
  }
  const lists = {
    routines: data.routines, guildRoutines: data.guildRoutines, guild: data.guildTasks[tab], available: data.available,
  };
  if (!Array.isArray(lists[source])) {
    return;
  }
  const row = lists[source].find(item => item.id === id && (item.npcId ?? item.id) === npcId);
  if (row) {
    return { ...row, npcId, title: row.title || row.name, talkOnly: source === 'available' };
  }
}

async function travelToNpc(s, row, fly, nearby, step) {
  const state = s.daily.state;
  const data = s.records.data;
  if (state.map?.id !== row.mapId) {
    if (!state.destinations) {
      await step('查询传送点', () => s.daily.refreshMaps());
    }
    await step('传送', () => s.daily.teleport(row.mapId));
    if (state.map?.id !== row.mapId) {
      throw new Error('未到达任务地图');
    }
    // 进图坐标与 NPC 列表分包下发。
    if (!data.npcs.length) {
      state.pending = '等待地图加载';
      try {
        await step(state.pending, () => s.waitFor('records', e => e?.command === 28).promise);
      } finally {
        state.pending = '';
      }
    }
  }
  const { mapId, npcId } = row;
  const target = () => data.npcs.find(n => n.id === npcId && n.type === 1 && n.x === row.x && n.y === row.y);
  if (!target()) {
    throw new Error('当前地图没有匹配的任务 NPC');
  }
  if (!nearby(state.map, row)) {
    if (fly !== true) {
      throw new Error('未到 NPC 附近，请开启同图飞行或靠近后重试');
    }
    await step('飞往 NPC', () => s.daily.fly(row.x, row.y));
  }
  if (state.map?.id !== mapId || !target() || !nearby(state.map, row)) {
    throw new Error('未确认到达 NPC 附近');
  }
}

async function handleDialog(s, row, accept, submit, step) {
  const data = s.records.data;
  const roleId = s.selectedRole.id;
  const { mapId, npcId } = row;
  await step('交谈', () => s.records.talk({ roleId, mapId, npcId }));
  if (row.talkOnly) {
    return;
  }
  const respond = (option, expected) => s.records.respond({ roleId, option, version: data.dialog.version }, expected);
  const menu = data.dialog;
  if (menu?.npcId === npcId && menu.tag === undefined && menu.options.length) {
    const index = menu.options.findIndex(item => item.value === row.id);
    if (index < 0) {
      throw new Error('该 NPC 当前没有对应选项，请查看对话');
    }
    await step('选择任务', () => respond(index));
  }
  const dialog = data.dialog;
  if (!dialog || dialog.npcId !== npcId || dialog.taskId !== row.id || dialog.warning || dialog.cost) {
    throw new Error('对话内容已变化或包含消耗，请手动确认');
  }
  const taking = dialog.action === 0 && accept;
  const giving = dialog.action === 1 && submit && !dialog.choices.length;
  if (!taking && !giving) {
    throw new Error('当前任务不能直接接交，请查看对话、任务条件或选择奖励');
  }
  if (taking && row.costRep > 0) {
    throw new Error('接取需要消耗声望，请手动确认');
  }
  const expected = taking ? 62 : 63;
  const result = await step(dialog.label, () => respond(undefined, expected));
  // 只把对应任务的新增或移除计作成功，进度通知、重复对话不算交付成功。
  if (result.command !== expected) {
    throw new Error('未确认任务变更，请查看对话或任务进度');
  }
  s.log('success', row.title + (taking ? ' 已接取' : ' 已交付'), 'daily');
  return taking;
}

export async function runRoutines(s, { roleId, rows, fly, accept, submit, repeat = 1 }, nearby) {
  const state = s.daily.state;
  const data = s.records.data;
  if (state.route || !Array.isArray(rows) || !rows.length || data.gathering || data.energy.running || s.inBattle) {
    throw new Error('请在空闲时勾选要执行的任务');
  }
  if (!Number.isSafeInteger(repeat) || repeat < 1 || (repeat > 1 && !(accept === true && submit === true))) {
    throw new Error('重复执行需要同时勾选接取和交付，并填写正整数次数');
  }
  const targets = rows.map(input => resolveRow(data, input, state.map));
  if (targets.some(row => !row?.mapId || !row.npcId || row.x < 0 || row.y < 0 || (row.talkOnly && rows.length > 1))) {
    throw new Error('目标已变化，请刷新列表后重新选择');
  }
  if (new Set(targets.map(row => [row.mapId, row.npcId, row.id].join('/'))).size !== targets.length) {
    throw new Error('请勿重复选择同一任务');
  }
  const route = { total: rows.length, done: 0, title: '', step: '', stop: '' };
  state.route = route;
  const check = () => {
    if (s.daily.state !== state || s.state !== 'online' || roleId !== s.selectedRole?.id) {
      throw new Error('会话已变化');
    }
    if (route.stop || s.inBattle || data.battle || data.group.some(m => m.fighting)) {
      throw new Error(route.stop || '已进入战斗');
    }
    if (data.group.length && data.group[0].id !== roleId) {
      throw new Error('请由队长执行');
    }
    if (s.busy || s.batchRunning || data.gathering || data.energy.running) {
      throw new Error('角色正在执行其他操作');
    }
  };
  async function step(label, action) {
    check();
    route.step = label;
    s.update();
    const result = await action();
    check();
    return result;
  }

  async function wait() {
    state.pending = '等待日常任务';
    route.step = '等待下一步';
    s.update();
    await pause(1000);
    state.pending = '';
    check();
  }

  try {
    for (const [i, row] of targets.entries()) {
      // 在两个任务之间保留互斥状态。停止阻止下一步，不重发已提交的请求。
      if (i) {
        await wait();
      }
      check();
      route.title = row.title;
      const latest = resolveRow(data, rows[i], state.map);
      if (!latest || latest.mapId !== row.mapId || latest.x !== row.x || latest.y !== row.y) {
        throw new Error('任务地点已变化，请刷新');
      }
      if (latest.count > 0 && latest.finished >= latest.count) {
        s.log('info', row.title + ' 今日次数已满，跳过', 'daily');
        route.done++;
        continue;
      }
      if (row.team && data.group.length < 2) {
        throw new Error('多人任务请先组队');
      }
      await travelToNpc(s, row, fly, nearby, step);
      // 每轮都重新核对服务器下发的对话。接取后只允许交付，不能重复接取。
      const available = latest.count > 0 ? latest.count - latest.finished : 1;
      const rounds = row.talkOnly ? 1 : Math.min(repeat, available);
      for (let n = 1; n <= rounds; n++) {
        if (n > 1) {
          await wait();
          const current = resolveRow(data, rows[i], state.map);
          if (!current || current.finished >= current.count) {
            break;
          }
        }
        route.title = rounds > 1 ? row.title + ' ' + n + '/' + rounds : row.title;
        const took = await handleDialog(s, row, accept === true, submit === true, step);
        if (row.talkOnly) {
          return { dialog: Boolean(data.dialog) };
        }
        if (took && submit === true) {
          await wait();
          await handleDialog(s, row, false, true, step);
        }
      }
      route.done++;
      s.update();
    }
    return { done: route.done };
  } catch (e) {
    if (s.daily.state === state) {
      s.log('warn', '日常任务停止 · ' + route.title + ' · ' + e.message, 'daily');
    }
    if (route.stop) {
      return { stopped: true, done: route.done };
    }
    throw e;
  } finally {
    if (s.daily.state === state) {
      state.route = null;
      s.update();
    }
  }
}
