import { inflateSync } from 'node:zlib';
import { Reader, Writer } from './codec.js';
import { plainText } from './parsers.js';
import { dialogCommand, readDialog } from './dialog.js';

// 入场坐标是像素，NPC 使用交错路点。地图传送后仍需核对实际落点。
function nearby(map, npc) {
  const x = npc.x * 64 + (npc.y % 2) * 32;
  return Math.abs(map.x - x) / 64 + Math.abs(map.y - npc.y * 16) / 32 <= 1;
}
import { readCharacter, readPet, readSkill, updateProperties } from './character.js';

function unpack(r) {
  const block = r.take(r.u16());
  r.end();
  return new Reader(inflateSync(block, { maxOutputLength: 8 * 1024 * 1024 }));
}

function list(r, size, read) {
  if (size < 0 || size > r.remaining) {
    throw new Error('列表数量异常');
  }
  return Array.from({ length: size }, () => read(r));
}

function readFriend(r) {
  const id = r.i32();
  const name = r.string();
  const job = r.string();
  const level = r.i32();
  const online = r.i16() === 1;
  const position = r.string();
  r.string(); // 头像
  const type = r.i16();
  r.string(); // 国家
  const affinity = r.i32();
  const relation = r.string();
  r.string(); // 标识符留在服务端
  const remark = r.string();
  r.string();
  return { id, name, job, level, online, position, type, affinity, relation, remark };
}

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

function readActivity(r) {
  return {
    id: r.i32(), name: plainText(r.string()), place: plainText(r.string()), time: plainText(r.string()),
    level: r.i32(), description: plainText(r.string()),
  };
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

function readMember(r) {
  const id = r.i32();
  const name = plainText(r.string());
  r.string();
  const guild = plainText(r.string());
  r.take(4);
  const state = r.i32();
  for (let i = 0; i < 4; i++) {
    r.string(); // 头像、外形、武器和称号
  }
  const level = r.i32();
  const job = plainText(r.string());
  r.i16();
  const sex = r.string();
  r.string();
  r.string();
  r.i32();
  r.string();
  r.i16();
  r.string();
  r.i32();
  r.string();
  r.i32();
  r.string();
  r.i32();
  return { id, name, guild, level, job, sex, fighting: Boolean(state & 16) };
}

function readMapDetail(r) {
  const id = r.i16();
  const name = plainText(r.string());
  const level = r.string();
  const type = r.i32();
  const description = plainText(r.string());
  const monsters = list(r, r.i16(), () => {
    const monster = {
      name: plainText(r.string()), type: r.i32(), attack: plainText(r.string()), level: r.string(),
      age: r.i32(), cultivation: r.i32(),
    };
    r.string(); // 头像
    r.string(); // 形象
    return monster;
  });
  r.end();
  return { id, name, level, type, description, monsters };
}

function readBoss(r) {
  return {
    id: r.i32(), name: plainText(r.string()), location: plainText(r.string()), level: r.i32(),
    available: r.i16() !== 0, time: r.string(), killer: r.string(),
  };
}

// S185 的箱号在末尾，S186 单封更新的箱号在开头。多个箱子可能分批返回。
function readHeader(r, box) {
  const id = r.i32();
  const from = r.string();
  const level = r.i32();
  const title = r.string();
  r.string();
  const days = r.i32();
  const time = r.string();
  const system = r.i16() === 1;
  const read = r.i16() === 1;
  return { id, from, level, title, days, time, system, read, box: box ?? r.i16() };
}

function readLetter(r) {
  const id = r.i32();
  const from = r.string();
  const level = r.i32();
  const title = r.string();
  const content = plainText(r.string());
  const box = r.i16();
  r.i32(); // 寄件人编号
  const currency = r.i16();
  const silver = r.i32();
  const silverType = r.i16();
  const items = list(r, r.i16(), () => {
    r.i16();
    const count = r.i16();
    r.i16();
    const name = plainText(r.string());
    const description = plainText(r.string());
    r.string();
    r.string();
    r.string();
    r.i32();
    r.i32();
    r.i32();
    r.string();
    return { name, count, description };
  });
  return { id, from, level, title, content, box, currency, silver, silverType, items };
}

function replaceById(rows, row) {
  const index = rows.findIndex(item => item.id === row.id && item.box === row.box);
  if (index < 0) {
    rows.push(row);
  } else {
    rows[index] = row;
  }
}

function emptyRecords() {
  return {
    dialog: null, group: [], gathering: null,
    friends: [], tasks: [], routines: [], activities: null, letters: [], npcs: [], bosses: null,
    character: null, pets: [], skillVersion: 0, guildRoutines: [], available: [], world: [],
  };
}

export class RoleRecords {
  data = emptyRecords();
  skills = [];
  dialogVersion = 0;

  constructor(session) {
    this.session = session;
    session.on('disconnected', () => {
      this.data = emptyRecords();
      this.skills = [];
      session.emit('records');
    });
  }

  handle(command, reader) {
    const s = this.session;
    const data = this.data;
    // 官方好友、任务、日常和技能列表分别有独立的 zlib 压缩块。
    const r = [61, 107, 122, 224].includes(command) ? unpack(reader) : reader;
    let taskId;
    switch (command) {
      case 20:
        data.character = readCharacter(r);
        break;
      case 75:
      case 57: {
        r.i32(); // 所属角色
        const pets = list(r, command === 75 ? r.i32() : 1, readPet);
        r.end();
        for (const pet of pets) {
          replaceById(data.pets, pet);
        }
        break;
      }
      case 79: {
        const id = r.string();
        data.pets = data.pets.filter(row => row.id !== id);
        this.skills = this.skills.filter(row => row.owner !== id);
        data.skillVersion++;
        break;
      }
      case 142: {
        const id = r.string();
        const pet = data.pets.find(row => row.id === id);
        if (pet) {
          pet.name = r.string();
        }
        break;
      }
      case 76:
      case 93:
        if (!updateProperties(r, data, command === 93)) {
          return;
        }
        break;
      case 58:
      case 224:
      case 81:
      case 80: {
        // 角色技能按类别分包，宠物技能使用宠物编号。完整说明只在打开技能页时读取。
        const type = r.i16();
        const ownerId = r.string();
        const owner = (type & 15) === 0 ? 'player' : ownerId;
        if (command === 80) {
          const id = r.i32();
          const sid = r.i32();
          r.take(4);
          r.end();
          const skill = this.skills.find(row => row.owner === owner && row.id === id);
          if (skill) {
            skill.ranks = skill.ranks.filter(rank => rank.sid !== sid);
            if (owner !== 'player' || !skill.ranks.length || sid === -1) {
              this.skills = this.skills.filter(row => row !== skill);
            }
          }
        } else {
          const skills = list(r, command === 81 ? 1 : r.i16(), readSkill);
          r.end();
          for (const skill of skills) {
            const previous = this.skills.find(row => row.owner === owner && row.id === skill.id);
            if (previous && command === 81) {
              const incoming = new Set(skill.ranks.map(row => row.sid));
              skill.ranks = [...previous.ranks.filter(row => !incoming.has(row.sid)), ...skill.ranks];
            }
            if (previous) {
              Object.assign(previous, skill);
            } else {
              this.skills.push({ ...skill, owner });
            }
          }
        }
        data.skillVersion++;
        break;
      }
      case 28: {
        const rows = list(r, r.i16(), readNpc);
        r.end();
        data.npcs = rows.filter(row => row.type !== 15);
        break;
      }
      case 29:
      case 30:
      case 31:
      case 105: {
        const dialog = readDialog(command, r);
        data.dialog = { ...dialog, version: ++this.dialogVersion };
        break;
      }
      case 67: {
        r.string();
        r.i32();
        const group = list(r, r.i32(), readMember);
        r.end();
        data.group = group;
        break;
      }
      case 70:
        data.group = [];
        break;
      case 71:
      case 72: {
        // 视觉状态可能整批广播，只有当前角色的采集位变化才通知网页。
        const count = command === 71 ? 1 : r.i32();
        let gathering = data.gathering;
        for (let i = 0; i < count; i++) {
          const id = r.i32();
          const state = r.i32();
          r.string();
          r.string();
          r.string();
          r.i16();
          r.string();
          r.string();
          r.take(8);
          if (id === s.selectedRole?.id) {
            gathering = ({ 1: '采矿', 2: '伐木', 4: '采药', 8: '狩猎' })[(state >> 16) & 15] || null;
          }
        }
        r.end();
        if (gathering === data.gathering) {
          return;
        }
        data.gathering = gathering;
        break;
      }
      case 673: {
        const rows = list(r, r.i16(), readBoss);
        r.end();
        data.bosses = rows;
        s.emit('daily-result', '查询首领');
        break;
      }
      case 107: {
        const rows = list(r, r.i16(), readFriend);
        r.end();
        data.friends = rows.filter(row => row.type === 1);
        break;
      }
      case 113: {
        const friend = readFriend(r);
        r.end();
        if (friend.type === 1) {
          replaceById(data.friends, friend);
        }
        break;
      }
      case 114: {
        const id = r.i32();
        if (r.i16() !== 2) {
          data.friends = data.friends.filter(row => row.id !== id);
        }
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
      case 290: {
        const rows = list(r, r.i16(), () => ({
          id: r.i16(), x: r.i16(), y: r.i16(), type: r.i16(), state: r.i16(),
        }));
        r.end();
        data.world = rows;
        s.emit('daily-result', '读取世界地图');
        break;
      }
      case 289: {
        const id = r.i32();
        const state = r.i32();
        r.end();
        const row = data.world.find(item => item.id === id);
        if (row) {
          row.state = state;
        }
        break;
      }
      case 291: {
        // 地图详情按点击逐个返回，迟到的响应不能结束另一张地图的查询。
        const detail = readMapDetail(r);
        const row = data.world.find(item => item.id === detail.id);
        if (row) {
          row.detail = detail;
          s.emit('daily-result', '查询地图 ' + row.id);
        }
        break;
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
      case 184: {
        const rows = r.remaining ? list(r, r.i16(), readActivity) : [];
        r.end();
        data.activities = rows;
        s.emit('daily-result', '读取活动');
        break;
      }
      case 185:
      case 186: {
        const rows = command === 185 ? list(r, r.i16(), readHeader) : [readHeader(r, r.i16())];
        r.end();
        for (const row of rows) {
          replaceById(data.letters, row);
        }
        if (command === 185) {
          s.emit('daily-result', '读取邮箱');
        }
        break;
      }
      case 187: {
        const id = r.i32();
        const box = r.i16();
        data.letters = data.letters.filter(row => row.id !== id || row.box !== box);
        break;
      }
      case 188: {
        const letter = readLetter(r);
        r.end();
        const row = data.letters.find(item => item.id === letter.id && item.box === letter.box);
        if (row) {
          row.read = true;
          s.emit('letter', letter);
        }
        break;
      }
    }
    s.emit('records', { command, taskId });
  }

  async perform(action, roleId, packet, matches, consumeDialog = false) {
    const s = this.session;
    if (s.state !== 'online' || !s.selectedRole || s.selectedRole.id !== roleId) {
      throw new Error('当前角色已变更，请重新选择');
    }
    const state = s.daily.state;
    if (s.busy || s.batchRunning || state.pending || state.queue) {
      throw new Error('请等待当前操作完成');
    }
    state.pending = action;
    s.update();
    // 使用现有会话互斥与断线取消机制，只有匹配的服务器推送才确认本次请求。
    const reply = s.waitFor('records', event => event && matches(event));
    try {
      // 对话只能操作一次，超时后需重新交谈，避免重复提交或领取。
      if (consumeDialog || packet[0] === 22) {
        this.data.dialog = null;
        s.emit('records');
      }
      s.send(...packet);
      await reply.promise;
      s.log('success', action + '已收到服务器更新', 'daily');
      return { ok: true };
    } catch (error) {
      s.log('warn', action + '未确认：' + error.message, 'daily');
      throw error;
    } finally {
      reply.cancel();
      state.pending = '';
      s.update();
    }
  }

  gather({ roleId, mapId, npcId, x, y }) {
    const s = this.session;
    const map = s.daily.state.map;
    const target = this.data.npcs.find(n => n.id === npcId && n.type === 5 && n.x === x && n.y === y);
    if (!target || !map || map.id !== mapId || !nearby(map, target)) {
      throw new Error('当前位置不在采集点附近');
    }
    if (this.data.gathering || this.data.group.length || s.inBattle) {
      throw new Error('请在单人、非战斗且未采集的状态下操作');
    }
    // 资源点与 NPC 共用点击请求。开始采集不代表获得物品，产出以背包更新为准。
    return this.perform('开始采集', roleId, [22, new Writer().i32(npcId)], () => Boolean(this.data.gathering));
  }

  talk({ roleId, mapId, npcId }) {
    const map = this.session.daily.state.map;
    const npc = this.data.npcs.find(row => row.id === npcId && row.type === 1);
    if (!map || map.id !== mapId || !npc || !nearby(map, npc)) {
      throw new Error('请先到达当前地图的对话 NPC 身旁');
    }
    if (this.data.group.length && this.data.group[0].id !== roleId) {
      throw new Error('请由队长发起对话');
    }
    return this.perform('交谈', roleId, [22, new Writer().i32(npcId)], ({ command }) =>
      [29, 30, 31, 105].includes(command) && this.data.dialog?.npcId === npcId);
  }

  respond(input) {
    const dialog = this.data.dialog;
    if (!dialog || input.version !== dialog.version) {
      throw new Error('对话已更新，请重新选择');
    }
    const packet = dialogCommand(dialog, input);
    return this.perform(dialog.label || '选择对话', input.roleId, packet, ({ command, taskId }) => {
      if ([29, 30, 31, 105].includes(command)) {
        return this.data.dialog?.npcId === dialog.npcId;
      }
      return taskId !== undefined && taskId === dialog.taskId;
    }, true);
  }

  pet({ roleId, id, battle, confirmBind }) {
    const pet = this.data.pets.find(row => row.id === id);
    if (!pet || typeof battle !== 'boolean' || Number(pet.state) !== (battle ? 0 : 1)) {
      throw new Error('宠物状态已变化，请重新选择');
    }
    if (battle && Number(pet.bind) === 0 && confirmBind !== true) {
      throw new Error('未绑定宠物出战可能绑定，请先确认');
    }
    const w = new Writer().i32(battle ? 62 : 63).string(id).string('0').string('0');
    return this.perform(battle ? '宠物出战' : '宠物休息', roleId, [181, w], () =>
      this.data.pets.some(row => row.id === id && Number(row.state) === Number(battle)));
  }

  group({ roleId, action }) {
    const members = this.data.group;
    if (action === 'create' && !members.length) {
      const packet = [46, new Writer().i32(47).i32(0).i32(0).i32(0)];
      return this.perform('创建队伍', roleId, packet, ({ command }) =>
        command === 67 && this.data.group[0]?.id === roleId);
    }
    if (action === 'exit' && members.some(member => member.id === roleId)) {
      const packet = [46, new Writer().i32(49).i32(0).i32(0).i32(0)];
      return this.perform('离开队伍', roleId, packet, ({ command }) => command === 70);
    }
    throw new Error('队伍状态或操作已变更');
  }

  async read(id, box) {
    const s = this.session;
    if (s.state !== 'online' || !this.data.letters.some(item => item.id === id && item.box === box)) {
      throw new Error('请从当前角色的邮箱中选择邮件');
    }
    if (s.busy || s.batchRunning || s.daily.state.pending) {
      throw new Error('请等待当前操作完成');
    }
    const state = s.daily.state;
    const reply = s.waitFor('letter', row => row.id === id && row.box === box);
    state.pending = '阅读邮件';
    s.update();
    try {
      // 只打开邮件，不提取附件、不支付、不删除。正文只返回给本次请求。
      s.send(186, new Writer().i32(id).i16(box));
      return await reply.promise;
    } finally {
      reply.cancel();
      state.pending = '';
      s.update();
    }
  }
}
