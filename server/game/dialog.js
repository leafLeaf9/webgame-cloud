import { Writer } from './codec.js';
import { plainText } from './parsers.js';

function rewards(r) {
  const count = r.i32();
  const rows = [];
  for (let i = 0; i < count; i++) {
    const row = { id: r.i32(), count: r.i32(), name: plainText(r.string()) };
    r.string();
    row.description = plainText(r.string());
    r.i16();
    rows.push(row);
  }
  return rows;
}

// S29 为任务列表，S30 为任务详情。S31 只有对话文本，S105 的选项使用独立的应答格式。
export function readDialog(command, r) {
  const npcId = r.i32();
  const dialog = { npcId, options: [] };
  const text = () => plainText(r.string());
  if (command === 105 || command === 92) {
    dialog.title = text();
    dialog.text = text();
    dialog.tag = r.string();
    const count = r.i32();
    dialog.taskId = command === 105 ? r.string() : '';
    for (let i = 0; i < count; i++) {
      dialog.options.push({ title: text(), value: r.string() });
    }
    if (command === 92) {
      // S92 只在确认时回传第一个选项，商城购买另走专用界面。
      if (dialog.options[0]?.value === 'purchase') {
        dialog.warning = '购买请在游戏内操作';
        dialog.options = [];
      } else {
        dialog.options = dialog.options.slice(0, 1);
      }
    }
  } else if (command === 31) {
    r.string();
    r.string();
    dialog.text = text();
    dialog.name = text();
    r.string();
  } else {
    dialog.name = text();
    r.string();
    r.string();
    if (command === 29) {
      dialog.text = text();
      const count = r.i16();
      for (let i = 0; i < count; i++) {
        const option = { title: text(), value: r.string() };
        r.i16();
        r.string();
        r.i16();
        dialog.options.push(option);
      }
    } else {
      dialog.taskId = r.string();
      dialog.title = text();
      dialog.text = text();
      const action = r.i16();
      dialog.description = text();
      r.string();
      r.i16();
      dialog.level = r.i16();
      dialog.condition = text();
      const link = text();
      r.string();
      r.string();
      dialog.finishNpc = text();
      dialog.rewards = rewards(r);
      dialog.choices = rewards(r);
      const hideAccept = r.i16() === 1;
      r.i32();
      dialog.cost = text();
      dialog.members = text();
      const equipment = r.i16() === 1;
      // 装备上交有专用格子和二次确认，不能当成普通交付。文本链接使用继续动作。
      if (equipment) {
        dialog.warning = '需要选择上交装备，请在游戏内操作';
      } else if (link) {
        dialog.action = 2;
        dialog.label = link;
      } else if ([0, 1, 2].includes(action) && !(action === 0 && hideAccept)) {
        dialog.action = action;
        dialog.label = ['接取任务', '交付任务', '继续对话'][action];
      }
    }
  }
  r.end();
  return dialog;
}

export function dialogCommand(dialog, { option, reward }) {
  const w = new Writer().i32(dialog.npcId);
  if (Number.isInteger(option)) {
    const item = dialog.options[option];
    if (!item) {
      throw new Error('请选择当前对话中的选项');
    }
    if (dialog.tag !== undefined) {
      return [76, w.string(dialog.tag).string(item.value).string(dialog.taskId)];
    }
    return [23, w.string(item.value)];
  }
  if (!dialog.label) {
    throw new Error('当前对话没有可执行的任务操作');
  }
  w.string(dialog.taskId).i16(dialog.action);
  if (dialog.action === 1 && dialog.choices.length) {
    if (!dialog.choices.some(item => item.id === reward)) {
      throw new Error('请先选择一项任务奖励');
    }
    return [24, w.i16(1).string(String(reward))];
  }
  return [24, w.i16(0).string('')];
}
