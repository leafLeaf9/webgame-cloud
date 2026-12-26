import { inflateSync } from 'node:zlib';
import { Reader, Writer } from './codec.js';
import { plainText } from './parsers.js';
import { receiveRaid, raidAction } from './raid.js';
import { runRoutines } from './routines.js';
import { dialogCommand, readDialog } from './dialog.js';
import { readCharacter, readMount, readPet, readSkill, updateProperties } from './character.js';

// NPC 对话可能继续弹窗，也可能直接进入战斗、切换场景或打开副本面板。
function dialogReply(command, dialog, npcId) {
  return [42, 85, 235, 680, 763, 790].includes(command) ||
    ([29, 30, 31, 92, 105].includes(command) && dialog?.npcId === npcId);
}

// 入场坐标是像素，NPC 使用交错路点。地图传送后仍需核对实际落点。
function nearby(map, npc) {
  const x = npc.x * 64 + (npc.y % 2) * 32;
  return Math.abs(map.x - x) / 64 + Math.abs(map.y - npc.y * 16) / 32 <= 1;
}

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
    dialog: null, group: [], requests: [], invitation: null, groupMode: 0, gathering: null,
    friends: [], tasks: [], routines: [], activities: null, letters: [], npcs: [], bosses: null,
    energy: { running: false, template: null },
    raid: { entry: null, active: null, bonus: null, levels: null, auto: null, tower: null },
    mounts: [], collection: null, raids: null, progress: null, recruitment: null,
    character: null, pets: [], skillVersion: 0, guildRoutines: [], guildTasks: {}, available: [], world: [],
  };
}

export class RoleRecords {
  data = emptyRecords();
  skills = [];
  dialogVersion = 0;
  raidVersion = 0;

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
      case 292:
      case 293: {
        r.i32();
        const rows = list(r, command === 293 ? r.i32() : 1, readMount);
        r.end();
        if (command === 293) {
          data.mounts = rows;
        } else {
          replaceById(data.mounts, rows[0]);
        }
        break;
      }
      case 990:
      case 991: {
        const level = r.i32();
        const properties = list(r, r.i32(), () => plainText(r.string()));
        if (command === 990) {
          const entries = list(r, r.i32(), () => {
            const id = r.i32();
            const name = plainText(r.string());
            r.i32();
            return { id, name, active: r.take(1)[0] !== 0 };
          });
          r.end();
          data.collection = { level, properties, entries };
        } else {
          const id = r.i32();
          const active = r.take(1)[0] !== 0;
          r.end();
          const entry = data.collection?.entries.find(item => item.id === id);
          if (entry) {
            Object.assign(data.collection, { level, properties });
            entry.active = active;
          }
        }
        break;
      }
      case 79: {
        const id = r.string();
        data.mounts = data.mounts.filter(row => row.id !== id);
        data.pets = data.pets.filter(row => row.id !== id);
        this.skills = this.skills.filter(row => row.owner !== id);
        data.skillVersion++;
        break;
      }
      case 142: {
        const id = r.string();
        const pet = data.mounts.find(row => row.id === id) || data.pets.find(row => row.id === id);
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
      case 92:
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
        if (group.map(row => row.id).join() !== data.group.map(row => row.id).join()) {
          this.stopRoute('队伍成员发生变化');
        }
        data.group = group;
        data.invitation = null;
        data.requests = data.requests.filter(row => !group.some(member => member.id === row.id));
        break;
      }
      case 68:
      case 69: {
        const row = { id: r.i32(), name: plainText(r.string()), job: plainText(r.string()), level: r.i32() };
        r.end();
        if (command === 68) {
          replaceById(data.requests, row);
        } else {
          // 官方邀请弹窗只保留最后一次邀请，新的邀请替换旧弹窗。
          data.invitation = row;
        }
        break;
      }
      case 70:
        this.stopRoute('已离队');
        data.group = [];
        data.requests = [];
        data.invitation = null;
        data.groupMode = 0;
        break;
      case 115: {
        const id = r.i32();
        r.end();
        data.requests = data.requests.filter(row => row.id !== id);
        break;
      }
      case 116: {
        const mode = r.i32();
        r.end();
        data.groupMode = mode;
        break;
      }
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
      case 235:
      case 236:
      case 237:
      case 678:
      case 679:
      case 680:
      case 735:
      case 763:
      case 764:
      case 790:
      case 792:
        return receiveRaid(this, command, r);
      case 277: {
        const rows = list(r, r.i32(), () => {
          const id = r.string();
          r.string(); // 副本实例编号
          return { id, name: plainText(r.string()), progress: r.i32() };
        });
        r.end();
        data.progress = rows;
        break;
      }
      case 585:
      case 586: {
        // 挂机过程中只更新战力、剩余活力与挂机点，不清空原先选择的收益类型。
        const info = { ability: r.i32(), available: r.i32() };
        if (command === 585) {
          info.income = r.i32();
          info.multiple = r.i32();
        }
        info.points = r.string();
        r.end();
        Object.assign(data.energy, info);
        break;
      }
      case 587:
        data.energy.running = r.i32() === 1;
        s.log('info', data.energy.running ? '活力挂机已开始' : '活力挂机已停止', 'daily');
        break;
      case 588: {
        const exp = r.i32();
        const spirit = r.i32();
        r.take(8); // 双倍、三倍的点数消耗，普通倍率不需要
        const seconds = r.i32();
        r.end();
        data.energy.template = { exp, spirit, seconds };
        break;
      }
      case 589:
        data.energy.enabled = r.i32() !== 0;
        break;
      case 674: {
        const rows = list(r, r.i32(), () => ({ id: r.string(), name: plainText(r.string()), players: r.i32() }));
        r.end();
        data.raids = rows;
        data.recruitment = null;
        this.raidRefreshAt = Date.now() + 300000;
        break;
      }
      case 675:
      case 676: {
        const id = r.string();
        const teams = command === 676;
        const rows = list(r, r.i32(), () => {
          if (teams) {
            r.string(); // 队伍编号
          }
          r.i32();
          const name = plainText(r.string());
          const level = r.i32();
          const detail = plainText(r.string());
          const progress = r.i32();
          const jobs = teams ? r.i32() : null;
          return { name, level, detail, progress, jobs };
        });
        r.end();
        if (data.raids?.some(row => row.id === id)) {
          data.recruitment = { id, teams, rows };
        }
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
      case 662: {
        const tab = r.i16();
        r.i32();
        const rows = list(r, r.i16(), readGuildTask);
        r.end();
        data.guildTasks[tab] = rows;
        s.emit('records', { command, tab });
        return;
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

  checkAction(roleId) {
    const s = this.session;
    if (s.state !== 'online' || !s.selectedRole || s.selectedRole.id !== roleId) {
      throw new Error('当前角色已变更，请重新选择');
    }
    const state = s.daily.state;
    if (s.busy || s.batchRunning || state.pending || state.queue) {
      throw new Error('请等待当前操作完成');
    }
  }

  async perform(action, roleId, packet, matches, consumeDialog = false) {
    this.checkAction(roleId);
    const s = this.session;
    const state = s.daily.state;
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
      const result = await reply.promise;
      s.log('success', action + '已收到服务器更新', 'daily');
      return { ok: true, command: result.command };
    } catch (error) {
      s.log('warn', action + '未确认：' + error.message, 'daily');
      throw error;
    } finally {
      reply.cancel();
      state.pending = '';
      s.update();
    }
  }

  checkResource({ mapId, npcId, x, y }) {
    const s = this.session;
    const map = s.daily.state.map;
    const target = this.data.npcs.find(n => n.id === npcId && n.type === 5 && n.x === x && n.y === y);
    if (!target || !map || map.id !== mapId || !nearby(map, target)) {
      throw new Error('当前位置不在采集点附近');
    }
    if (this.data.energy.running) {
      throw new Error('请先停止活力挂机');
    }
    if (this.data.gathering || this.data.group.length || s.inBattle) {
      throw new Error('请在单人、非战斗且未采集的状态下操作');
    }
    return target;
  }

  gather(input) {
    const { roleId, npcId, count = 1 } = input;
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new Error('采集次数应为正整数');
    }
    const target = this.checkResource(input);
    if (count === 1) {
      return this.perform('开始采集', roleId, [22, new Writer().i32(npcId)], () => Boolean(this.data.gathering));
    }
    this.checkAction(roleId);
    return this.repeatGather(input, target.name);
  }

  stopGather() {
    const run = this.session.daily.state.collect;
    if (run) {
      run.stopping = true;
      this.session.emit('records');
      this.session.update();
    }
  }

  async repeatGather(input, name) {
    const s = this.session;
    const state = s.daily.state;
    const run = { name, total: input.count, done: 0, stopping: false };
    state.collect = run;
    state.pending = '连续采集';
    this.data.dialog = null;
    s.emit('records');
    s.update();
    try {
      while (run.done < run.total) {
        if (run.done) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
        if (run.stopping || state !== s.daily.state) {
          break;
        }
        this.checkResource(input);
        // 先监听再发送，开始和结束可能在同一个 TCP 批次到达。只统计完整周期，不推断产量。
        let started = false;
        const reply = s.waitFor('records', event => {
          if (run.stopping) {
            return true;
          }
          if (this.data.group.length) {
            throw new Error('已加入队伍，停止连续采集');
          }
          if (![71, 72].includes(event?.command)) {
            return false;
          }
          if (this.data.gathering) {
            started = true;
            return false;
          }
          return started;
        }, 60000);
        try {
          s.send(22, new Writer().i32(input.npcId));
          await reply.promise;
        } finally {
          reply.cancel();
        }
        if (run.stopping || state !== s.daily.state) {
          break;
        }
        run.done++;
        s.update();
      }
      return run;
    } catch (error) {
      if (state === s.daily.state) {
        s.log('warn', '采集已中断：' + error.message, 'daily');
      }
      throw error;
    } finally {
      state.collect = null;
      state.pending = '';
      if (state === s.daily.state) {
        s.log('info', '采集已结束，确认周期 ' + run.done + '/' + run.total + '，产出以背包更新为准', 'daily');
        s.update();
      }
    }
  }

  talk({ roleId, mapId, npcId }) {
    const map = this.session.daily.state.map;
    const npc = this.data.npcs.find(row => row.id === npcId && row.type === 1);
    if (this.session.inBattle || this.data.gathering) {
      throw new Error('请等待战斗或采集结束');
    }
    if (!map || map.id !== mapId || !npc || !nearby(map, npc)) {
      throw new Error('请先到达当前地图的目标身旁');
    }
    if (this.data.group.length && this.data.group[0].id !== roleId) {
      throw new Error('请由队长发起对话');
    }
    return this.perform('交谈', roleId, [22, new Writer().i32(npcId)], ({ command }) =>
      dialogReply(command, this.data.dialog, npcId));
  }

  respond(input) {
    const dialog = this.data.dialog;
    if (!dialog || input.version !== dialog.version) {
      throw new Error('对话已更新，请重新选择');
    }
    const packet = dialogCommand(dialog, input);
    return this.perform(dialog.label || '选择对话', input.roleId, packet, ({ command, taskId }) => {
      return dialogReply(command, this.data.dialog, dialog.npcId) || (taskId !== undefined && taskId === dialog.taskId);
    }, true);
  }

  runRoute(input) {
    this.checkAction(input.roleId);
    return runRoutines(this.session, input, nearby);
  }

  stopRoute(reason = '已手动停止') {
    const route = this.session.daily.state.route;
    if (route && !route.stop) {
      route.stop = reason;
      this.session.update();
    }
  }

  task({ roleId, action, tab }) {
    if (action === 'available' || action === 'routines') {
      // 可接 NPC 和日常任务只有主动打开面板才保证收到列表。
      const code = action === 'available' ? 121 : 122;
      const packet = [46, new Writer().i32(804).i32(code).i32(0).i32(0)];
      return this.perform(code === 121 ? '查询可接任务' : '查询日常任务', roleId, packet, e => e.command === code);
    }
    if (action === 'guild' && [0, 1, 2, 3].includes(tab)) {
      const packet = [46, new Writer().i32(238).i32(0).i32(0).i32(tab)];
      return this.perform('查询帮会任务', roleId, packet, e => e.command === 662 && e.tab === tab);
    }
    throw new Error('任务状态已变化或不支持此操作');
  }

  energy({ roleId, action, amount, income }) {
    const state = this.data.energy;
    const packet = (op, key = 0, value = 0) => [46, new Writer().i32(351).i32(op).i32(key).i32(value)];
    if (action === 'stop' && state.running) {
      return this.perform('停止活力挂机', roleId, packet(0), e => e.command === 587 && !state.running);
    }
    if (state.enabled === false || state.running || this.session.inBattle) {
      throw new Error('当前状态不能进行此操作');
    }
    if (action === 'query') {
      // 首次还需模板。两条回包无固定先后，后续只刷新当前值。
      let received = false;
      return this.perform('读取活力', roleId, packet(state.template ? 3 : 4), ({ command }) => {
        if (command === 585) {
          received = true;
        }
        return received && Boolean(state.template);
      });
    }
    if (action !== 'start' || !state.template || ![0, 1].includes(income) || ![0, 50, 100].includes(amount)) {
      throw new Error('请查询活力并选择挂机参数');
    }
    if (this.data.gathering) {
      throw new Error('请等待采集结束');
    }
    if (state.multiple !== 0) {
      throw new Error('仅支持普通倍率，请先在客户端切换为普通倍率并刷新');
    }
    if (state.available < (amount || 1)) {
      throw new Error('剩余活力不足');
    }
    this.checkAction(roleId);
    // 数量使用选项序号，0 表示全部。只在明确点击开始后发送设置，最终以 S587 为准。
    this.session.send(...packet(5, 0, amount / 50));
    this.session.send(...packet(5, 1, income));
    return this.perform('开始活力挂机', roleId, packet(1), e => e.command === 587 && state.running);
  }

  raid(input) {
    const { roleId, action, id } = input;
    if (!['progress', 'list', 'teams', 'players'].includes(action)) {
      return raidAction(this, input);
    }
    if (action === 'progress') {
      const packet = [46, new Writer().i32(299).i32(1).i32(0).i32(0)];
      return this.perform('查询副本进度', roleId, packet, event => event.command === 277);
    }
    if (action === 'list') {
      // 官方招募面板的副本目录缓存五分钟，不影响按副本查询报名情况。
      if (this.data.raids && Date.now() < this.raidRefreshAt) {
        this.checkAction(roleId);
        return { cached: true };
      }
      const packet = [46, new Writer().i32(655).i32(0).i32(0).i32(0)];
      return this.perform('读取副本目录', roleId, packet, event => event.command === 674);
    }
    if (!['teams', 'players'].includes(action) || !this.data.raids?.some(row => row.id === id)) {
      throw new Error('请从当前副本目录中选择副本');
    }
    const teams = action === 'teams';
    const packet = [181, new Writer().i32(teams ? 657 : 656).string(id).string('').string('')];
    return this.perform(teams ? '查询招募队伍' : '查询报名玩家', roleId, packet, event =>
      event.command === (teams ? 676 : 675) && this.data.recruitment?.id === id);
  }

  mount({ roleId, action, id, enable, confirmBind }) {
    if (action === 'collection') {
      const packet = [181, new Writer().i32(982).string('1').string('').string('')];
      return this.perform('查询骑宠宝鉴', roleId, packet, event => event.command === 990);
    }
    const row = this.data.mounts.find(item => item.id === id);
    const ride = action === 'ride';
    const active = item => ride ? Number(item.riding) === 1 : Boolean(item.state & 4);
    if (!row || (!ride && action !== 'control') || typeof enable !== 'boolean' || active(row) === enable) {
      throw new Error('骑宠状态已变化，请重新选择');
    }
    if (enable && Number(row.bind) === 0 && confirmBind !== true) {
      throw new Error('操作可能绑定骑宠，请先确认');
    }
    const w = new Writer().i32(enable ? 325 : 326).string(id).string(ride ? '1' : '2').string('');
    return this.perform(ride ? '切换骑乘' : '切换驾驭', roleId, [181, w], () =>
      this.data.mounts.some(item => item.id === id && active(item) === enable));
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

  group({ roleId, action, id, accept, mode }) {
    const data = this.data;
    const members = data.group;
    const leader = members[0]?.id === roleId;
    const packetFor = (code, first, second = 0) => [46, new Writer().i32(code).i32(first).i32(second).i32(0)];
    if (action === 'mode' && leader && [0, 1, 2].includes(mode) && mode !== data.groupMode) {
      return this.perform('修改入队设置', roleId, packetFor(245, mode), ({ command }) =>
        command === 116 && data.groupMode === mode);
    }
    if (action === 'transfer' && leader && id !== roleId && members.some(row => row.id === id)) {
      return this.perform('移交队长', roleId, packetFor(51, id), ({ command }) =>
        command === 67 && data.group[0]?.id === id);
    }
    const application = action === 'request' && (leader || (members.length && data.groupMode === 2))
      && data.requests.some(row => row.id === id);
    const invited = action === 'invitation' && !members.length && data.invitation && data.invitation.id === id;
    if ((application || invited) && typeof accept === 'boolean') {
      this.checkAction(roleId);
      const packet = packetFor(application ? 52 : 53, id, Number(accept));
      // 拒绝没有专用成功回包，按客户端行为移除提示。接受后以实际成员列表为准。
      if (!accept) {
        this.session.send(...packet);
        if (application) {
          data.requests = data.requests.filter(row => row.id !== id);
        } else {
          data.invitation = null;
        }
        this.session.emit('records');
        this.session.log('info', '已发送拒绝入队回复', 'daily');
        return { sent: true };
      }
      return this.perform(application ? '批准入队' : '接受邀请', roleId, packet, ({ command }) =>
        command === 67 && data.group.some(row => row.id === id) && data.group.some(row => row.id === roleId));
    }
    if (action === 'create' && !members.length) {
      const packet = packetFor(47, 0);
      return this.perform('创建队伍', roleId, packet, ({ command }) =>
        command === 67 && this.data.group[0]?.id === roleId);
    }
    if (action === 'exit' && members.some(member => member.id === roleId)) {
      const packet = packetFor(49, 0);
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
