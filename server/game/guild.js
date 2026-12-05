import { inflateSync } from 'node:zlib';
import { createXlsx } from '../xlsx.js';
import { Reader, Writer } from './codec.js';

/** 官方 S2007 返回压缩的完整成员数组，界面上的 50 人分页不产生网络翻页。 */
export function parseGuild(buffer) {
  const envelope = new Reader(buffer);
  const r = new Reader(inflateSync(envelope.take(envelope.u16()), { maxOutputLength: 8 * 1024 * 1024 }));
  const guild = { id: r.i32(), name: r.string(), level: r.i32(), capacity: r.i32(), online: r.i32(), offline: r.i32(),
    introduction: r.string(), announcement: r.string(), internalAnnouncement: r.string() };
  const count = r.i16();
  if (count < 0 || count > 10000) throw new Error('帮会成员数量异常');
  guild.members = Array.from({ length: count }, () => ({
    id: r.i32(), name: r.string(), job: r.string(), level: r.i32(), status: r.i32(), position: r.string(),
    rankId: r.i32(), rank: r.string(), time: r.string(), remark: r.string(), officerRemark: r.string(),
    contribution: r.i32(), hallId: r.i32(), hall: r.string(), lastOnline: r.string(),
  }));
  // 后续为帮会设施字段，与成员导出无关；至少校验官方固定尾部长度。
  if (r.remaining < 52) throw new Error('帮会回包不完整');
  if (new Set(guild.members.map(m => m.id)).size !== count) throw new Error('帮会列表存在重复成员，请刷新');
  if (count !== guild.online + guild.offline) throw new Error(`帮会列表不完整：收到 ${count} 人，服务器统计 ${guild.online + guild.offline} 人`);
  guild.loadedAt = new Date().toISOString();
  return guild;
}

export class GuildService {
  constructor(session) {
    this.session = session;
    this.state = { loading: false, data: null, error: '' };
    this.lastRequest = 0;
    session.on('disconnected', () => { this.state.data = null; });
    session.on('guild-packet', buffer => {
      try { session.emit('guild-result', { data: parseGuild(buffer) }); }
      catch (error) { session.emit('guild-result', { error: error.message }); }
    });
  }
  snapshot() { return this.state; }
  async refresh() {
    const s = this.session;
    if (s.state !== 'online') throw new Error('请先登录角色');
    if (this.state.loading) throw new Error('正在读取帮会成员');
    this.state = { ...this.state, loading: true, error: '' };
    const generation = s.generation;
    try {
      // 所有帮会请求至少间隔一秒，包括连续点击刷新。
      // 留出计时器与系统调度误差，实际请求间隔保证不小于 1 秒。
      const delay = Math.max(0, 1050 - (Date.now() - this.lastRequest));
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (generation !== s.generation || s.state !== 'online') throw new Error('会话已变更，请重新读取帮会');
      const reply = s.waitFor('guild-result', () => true, 15000);
      let value;
      try {
        this.lastRequest = Date.now();
        s.send(46, new Writer().i32(141).i32(0).i32(0).i32(0));
        value = await reply.promise;
      } finally { reply.cancel(); }
      if (value.error) throw new Error(value.error);
      this.state.data = value.data;
      s.log('success', `已读取「${value.data.name}」完整帮会成员 ${value.data.members.length} 人`, 'guild');
      return this.state;
    } catch (error) {
      this.state.error = error.message;
      this.state.data = null;
      throw error;
    } finally { this.state.loading = false; }
  }
  async workbook() {
    const data = this.state.data;
    if (!data || this.session.state !== 'online') throw new Error('请先读取完整帮会成员');
    const columns = [
      ['成员编号', 'id', 15], ['姓名', 'name', 24], ['所在分线/位置', 'position', 25], ['等级', 'level', 10],
      ['职业', 'job', 12], ['职位', 'title', 22], ['贡献度', 'contribution', 16], ['在线状态', 'online', 12],
      ['堂口', 'hall', 16], ['职级', 'rank', 16], ['时间', 'time', 24], ['最后在线', 'lastOnline', 24],
      ['个人备注', 'remark', 35], ['官员备注', 'officerRemark', 35],
    ];
    const rows = data.members.map(member => {
      const row = { ...member, title: `${member.hall}${member.rank}`, online: member.status === 1 ? '在线' : '离线' };
      return columns.map(c => row[c[1]]);
    });
    return createXlsx([
      { name: '帮会成员', columns: columns.map(c => [c[0], c[2]]), rows, filter: true },
      { name: '导出信息', columns: [['项目', 18], ['内容', 80]], rows: [
        ['帮会', data.name], ['成员总数', data.members.length], ['在线人数', data.online], ['读取时间', data.loadedAt],
        ['说明', '全部成员来自同一份服务器完整列表，在线状态为读取时快照。'],
      ] },
    ]);
  }
}
