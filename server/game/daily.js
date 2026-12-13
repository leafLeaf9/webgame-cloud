import { Writer } from './codec.js';
import { plainText } from './parsers.js';

function sendCommand(session, code, value = 0) {
  session.send(46, new Writer().i32(code).i32(value).i32(0).i32(0));
}

// 官方签到面板 S938 按月份发送每日奖励，日期以服务器为准。
function readToday(r) {
  r.i32(); // 当月第一天是星期几
  const date = r.string();
  const day = Number(date.split('-')[2]);
  const days = r.i32();
  if (!Number.isInteger(day) || day < 1 || day > days || days > 31) {
    throw new Error('签到日历日期异常');
  }
  for (let i = 1; i <= days; i++) {
    const status = r.i32();
    r.string(); // 图标
    const name = plainText(r.string());
    r.string(); // 说明
    const count = r.i32();
    if (i === day) {
      // 后续日期、累计奖励和补签费用不用于今日签到。
      return { date, day, signed: status === 1 || status === 2, name, count };
    }
  }
}

function readDestinations(r) {
  const count = r.i32();
  if (count < 0 || count > r.remaining / 6) {
    throw new Error('传送点数量异常');
  }
  const maps = Array.from({ length: count }, () => ({ name: plainText(r.string()), id: r.i32() }));
  r.end();
  return maps.sort((a, b) => a.id - b.id);
}

function initialState() {
  return { today: null, totals: null, map: null, destinations: null, pending: '', canCancel: false };
}

export class DailyActions {
  state = initialState();

  constructor(session) {
    this.session = session;
    session.on('disconnected', () => {
      this.state = initialState();
    });
    session.on('system-message', message => {
      // 妖火抓包中普通签到可能只收到 S41，同一批消息里还有独立的时装商城签到。
      if (this.state.pending === '签到' && ['今日已经签到成功', '签到成功'].includes(message.trim())) {
        this.state.today = { ...this.state.today, signed: true };
        session.emit('daily-result', '签到');
        session.update();
      }
      if (this.state.pending === '传送' && message.includes('您尚未开启该地图传送点')) {
        session.emit('daily-result', '传送失败');
      }
    });
  }

  handle(command, r) {
    const s = this.session;
    const state = this.state;
    switch (command) {
      case 938: {
        state.today = readToday(r);
        s.emit('daily-result', '查询签到');
        if (state.today.signed) {
          s.emit('daily-result', '签到');
        }
        break;
      }
      case 939: {
        const totals = { days: r.i32(), normal: r.i32(), extra: r.i32() };
        const day = r.i32();
        const status = r.i32();
        r.i32(); // 累计奖励档位
        r.end();
        state.totals = totals;
        // update 为 0 时只更新统计，不能把统计回包当作签到成功。
        if (day > 0 && day <= 31 && status === 1 && (state.today?.day === day || state.pending === '签到')) {
          state.today = { ...(state.today?.day === day ? state.today : {}), day, signed: true };
          s.emit('daily-result', '签到');
        }
        break;
      }
      case 168:
        state.destinations = readDestinations(r);
        s.emit('daily-result', '读取传送点');
        break;
      case 167: {
        // 官方进度面板也用于祈福等活动，只有 0、1、2 属于地图传送。
        const status = r.i32();
        if (state.pending !== '传送' || ![0, 1, 2].includes(status)) {
          return;
        }
        state.canCancel = status === 0;
        if (status === 2) {
          s.emit('daily-result', '取消传送');
        }
        break;
      }
      case 85: {
        const map = { id: r.i32(), name: plainText(r.string()) };
        r.i32();
        r.i32();
        r.i32();
        r.end();
        state.map = map;
        state.canCancel = false;
        break;
      }
      case 22: {
        const x = r.i16();
        const y = r.i16();
        r.end();
        // 官方 receiveRoleStartPoint 在首次入场和切图后均应答进入地图。
        sendCommand(s, 71);
        if (state.map) {
          state.map = { ...state.map, x, y };
          s.emit('daily-result', '到达');
        }
        break;
      }
    }
    s.update();
  }

  async #request(action, code, value = 0) {
    const s = this.session;
    const state = this.state;
    if (s.state !== 'online') {
      throw new Error('请先登录角色');
    }
    if (s.busy || s.batchRunning || state.pending) {
      throw new Error('请等待当前操作完成');
    }
    state.pending = action;
    s.update();
    const reply = s.waitFor('daily-result', result => {
      if (action !== '传送') {
        return result === action;
      }
      if (result === '传送失败') {
        throw new Error('尚未开启该地图传送点');
      }
      return result === '取消传送' || (result === '到达' && state.map.id === value);
    });
    try {
      sendCommand(s, code, value);
      const result = await reply.promise;
      if (result === '取消传送') {
        s.log('info', '传送已取消');
        return { cancelled: true };
      }
      s.log('success', action === '传送' ? `已到达「${state.map.name}」` : `${action}完成`);
      return state;
    } catch (error) {
      s.log('warn', `${action}未完成确认：${error.message}`);
      throw error;
    } finally {
      reply.cancel();
      state.pending = '';
      state.canCancel = false;
      s.update();
    }
  }

  checkIn() {
    if (this.state.today?.signed) {
      throw new Error('当日已签到，跨天后请刷新签到');
    }
    // 官方 sendSingInDayData 的参数 0 为查询、1 为普通签到、2 为付费补签。
    return this.#request('签到', 934, 1);
  }

  refreshCheckIn() {
    return this.#request('查询签到', 934);
  }

  refreshMaps() {
    return this.#request('读取传送点', 171);
  }

  teleport(id) {
    const target = this.state.destinations?.find(map => map.id === id);
    if (!target || target.id === this.state.map?.id) {
      throw new Error('请从当前角色的传送点列表选择其他地图');
    }
    return this.#request('传送', 172, id);
  }

  cancel() {
    if (!this.state.canCancel || this.state.pending !== '传送') {
      throw new Error('当前没有可取消的传送');
    }
    // 官方 173 只在取消读条时发出，正常到达无需发送。
    sendCommand(this.session, 173);
    this.state.canCancel = false;
    this.session.update();
  }
}
