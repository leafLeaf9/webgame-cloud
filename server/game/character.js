import { plainText } from './parsers.js';

// S20 只取角色面板所需的前半段，不向网页传递后面的账号、区服标识等字段。
export function readCharacter(r) {
  r.take(12); // 角色编号和像素坐标
  const name = r.string();
  r.string();
  const party = r.string();
  r.i32();
  const sex = r.string();
  const job = r.string();
  r.take(10); // 职业编号和两项旧币种
  const character = {
    name, party, sex, job, exp: r.string(), expMax: r.string(), level: r.i16(),
    hp: r.i32(), hpMax: r.i32(), mp: r.i32(), mpMax: r.i32(), sp: r.i32(), spMax: r.i32(),
    silver: r.i32(), silverNote: r.i32(), gold: r.i32(), goldNote: r.i32(),
  };
  r.take(8); // 积分、支付选项
  // 角色和宠物的信仰、敏捷字段顺序相反。
  character.strong = r.i32();
  character.intellect = r.i32();
  character.vitality = r.i32();
  character.belief = r.i32();
  character.agile = r.i32();
  readStats(r, character);
  for (let i = 0; i < 4; i++) {
    r.string(); // 模型、头像等外观信息
  }
  character.left = r.i32();
  r.take(12); // 频道、系统设置、宠物容量
  character.skillPoints = r.i32();
  character.usedPoints = r.i32();
  return character;
}

function readStats(r, row) {
  row.attack = r.i32();
  row.defense = r.i32();
  row.speed = r.i32();
  row.spirit = r.i32();
  row.restore = r.i32();
}

// S75 列表和 S57 单只宠物共用官方 setPetInfo 结构及其后续扩展。
export function readPet(r) {
  const pet = {
    id: r.string(), name: r.string(), level: r.i32(), loyalty: r.i32(), life: r.i32(), lifeMax: r.i32(),
    exp: r.string(), expMax: r.string(), hp: r.i32(), hpMax: r.i32(), mp: r.i32(), mpMax: r.i32(),
    strong: r.i32(), intellect: r.i32(), vitality: r.i32(), agile: r.i32(), belief: r.i32(),
  };
  readStats(r, pet);
  pet.left = r.i32();
  r.string();
  r.string();
  pet.state = r.i32();
  pet.loyaltyMax = r.i32();
  r.take(11 * 4); // 属性抗性与状态抗性
  pet.growth = r.string();
  r.take(5 * 4); // 五项资质
  pet.bind = r.i32();
  r.i32(); // 外形标记
  pet.levelMax = r.i32();
  r.take(4 * 4); // 性别、亲密度、当前和最大灵性
  pet.savvy = r.i32();
  r.take(6 * 4); // 变异、技能上限、悟性率及三项物理属性
  pet.magicAttack = r.i32();
  pet.magicDefense = r.i32();
  r.take(4 * 4);
  r.string(); // 资质提升记录
  r.take(8); // 锁定状态、灵性排行和飞升
  r.string(); // 内丹栏
  r.take(6);
  r.string(); // 租用说明
  r.take(8); // 幻化、进化、分解
  r.take(5 * 4 + 4 + 5 * 4); // 资质上限、成长和辅助标记、五项加成
  r.i16();
  r.string(); // 觉醒标识
  pet.rating = r.i32();
  pet.evolution = r.i16();
  pet.evolutionMax = r.i16();
  return pet;
}

// 骑宠经验是两个无符号 32 位字段组成的整数，传给浏览器前转为十进制字符串。
export function readMount(r) {
  const row = {
    id: r.string(), name: plainText(r.string()), level: r.i32(), loyalty: r.i32(), life: r.i32(), lifeMax: r.i32(),
    exp: r.take(8).readBigUInt64BE().toString(), expMax: r.take(8).readBigUInt64BE().toString(),
  };
  r.take(16 * 4); // 生命、法力、五项属性、攻防等基础数值、剩余点数及加成
  r.string();
  r.string();
  row.riding = r.i32();
  row.state = r.i32();
  row.loyaltyMax = r.i32();
  r.take(11 * 4);
  row.growth = r.string();
  r.take(5 * 4);
  row.bind = r.i32();
  r.i32();
  row.levelMax = r.i32();
  r.take(17 * 4); // 性别至携带等级
  r.string();
  r.take(12);
  const contracts = r.i16();
  for (let i = 0; i < contracts; i++) {
    r.string();
  }
  row.learn = r.i32();
  row.skillPoints = r.i16();
  row.focus = r.i16();
  row.focusMax = r.i16();
  r.take(r.i16() * 4);
  r.i16();
  row.model = r.i32();
  row.talents = [];
  if (r.take(1)[0]) {
    // 天赋固定三栏，新洗出的候选值在末尾，不覆盖当前生效的属性。
    for (let i = 0; i < 3; i++) {
      const level = r.i32();
      r.string();
      r.take(8);
      const title = plainText(r.string());
      const count = r.i32();
      const properties = [];
      for (let j = 0; j < count; j++) {
        properties.push(plainText(r.string()));
      }
      row.talents.push({ level, title, properties });
    }
    if (r.take(1)[0]) {
      for (let i = 0; i < 3; i++) {
        r.string();
        r.string();
      }
    }
  }
  return row;
}

// S76 的值为 int，S93 为字符串。只更新已知的角色或宠物属性。
const fields = {
  1: 'hp', 2: 'hpMax', 3: 'mp', 4: 'mpMax', 5: 'sp', 6: 'spMax', 7: 'exp', 8: 'expMax', 9: 'level',
  12: 'left', 13: 'strong', 14: 'intellect', 15: 'vitality', 16: 'agile', 17: 'belief', 18: 'attack',
  19: 'defense', 20: 'speed', 21: 'spirit', 22: 'restore', 24: 'life', 25: 'lifeMax', 26: 'loyalty',
  27: 'loyaltyMax', 28: 'silver', 29: 'silverNote', 30: 'gold', 31: 'goldNote', 34: 'skillPoints',
  35: 'usedPoints', 44: 'savvy', 49: 'bind', 50: 'name', 52: 'party', 54: 'job', 91: 'rating', 108: 'magicAttack',
  109: 'magicDefense', 142: 'focus', 143: 'focusMax', 1011: 'riding', 1012: 'state', 10011: 'growth',
};

export function updateProperties(r, data, strings) {
  const type = r.i32();
  const id = r.string();
  const mount = data.mounts?.find(row => row.id === id);
  const target = mount || (type === 0 ? data.character : data.pets.find(pet => pet.id === id));
  if (!target) {
    return false;
  }
  const count = r.i32();
  const changes = {};
  for (let i = 0; i < count; i++) {
    const key = fields[r.i32()];
    const value = strings ? r.string() : r.i32();
    if (key && Object.hasOwn(target, key) && target[key] !== value) {
      changes[key] = value;
    }
  }
  r.end();
  Object.assign(target, changes);
  return Object.keys(changes).length > 0;
}

export function readSkill(r) {
  const id = r.i32();
  const name = plainText(r.string());
  r.i16();
  r.i16();
  r.string();
  const count = r.i16();
  const ranks = [];
  for (let i = 0; i < count; i++) {
    const sid = r.i32();
    const level = r.i16();
    const title = plainText(r.string());
    r.i16();
    const description = plainText(r.string());
    r.i16();
    const current = r.i32();
    const max = r.i32();
    const consume = plainText(r.string());
    ranks.push({ sid, level, title, current, max, description, consume });
  }
  r.string();
  r.i16();
  const levelMax = r.i16();
  return { id, name, levelMax, ranks };
}
