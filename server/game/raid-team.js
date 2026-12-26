import { Writer } from './codec.js';
import { plainText } from './parsers.js';
import { list, replaceById } from './record-fields.js';

// 副本团队与普通队伍的名单、申请、邀请相互独立。
export function emptyRaidTeam() {
  return { members: [], capacity: 0, requests: [], invitation: null, match: null, refreshRequested: false };
}

export function receiveRaidTeam(records, command, r) {
  const data = records.data;
  const team = data.raidTeam;
  switch (command) {
    case 270: {
      r.string();
      r.string();
      const capacity = r.i32();
      const members = list(r, r.i32(), () => ({
        id: r.i32(), name: plainText(r.string()), level: r.i32(), job: plainText(r.string()),
      }));
      r.end();
      if (team.members.map(m => m.id).join() !== members.map(m => m.id).join()) {
        records.stopRoute('副本团队成员发生变化');
      }
      team.refreshRequested = false;
      team.capacity = capacity;
      team.members = members;
      if (members.length) {
        team.invitation = null;
      }
      team.requests = team.requests.filter(row => !members.some(m => m.id === row.id));
      break;
    }
    case 271: {
      const request = { id: r.i32(), name: plainText(r.string()), job: plainText(r.string()), level: r.i32() };
      r.end();
      replaceById(team.requests, request);
      break;
    }
    case 272: {
      const invitation = { teamId: r.string(), id: Number(r.string()), name: plainText(r.string()) };
      r.end();
      team.invitation = invitation;
      break;
    }
    case 273: {
      const id = r.i32();
      const all = r.i32() !== 0;
      team.requests = all ? [] : team.requests.filter(row => row.id !== id);
      break;
    }
    case 274:
      records.stopRoute('已退出副本团队');
      data.raidTeam = emptyRaidTeam();
      data.raid.entry = null;
      break;
    case 278: {
      // 同进度查询回包没有原副本实例编号，页面显示服务端返回的团长和团队信息供核对。
      const match = {
        teamId: r.string(), id: r.i32(), name: plainText(r.string()), level: r.i32(),
        job: plainText(r.string()), count: r.i32(), capacity: r.i32(),
      };
      r.end();
      team.match = match;
      break;
    }
  }
  records.session.emit('records', { command });
}

function numbers(code, first = 0, second = 0) {
  return [46, new Writer().i32(code).i32(first).i32(second).i32(0)];
}

function strings(code, first, second = 0, third = 0) {
  return [181, new Writer().i32(code).string(first).string(second).string(third)];
}

export function raidTeamAction(records, { roleId, action, id, teamId, accept }) {
  records.checkAction(roleId);
  const s = records.session;
  const data = records.data;
  const team = data.raidTeam;
  const members = team.members;
  const leader = members[0]?.id === roleId;
  const invited = team.invitation;
  const recruitment = data.recruitment;
  const onRoster = members.some(row => row.id === id);
  const room = team.capacity === 0 || members.length < team.capacity;
  const send = (label, packet) => {
    s.send(...packet);
    s.log('info', label + '已提交，以服务器团队名单为准', 'daily');
    return { sent: true };
  };

  if (action === 'refresh') {
    // 299 是切换管理页的通知，实测可能不推送名单。保留旧名单，不阻塞其他操作。
    team.refreshRequested = true;
    const result = send('查询副本团队', numbers(299));
    s.emit('records');
    return result;
  }
  if (action === 'same' && id && data.progress?.some(row => row.instance === id)) {
    team.match = null;
    s.emit('records');
    return records.perform('查询同进度团队', roleId, strings(304, id), e => e.command === 278);
  }
  if (action === 'create' && !members.length) {
    return records.perform('创建副本团队', roleId, numbers(289), e =>
      e.command === 270 && team.members[0]?.id === roleId);
  }
  if (action === 'leave' && members.length) {
    return records.perform('退出副本团队', roleId, numbers(291), e => e.command === 274);
  }
  if (action === 'join' && !members.length && teamId && id !== roleId) {
    const listed = recruitment?.teams && recruitment.rows.some(row => row.teamId === teamId && row.id === id);
    if (listed || (team.match?.teamId === teamId && team.match.id === id)) {
      return send('入团申请', strings(290, teamId));
    }
  }
  if (action === 'invite' && leader && room && !onRoster && !recruitment?.teams) {
    if (recruitment?.rows.some(row => row.id === id)) {
      return send('副本邀请', numbers(292, id));
    }
  }
  if (action === 'reply' && !members.length && invited && invited.id === id && invited.teamId === teamId &&
      typeof accept === 'boolean') {
    const result = send('回复副本邀请', strings(295, teamId, Number(accept), id));
    team.invitation = null;
    s.emit('records');
    return result;
  }
  if (action === 'review' && leader && team.requests.some(row => row.id === id) && typeof accept === 'boolean') {
    if (!accept || room) {
      const result = send('审批入团申请', numbers(294, id, Number(accept)));
      team.requests = team.requests.filter(row => row.id !== id);
      s.emit('records');
      return result;
    }
  }
  if (leader && onRoster && id !== roleId) {
    if (action === 'transfer') {
      return records.perform('移交团长', roleId, numbers(293, id), e => e.command === 270 && team.members[0]?.id === id);
    }
    if (action === 'kick') {
      return records.perform('移出副本团队', roleId, numbers(296, id), e =>
        e.command === 270 && !team.members.some(row => row.id === id));
    }
  }
  throw new Error('团队或招募状态已变化，请核对成员和可用名额');
}
