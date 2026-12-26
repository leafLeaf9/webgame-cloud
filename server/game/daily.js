import { Writer } from './codec.js';
import { plainText } from './parsers.js';
import { readBonus, readLiveness, readLivenessGifts, readLivenessState, readOnlineGift } from './rewards.js';

function sendCommand(session, code, value = 0, second = 0, third = 0) {
  session.send(46, new Writer().i32(code).i32(value).i32(second).i32(third));
}

// 官方签到面板 S938 按月份发送每日奖励，日期以服务器为准。
function readCalendar(r) {
  const first = r.i32();
  const date = r.string();
  const day = Number(date.split('-')[2]);
  const days = r.i32();
  if (!Number.isInteger(day) || day < 1 || day > days || days > 31) {
    throw new Error('签到日历日期异常');
  }
  const entries = [];
  for (let i = 1; i <= days; i++) {
    const status = r.i32();
    r.string(); // 图标
    const name = plainText(r.string());
    r.string(); // 说明
    const count = r.i32();
    entries.push({ day: i, status, name, count });
  }
  const milestones = [];
  for (const target of [10, 20, 30]) {
    const size = r.i32();
    const items = [];
    for (let i = 0; i < size; i++) {
      r.string();
      const name = plainText(r.string());
      r.string();
      items.push({ name, count: r.i32() });
    }
    milestones.push({ target, items });
  }
  for (const milestone of milestones) {
    milestone.claimed = r.i32() !== 1;
  }
  r.i32(); // 补签价格和倍率仅用于付费补签
  r.string();
  r.end();
  return { date, day, first, entries, milestones };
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
  return {
    today: null, totals: null, calendar: null, map: null, destinations: null, pending: '', canCancel: false,
    login: null, event: null, onlineGift: null, fashionSigned: null, fashionPoints: null, wish: null, queue: null,
    liveness: { tasks: null, gifts: null, value: null, states: [] },
  };
}

export class DailyActions {
  state = initialState();

  constructor(session) {
    this.session = session;
    session.on('disconnected', () => {
      this.state = initialState();
    });
    session.on('system-message', message => {
      // 普通签到可能只收到 S41，同一批消息里还有独立的时装商城签到。
      if (this.state.pending === '签到' && ['今日已经签到成功', '签到成功'].includes(message.trim())) {
        this.state.today = { ...this.state.today, signed: true };
        const calendar = this.state.calendar;
        if (calendar) {
          calendar.entries[calendar.day - 1].status = 1;
        }
        session.emit('daily-result', '签到');
        session.update();
      }
      if (this.state.pending === '时装签到' && message.trim() === '时装商城每天只能签到一次') {
        this.state.fashionSigned = true;
        session.emit('daily-result', '时装签到');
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
        const calendar = readCalendar(r);
        const { day, date } = calendar;
        const { status, name, count } = calendar.entries[day - 1];
        if (state.calendar && state.calendar.date !== date) {
          state.fashionSigned = null;
          state.totals = null;
        }
        state.calendar = calendar;
        state.today = { date, day, signed: status === 1 || status === 2, name, count };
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
        const target = r.i32();
        r.end();
        state.totals = totals;
        const entry = state.calendar?.entries[day - 1];
        if (entry) {
          entry.status = status;
        }
        const milestone = state.calendar?.milestones.find(row => row.target === target);
        if (milestone) {
          milestone.claimed = true;
        }
        // update 为 0 时只更新统计，不能把统计回包当作签到成功。
        if (day > 0 && day <= 31 && status === 1 && (state.today?.day === day || state.pending === '签到')) {
          state.today = { ...(state.today?.day === day ? state.today : {}), day, signed: true };
          s.emit('daily-result', '签到');
        }
        break;
      }
      case 240:
        state.login = readBonus(r, false);
        break;
      case 241: {
        const type = r.i16();
        const freeTimes = r.i32();
        r.end();
        if (type === 0 && state.login) {
          state.login.freeTimes = freeTimes;
          delete state.login.free;
          s.emit('daily-result', '领取登录奖励');
        }
        break;
      }
      case 694: {
        const previous = state.event?.free;
        state.event = readBonus(r, true);
        s.emit('daily-result', '查询活动奖励');
        if (previous && !state.event.free) {
          s.emit('daily-result', '领取活动奖励');
        }
        break;
      }
      case 714:
        state.onlineGift = readOnlineGift(r);
        if (!state.onlineGift || state.onlineGift.readyAt > Date.now()) {
          s.emit('daily-result', '领取在线奖励');
        }
        break;
      case 744: {
        const previous = state.wish;
        const current = r.i16();
        const max = r.i16();
        r.string();
        const description = plainText(r.string());
        r.end();
        state.wish = { current, max, description };
        s.emit('daily-result', '查询祝福瓶');
        if (previous && current < previous.current) {
          s.emit('daily-result', '领取祝福奖励');
        }
        break;
      }
      case 749:
        state.liveness.tasks = readLiveness(r);
        s.emit('daily-result', '查询活跃度');
        break;
      case 750:
        state.liveness.gifts = readLivenessGifts(r);
        s.emit('daily-result', '读取活跃奖励');
        break;
      case 977:
        Object.assign(state.liveness, readLivenessState(r));
        s.emit('daily-result', '活跃度更新');
        break;
      case 891: {
        const type = r.i32();
        if (type === 2) {
          state.fashionPoints = r.i32();
        } else if (type === 3) {
          state.fashionSigned = r.i32() > 0;
          if (state.fashionSigned) {
            s.emit('daily-result', '时装签到');
          }
        }
        break;
      }
      case 168:
        state.destinations = readDestinations(r);
        s.emit('daily-result', '读取传送点');
        break;
      case 166: {
        // 读条结束不代表抵达，必须等服务器返回角色落点。
        if (state.pending === '飞行' && r.i32() === 2) {
          s.emit('daily-result', '取消飞行');
        }
        break;
      }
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
        s.records.stopGather();
        state.map = map;
        s.records.data.npcs = [];
        s.records.data.dialog = null;
        s.records.data.gathering = null;
        // 入场对话可能直接切图，不会再下发原 NPC 的对话框。
        const raid = s.records.data.raid;
        raid.entry = null;
        raid.tower = null;
        raid.levels = null;
        raid.auto = null;
        s.emit('records', { command });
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

  async #request(action, code, value = 0, second = 0, third = 0) {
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
      if (action === '领取活跃奖励') {
        const index = state.liveness.gifts.findIndex(item => item.id === value);
        return result === '活跃度更新' && state.liveness.states[index] === 2;
      }
      if (action === '飞行') {
        if (result === '取消飞行') {
          throw new Error('飞行已取消');
        }
        return result === '到达';
      }
      if (action !== '传送') {
        return result === action;
      }
      if (result === '传送失败') {
        throw new Error('尚未开启该地图传送点');
      }
      return result === '取消传送' || (result === '到达' && state.map.id === value);
    });
    try {
      sendCommand(s, code, value, second, third);
      if (code === 652) {
        state.bossReadyAt = Date.now() + 60000;
      }
      if (code === 695 && value === 2) {
        state.liveReadyAt = Date.now() + 3000;
      }
      const result = await reply.promise;
      if (result === '取消传送') {
        s.log('info', '传送已取消');
        return { cancelled: true };
      }
      s.log('success', action === '传送' ? `已到达「${state.map.name}」` : `${action}完成`, 'daily');
      return state;
    } catch (error) {
      s.log('warn', `${action}未完成确认：${error.message}`, 'daily');
      throw error;
    } finally {
      reply.cancel();
      state.pending = '';
      state.canCancel = false;
      s.update();
    }
  }

  async runSelected(actions, roleId) {
    const s = this.session;
    const state = this.state;
    if (s.state !== 'online' || !s.selectedRole || roleId !== s.selectedRole.id) {
      throw new Error('当前角色已变更，请重新选择日常');
    }
    if (state.queue || state.pending || s.busy || s.batchRunning) {
      throw new Error('请等待当前操作完成');
    }
    // 仅允许签到和免费领取，按固定顺序逐项复用单次操作的资格检查与回包确认。
    const options = [
      ['check-in', () => this.checkIn()], ['fashion', () => this.fashion()],
      ['login-gift', () => this.loginGift()], ['event-gift', () => this.eventGift()],
      ['online-gift', () => this.onlineGift()], ['wish-gift', () => this.wishGift()],
    ];
    if (!Array.isArray(actions) || !actions.length || actions.length > options.length) {
      throw new Error('请勾选要执行的日常');
    }
    const tasks = options.filter(([id]) => actions.includes(id));
    if (tasks.length !== actions.length) {
      throw new Error('日常项目重复或不支持');
    }
    const queue = { done: 0, total: tasks.length, stopping: false };
    state.queue = queue;
    try {
      for (const [, run] of tasks) {
        if (queue.done && !queue.stopping) {
          state.pending = '日常间隔';
          s.update();
          await new Promise(resolve => setTimeout(resolve, 1000));
          state.pending = '';
        }
        // 断线会重置整个角色状态，旧任务绝不能继续在新角色上运行。
        if (this.state !== state || queue.stopping) {
          break;
        }
        await run();
        queue.done++;
      }
      return queue;
    } finally {
      state.queue = null;
      if (this.state === state) {
        s.log('info', `所选日常已结束，确认完成 ${queue.done}/${queue.total} 项`, 'daily');
        s.update();
      }
    }
  }

  stopSelected() {
    if (this.state.queue) {
      this.state.queue.stopping = true;
      this.session.update();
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

  fashion() {
    if (this.state.fashionSigned) {
      throw new Error('今日时装已签到');
    }
    return this.#request('时装签到', 894, 1);
  }

  loginGift() {
    if (!this.state.login?.free) {
      throw new Error('暂无免费登录奖励');
    }
    return this.#request('领取登录奖励', 259);
  }

  event() {
    return this.#request('查询活动奖励', 678);
  }

  eventGift() {
    const gift = this.state.event?.free;
    if (!gift) {
      throw new Error('请先查询可领取的免费活动奖励');
    }
    return this.#request('领取活动奖励', 679, 0, gift.id);
  }

  onlineGift() {
    const gift = this.state.onlineGift;
    if (!gift || gift.readyAt > Date.now()) {
      throw new Error('在线奖励尚未开放');
    }
    return this.#request('领取在线奖励', 802);
  }

  wish() {
    return this.#request('查询祝福瓶', 693, 1);
  }

  wishGift() {
    const wish = this.state.wish;
    if (!wish || wish.max <= 0 || wish.current < wish.max) {
      throw new Error('请先查询并确认祝福瓶已满');
    }
    return this.#request('领取祝福奖励', 693, 2);
  }

  async liveness() {
    // 官方先缓存奖励定义，再查询当前活跃任务。两个回包的奖励按位置关联。
    const state = this.state;
    if (state.liveReadyAt > Date.now()) {
      throw new Error('活跃度查询间隔为 3 秒');
    }
    if (!state.liveness.gifts) {
      await this.#request('读取活跃奖励', 695, 1);
      if (this.state !== state) {
        throw new Error('角色已切换，请重新查询');
      }
    }
    return this.#request('查询活跃度', 695, 2);
  }

  livenessGift(id) {
    const { gifts, states } = this.state.liveness;
    const index = gifts?.findIndex(item => item.id === id) ?? -1;
    if (index < 0 || states.length !== gifts.length || states[index] !== 1) {
      throw new Error('当前档位不可领取，请刷新活跃度');
    }
    return this.#request('领取活跃奖励', 696, id);
  }

  activities() {
    return this.#request('读取活动', 182, 1, 1, 1);
  }

  bosses() {
    // 官方公告面板 BOSS_QUERY_DELAY 为 60 秒，重复点击只查看上次的列表。
    const remaining = this.state.bossReadyAt - Date.now();
    if (remaining > 0) {
      throw new Error(`请在 ${Math.ceil(remaining / 1000)} 秒后再查询首领`);
    }
    return this.#request('查询首领', 652);
  }

  inbox() {
    return this.#request('读取邮箱', 274);
  }

  world() {
    return this.#request('读取世界地图', 315);
  }

  mapDetail(id) {
    if (!this.session.records.data.world.some(row => row.id === id)) {
      throw new Error('请从世界地图中选择地点');
    }
    return this.#request('查询地图 ' + id, 316, id);
  }

  refreshMaps() {
    return this.#request('读取传送点', 171);
  }

  fly(x, y) {
    return this.#request('飞行', 169, 0, x, y);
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
