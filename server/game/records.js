import { inflateSync } from 'node:zlib';
import { Reader, Writer } from './codec.js';
import { plainText } from './parsers.js';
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
  r.i32(); // NPC 编号
  const mapId = r.i32();
  const x = r.i16();
  const y = r.i16();
  const count = r.i16();
  const finished = r.i16();
  r.i16(); // 官方面板的显示标记
  return { id, team, title, level, location, npc, mapId, x, y, count, finished };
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
    friends: [], tasks: [], routines: [], activities: null, letters: [], npcs: [], bosses: null,
    character: null, pets: [], skillVersion: 0,
  };
}

export class RoleRecords {
  data = emptyRecords();
  skills = [];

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
      case 122: {
        const rows = list(r, r.i16(), readRoutine);
        r.end();
        data.routines = rows;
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
        replaceById(data.tasks, task);
        break;
      }
      case 63: {
        const id = r.string();
        data.tasks = data.tasks.filter(row => row.id !== id);
        break;
      }
      case 39: {
        const id = r.string();
        const task = data.tasks.find(row => row.id === id);
        const progress = list(r, r.i32(), () => ({ text: plainText(r.string()), status: r.i32() }));
        r.end();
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
    s.emit('records');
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
