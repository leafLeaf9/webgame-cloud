import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { Reader, Writer } from './codec.js';
import { parseLines, parseRoles, parseInventory, parseItem, plainText } from './parsers.js';
import { replyHeartbeat } from './heartbeat.js';
import { Transport } from './transport.js';
import { DailyActions } from './daily.js';
import { RoleRecords } from './records.js';

const md5 = (value) => createHash('md5').update(value).digest('hex');
const ERRORS = {
  '-4': '账号或密码不正确',
  '-5': '账号已被锁定',
  '-8': '登录状态失效',
  '-888': '网页登录凭据无效，请使用账号密码',
  '-1': '操作失败',
};
const key = (item) => `${item.bagId}:${item.index}`;

export class GameSession extends EventEmitter {
  state = 'disconnected';
  lines = [];
  roles = [];
  selectedRole = null;
  line = null;
  server = null;
  items = new Map();
  bags = [];
  inventoryAt = null;
  lastReceivedAt = null;
  lastHeartbeatAt = null;
  heartbeatCount = 0;
  heartbeatAuth = 0;
  logs = [];
  logId = 0;
  packetCount = 0;
  transport = null;
  generation = 0;
  token = '';
  autoHighest = true;
  preferredLine = null;
  protection = { status: 'unknown', message: '登录后检查二级保护' };
  #protectionPassword = '';
  protectionStarted = false;
  operation = 0;
  busy = false;
  mailStatus = null;
  waiters = new Set();
  constructor({ registry, icons, transportFactory = () => new Transport() }) {
    super();
    this.registry = registry;
    this.icons = icons;
    this.daily = new DailyActions(this);
    this.records = new RoleRecords(this);
    this.fleeVersion = 0;
    this.on('disconnected', () => {
      this.inBattle = false;
    });
    this.transportFactory = transportFactory;
    this.watchdog = setInterval(() => {
      if (
        ['online', 'entering'].includes(this.state) &&
        this.lastReceivedAt &&
        Date.now() - this.lastReceivedAt > 120000
      ) {
        this.log('error', '连接长时间没有数据，已停止会话，请重新登录');
        this.disconnect('游戏连接超时');
      }
    }, 10000);
    this.watchdog.unref();
  }
  phaseTimeout(message, milliseconds = 25000) {
    clearTimeout(this.phaseTimer);
    this.phaseTimer = setTimeout(() => this.disconnect(message), milliseconds);
    this.phaseTimer.unref();
  }
  log(level, message, source = 'client') {
    const entry = {
      id: ++this.logId,
      time: new Date().toISOString(),
      level,
      source,
      message: plainText(message).slice(0, 6000),
    };
    this.logs.push(entry);
    if (this.logs.length > 1000) this.logs.shift();
    this.emit('log', entry);
    return entry;
  }
  update() {
    this.emit('state');
  }
  snapshot() {
    const bag = this.bags.find((b) => b.id === 1);
    return {
      state: this.state,
      server: this.server,
      lines: this.lines,
      line: this.line,
      roles: this.roles,
      selectedRole: this.selectedRole,
      autoHighest: this.autoHighest,
      protection: this.protection,
      daily: this.daily.state,
      bags: this.bags,
      unlockedSlots: Math.max(0, Math.min(216, bag?.unlocked ?? 0)),
      // 实例标识只在服务器内用于邮寄核对，网页无需持有。
      items: [...this.items.values()]
        .filter((i) => [1, 110].includes(i.bagId))
        .map(({ instanceId, ...item }) => ({
          ...item,
          // 保存服务器发来的官方 HTML，tooltip 不另造说明文本。
          description: item.description,
          prop: plainText(item.prop),
          iconUrl: this.icons?.url(item.image) ?? null,
        })),
      inventoryAt: this.inventoryAt,
      lastReceivedAt: this.lastReceivedAt,
      lastHeartbeatAt: this.lastHeartbeatAt,
      heartbeatCount: this.heartbeatCount,
      packetCount: this.packetCount,
      busy: this.busy,
      batchRunning: Boolean(this.batchRunning),
      mailStatus: this.mailStatus,
    };
  }
  installTransport(transport) {
    this.transport = transport;
    transport.on('frame', (frame) => {
      if (this.transport !== transport) return;
      this.packetCount++;
      this.lastReceivedAt = Date.now();
      try {
        this.handle(frame.command, frame.payload);
      } catch (error) {
        this.log('error', `解析消息 ${frame.command} 失败：${error.message}`);
        this.emit('protocol-error', { command: frame.command, error });
        if ([0, 12, 33, 36, 37, 83, 178, 200, 201, 223].includes(frame.command))
          this.disconnect('关键协议解析失败');
      }
    });
    transport.on('fault', (error) => {
      if (this.transport === transport) this.log('error', `网络异常：${error.message}`);
    });
    transport.on('closed', () => {
      if (this.transport !== transport) return;
      clearTimeout(this.phaseTimer);
      this.transport = null;
      this.token = '';
      this.state = 'disconnected';
      this.#protectionPassword = '';
      this.protectionStarted = false;
      this.protection = { status: 'unknown', message: '会话已退出' };
      this.inventoryAt = null;
      this.log('warn', '游戏连接已关闭；背包显示的是断线前快照，不能继续邮寄');
      this.emit('disconnected');
      this.update();
    });
  }
  async login({
    username,
    password,
    protectionPassword = '',
    serverCode,
    autoHighest = true,
    lineNumber,
    forceLogin = false,
  }) {
    if (this.busy || this.batchRunning) throw new Error('邮寄任务执行期间不能更换账号');
    if (!username?.trim() || !password) throw new Error('请填写账号和密码');
    if (lineNumber !== undefined && ![1, 2, 3, 4].includes(Number(lineNumber)))
      throw new Error('请选择一线至四线');
    this.disconnect();
    if (typeof protectionPassword !== 'string' || protectionPassword.length > 100)
      throw new Error('二级保护密码格式无效');
    this.#protectionPassword = protectionPassword;
    this.protection = { status: 'unknown', message: '进入角色后自动检查二级保护' };
    const generation = this.generation;
    this.items.clear();
    this.bags = [];
    this.lines = [];
    this.roles = [];
    this.selectedRole = null;
    this.line = null;
    this.heartbeatCount = 0;
    this.heartbeatAuth = 0;
    this.lastHeartbeatAt = null;
    this.packetCount = 0;
    this.autoHighest = Boolean(autoHighest);
    this.forceLogin = forceLogin === true;
    this.preferredLine = lineNumber === undefined ? null : Number(lineNumber);
    this.state = 'connecting';
    this.update();
    try {
      const config = await this.registry.config(serverCode);
      if (generation !== this.generation) throw new Error('登录已取消');
      this.server = { code: config.server.code, name: config.server.name };
      this.operation = config.operation;
      this.log('info', `正在连接 ${config.server.name} 登录服务器`);
      const transport = this.transportFactory();
      this.installTransport(transport);
      await transport.connect(config.ip, config.ports);
      if (generation !== this.generation || transport !== this.transport)
        throw new Error('登录已取消');
      this.state = 'authenticating';
      this.phaseTimeout('登录服务器响应超时，请重新登录');
      transport.send(0, new Writer().string(username.trim()).string(password).build());
      // 会话本身不保存密码；账号库由 HTTP 层在进入角色成功后独立加密保存。
      this.log('info', '已提交登录请求，等待服务器返回线路');
      this.update();
    } catch (error) {
      if (generation === this.generation) {
        this.disconnect();
        this.log('error', error.message);
      }
      throw error;
    }
  }
  connectPreferredLine() {
    if (this.state !== 'lines' || !this.token || !this.preferredLine) return;
    const number = this.preferredLine;
    const label = ['一', '二', '三', '四'][number - 1];
    // 预选只记录线号；实际 IP、端口仍以本次登录返回的官方线路表为准。
    const line = this.lines.find(
      (value) => value.name.includes(`${label}线`) || value.name.includes(`${number}线`),
    );
    if (!line) {
      this.disconnect(`当前大区未提供${label}线，请重新选择线路登录`);
      return;
    }
    this.log('info', `按登录前预选自动连接${label}线`);
    void this.chooseLine(line.id).catch(() => {});
  }
  async unlockProtection(password) {
    if (this.state !== 'online' || this.busy) throw new Error('请在角色在线且未邮寄时解锁');
    if (['checking', 'unlocking'].includes(this.protection.status))
      throw new Error('二级保护正在处理中');
    if (typeof password !== 'string' || password.length > 100)
      throw new Error('二级保护密码格式无效');
    const generation = this.generation;
    this.protection = { status: 'checking', message: '正在查询二级保护状态' };
    this.update();
    try {
      const query = this.waitFor('protection', () => true, 8000);
      let code;
      let noProtectionListener;
      let noProtectionFound = false;
      try {
        this.send(181, new Writer().i32(961).string('').string('').string(''));
        // 没有设置保护密码时，官方服务器返回系统文字而不回 S975。
        const noProtection = new Promise(resolve => {
          noProtectionListener = message => {
            if (/没有设定保护密码|没有设置保护密码|未设置保护密码/.test(message)) {
              noProtectionFound = true;
              resolve('-1');
            }
          };
          this.on('system-message', noProtectionListener);
        });
        code = await Promise.race([query.promise, noProtection]);
      } catch (error) {
        query.cancel();
        throw error;
      } finally {
        query.cancel();
        if (noProtectionListener) this.off('system-message', noProtectionListener);
      }
      if (code === '-1') {
        this.protection = {
          status: 'unlocked',
          message: noProtectionFound ? '角色未设置二级保护' : '服务器已确认解除保护',
        };
        if (noProtectionFound) this.log('info', '角色未设置二级保护，可以继续操作');
        this.update();
        return;
      }
      if (!password) {
        this.protection = { status: 'locked', message: '需要二级保护密码，请输入后解锁' };
        this.update();
        return;
      }
      this.protection = { status: 'unlocking', message: '正在验证二级保护密码' };
      this.update();
      // 一次提交只验证一次；错误或超时后必须由用户重新输入，绝不自动重试。
      const validation = this.waitFor(
        'protection',
        (value) => {
          if (value === '-1') return true;
          throw new Error('二级保护验证未通过，请检查密码或服务器提示');
        },
        8000,
      );
      const rejected = (message) => {
        if (/(二级|保护|密码).*(错误|不正确|失败|次数|锁定)/.test(message)) validation.cancel();
      };
      this.on('system-message', rejected);
      try {
        this.send(181, new Writer().i32(962).string(password).string('').string(''));
        await validation.promise;
      } finally {
        this.off('system-message', rejected);
        validation.cancel();
      }
      if (generation !== this.generation) return;
      this.protection = { status: 'unlocked', message: '二级保护已解锁' };
      this.log('success', '二级保护解锁成功，可以执行邮寄操作');
    } catch (error) {
      if (generation !== this.generation) return;
      this.protection = {
        status: 'failed',
        message: '二级解锁未完成，请检查密码或服务器提示；不会自动重试',
      };
      this.log('error', this.protection.message);
    } finally {
      password = '';
      if (generation === this.generation) {
        this.update();
      }
    }
  }
  startProtection() {
    if (this.protectionStarted) return;
    this.protectionStarted = true;
    const password = this.#protectionPassword;
    this.#protectionPassword = '';
    void this.unlockProtection(password);
  }
  async chooseLine(id) {
    if (this.state !== 'lines' || !this.token) throw new Error('请先完成账号登录');
    const line = this.lines.find((l) => l.id === id);
    if (!line) throw new Error('线路不存在');
    const generation = this.generation;
    this.line = line;
    this.state = 'connecting-line';
    const old = this.transport;
    this.log('info', `等待 2 秒后连接 ${line.name}`);
    this.update();
    try {
      // 先保留登录服连接 2 秒，再进入线路；等待期间退出必须取消后续操作。
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (generation !== this.generation || this.transport !== old || this.state !== 'connecting-line') {
        throw new Error('线路连接已取消');
      }
      this.transport = null;
      old?.close();
      const transport = this.transportFactory();
      this.installTransport(transport);
      this.heartbeatAuth = 0;
      this.log('info', `正在连接 ${line.name}`);
      await transport.connect(line.ip, line.ports);
      if (generation !== this.generation || transport !== this.transport)
        throw new Error('线路连接已取消');
      const signature = md5(`${this.operation}${line.id}${md5('tspk')}`) + ' ';
      this.state = 'loading-roles';
      this.phaseTimeout('读取角色列表超时，请重新登录');
      transport.send(
        6,
        new Writer().string(this.token).i32(this.forceLogin ? 1 : 0).i32(this.operation).string(signature).build(),
      );
      this.token = '';
      this.log('info', '线路已连接，正在读取角色列表');
      this.update();
    } catch (error) {
      if (generation === this.generation) {
        this.disconnect();
        this.log('error', error.message);
      }
      throw error;
    }
  }
  chooseRole(id) {
    if (this.state !== 'roles') throw new Error('当前不能选择角色');
    const role = this.roles.find((r) => r.id === Number(id));
    if (!role) throw new Error('角色不存在');
    this.selectedRole = role;
    this.state = 'entering';
    this.items.clear();
    this.bags = [];
    this.inventoryAt = null;
    this.phaseTimeout('等待角色背包超时，请重新登录', 45000);
    this.transport.send(10, new Writer().i32(role.id).build());
    this.log('info', `选择角色：${role.name}（${role.level}级），等待背包数据`);
    this.update();
  }
  disconnect(reason) {
    clearTimeout(this.phaseTimer);
    this.generation++;
    const transport = this.transport;
    this.transport = null;
    transport?.close();
    this.state = 'disconnected';
    this.token = '';
    this.inventoryAt = null;
    this.lastReceivedAt = null;
    this.#protectionPassword = '';
    this.protectionStarted = false;
    this.protection = { status: 'unknown', message: '会话已退出' };
    if (reason) this.log('warn', reason);
    this.emit('disconnected');
    this.update();
  }
  dispose() {
    this.disconnect();
    clearInterval(this.watchdog);
  }
  flee({ roleId, version }) {
    const battle = this.records.data.battle;
    if (this.state !== 'online' || !this.selectedRole || this.selectedRole.id !== roleId || !this.inBattle) {
      throw new Error('当前角色未在战斗中');
    }
    const expired = !battle?.sceneEscape && battle?.deadline && Date.now() >= battle.deadline;
    if (!battle?.canFlee || version !== battle.version || expired) {
      throw new Error('当前回合不可逃跑，请等待角色行动');
    }
    // 场景逃跑与回合菜单是两个入口。宠物菜单中的 C39 是召回，只能使用场景入口。
    battle.canFlee = false;
    this.emit('records');
    if (battle.sceneEscape) {
      this.send(46, new Writer().i32(1012).i32(0).i32(0).i32(0));
    } else {
      this.send(39);
    }
    this.log('info', '已提交逃跑请求，等待服务器处理', 'daily');
    return { sent: true };
  }

  send(command, writer = new Writer()) {
    if (!this.transport) throw new Error('游戏连接已断开');
    this.transport.send(command, writer.build());
  }
  handle(command, buffer) {
    const r = new Reader(buffer);
    switch (command) {
      case 0: {
        const type = r.i16();
        const text = r.string();
        const message = ERRORS[text] ?? `服务器拒绝操作：${text}（类型 ${type}）`;
        this.log('error', message, 'server');
        this.emit('server-error', new Error(message));
        if (['authenticating', 'loading-roles', 'entering'].includes(this.state))
          this.disconnect('登录未完成');
        break;
      }
      case 1:
        this.log('success', '账号验证成功', 'server');
        break;
      case 202: {
        // 账号已有在线会话时，官方返回上次线路的快捷凭据，而非常规线路表。
        this.token = r.string();
        const line = { id: r.string(), name: r.string(), ip: r.string(), ports: r.string(), state: r.i32() };
        r.end();
        this.lines = [line];
        this.state = 'lines';
        this.log('warn', `账号已有游戏会话，服务器指定上次线路「${line.name}」；${this.forceLogin ? '正在强制登录接管连接' : '可勾选强制登录接管连接'}`);
        this.update();
        void this.chooseLine(line.id).catch(() => {});
        break;
      }
      case 200:
        this.token = r.string();
        this.log('info', '已取得本次登录凭据');
        this.connectPreferredLine();
        break;
      case 201:
        clearTimeout(this.phaseTimer);
        this.lines = parseLines(buffer);
        this.state = 'lines';
        this.log('success', `取得 ${this.lines.length} 条线路，请选择线路`);
        this.update();
        this.connectPreferredLine();
        break;
      case 12:
        clearTimeout(this.phaseTimer);
        this.roles = parseRoles(buffer);
        this.state = 'roles';
        this.log('success', `读取到 ${this.roles.length} 个角色`);
        this.update();
        if (this.autoHighest && this.roles.length) {
          const generation = this.generation;
          const role = [...this.roles].sort((a, b) => b.level - a.level || a.id - b.id)[0];
          this.log('info', '等待 2 秒后自动选择最高等级角色');
          // 复用登录阶段定时器，退出、断线或手动选角都会清除这次自动选角。
          this.phaseTimer = setTimeout(() => {
            if (generation === this.generation && this.state === 'roles') {
              this.chooseRole(role.id);
            }
          }, 2000);
          this.phaseTimer.unref();
        }
        break;
      case 20:
      case 28:
      case 29:
      case 30:
      case 31:
      case 39:
      case 57:
      case 58:
      case 61:
      case 62:
      case 63:
      case 67:
      case 68:
      case 69:
      case 70:
      case 71:
      case 72:
      case 75:
      case 76:
      case 79:
      case 80:
      case 81:
      case 92:
      case 93:
      case 105:
      case 107:
      case 113:
      case 114:
      case 115:
      case 116:
      case 121:
      case 122:
      case 123:
      case 142:
      case 184:
      case 185:
      case 186:
      case 187:
      case 188:
      case 224:
      case 289:
      case 290:
      case 291:
      case 292:
      case 293:
      case 585:
      case 586:
      case 587:
      case 588:
      case 589:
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
      case 662:
      case 674:
      case 675:
      case 676:
      case 277:
      case 990:
      case 991:
      case 673:
        this.records.handle(command, r);
        break;
      case 22:
      case 85:
      case 166:
      case 167:
      case 168:
      case 240:
      case 241:
      case 694:
      case 714:
      case 744:
      case 749:
      case 750:
      case 891:
      case 977:
      case 938:
      case 939:
        this.daily.handle(command, r);
        break;
      case 33:
      case 178:
      case 223: {
        clearTimeout(this.phaseTimer);
        const inventory = parseInventory(buffer, {
          compressed: command !== 33,
          compact: command === 223,
        });
        const oldItems = new Map(this.items);
        if (command !== 223) this.items.clear();
        this.bags =
          command === 223
            ? [...new Map([...this.bags, ...inventory.bags].map((bag) => [bag.id, bag])).values()]
            : inventory.bags;
        for (const item of inventory.items) {
          const previous = oldItems.get(key(item));
          // 空说明是协议省略，同一实例更新时保留之前收到的完整详情。
          if (previous?.instanceId === item.instanceId) {
            item.description ||= previous.description;
            item.prop ||= previous.prop;
          }
          // 批量增量省略保护字段；只有同一实例才沿用旧值。
          if (command === 223 && previous?.instanceId === item.instanceId) {
            item.protected = previous.protected;
            item.linkName = previous.linkName;
          }
          this.items.set(key(item), item);
        }
        this.inventoryAt = Date.now();
        this.state = 'online';
        this.log(
          'success',
          `背包${command === 223 ? '更新' : '加载'}完成：${inventory.items.filter((i) => i.bagId === 1).length} 格物品`,
        );
        this.emit('inventory');
        this.update();
        this.startProtection();
        // 先确认二级解锁，避免详情请求与保护验证同时触发服务端操作限流。
        break;
      }
      case 36: {
        const item = parseItem(r);
        r.end();
        const previous = [...this.items.values()].find(i => i.instanceId === item.instanceId);
        if (previous) {
          item.description ||= previous.description;
          item.prop ||= previous.prop;
        }
        this.items.set(key(item), item);
        this.inventoryAt = Date.now();
        this.emit('item', { kind: 'update', item });
        this.update();
        break;
      }
      case 569: {
        const instanceId = r.string();
        const image = r.string();
        const description = r.string();
        r.end();
        for (const item of this.items.values())
          if (item.instanceId === instanceId) {
            if (description) item.description = description;
            if (image) item.image = image;
          }
        this.emit('item-detail', { instanceId, description });
        this.update();
        break;
      }
      case 975: {
        const code = r.string();
        r.end();
        if (code === '-1')
          this.protection = { status: 'unlocked', message: '服务器已确认解除保护' };
        else if (!['checking', 'unlocking'].includes(this.protection.status))
          this.protection = { status: 'locked', message: '二级保护已锁定' };
        this.emit('protection', code);
        this.update();
        break;
      }
      case 37: {
        const item = { bagId: r.i16(), index: r.i16() };
        r.end();
        this.items.delete(key(item));
        this.inventoryAt = Date.now();
        this.emit('item', { kind: 'delete', item });
        this.update();
        break;
      }
      case 118: {
        const unlocked = r.i16();
        const id = r.i16();
        r.i16();
        const bag = this.bags.find((b) => b.id === id);
        if (bag) bag.unlocked = unlocked;
        this.update();
        break;
      }
      case 42: {
        this.inBattle = true;
        this.records.stopRoute('已进入战斗');
        this.records.stopGather();
        this.records.data.dialog = null;
        const type = r.i16();
        const leader = this.records.data.group[0];
        // 官方场景按钮只为单人或队长的普通 PvE 战斗开放，进场即可用。
        const sceneEscape = type === 1 && (!leader || leader.id === this.selectedRole?.id);
        this.records.data.battle = {
          watch: Boolean(type & 12), sceneEscape, canFlee: sceneEscape, version: ++this.fleeVersion,
        };
        this.emit('records', { command });
        break;
      }
      case 43: {
        const seconds = r.i32();
        const battle = this.records.data.battle;
        if (battle && !battle.sceneEscape && seconds !== 1000) {
          battle.deadline = Date.now() + seconds * 1000;
          this.emit('records');
        }
        break;
      }
      case 44: {
        const battle = this.records.data.battle;
        if (battle && !battle.watch) {
          const actor = r.i16();
          const mask = r.i32();
          battle.canFlee = battle.sceneEscape || (actor === 0 && Boolean(mask & 512));
          battle.version = ++this.fleeVersion;
          this.emit('records');
        }
        break;
      }
      case 46:
        if (this.records.data.battle && !this.records.data.battle.sceneEscape) {
          this.records.data.battle.canFlee = false;
          this.records.data.battle.deadline = null;
          this.emit('records');
        }
        break;
      case 47:
        this.inBattle = false;
        this.records.data.battle = null;
        this.emit('records', { command });
        break;
      case 83: {
        const reply = replyHeartbeat(buffer, this.heartbeatAuth);
        this.heartbeatAuth = reply.auth;
        this.send(66, new Writer().bytes(reply.payload));
        this.heartbeatCount++;
        this.lastHeartbeatAt = Date.now();
        this.log(
          'info',
          `心跳已应答 · 第 ${this.heartbeatCount} 次 · 服务器时间 ${reply.serverTime || '已同步'}`,
          'heartbeat',
        );
        this.update();
        break;
      }
      case 41: {
        r.i32();
        const message = plainText(r.string());
        this.log(/成功/.test(message) ? 'success' : 'info', message, 'server');
        this.emit('system-message', message);
        break;
      }
      case 40: {
        r.i32();
        r.i32();
        const name = r.string();
        r.i32();
        r.string();
        const message = r.string();
        this.log('info', `${name}：${message}`, 'chat');
        break;
      }
      case 228: {
        const title = r.string();
        const message = r.string();
        this.log('warn', `${title}：${message}`, 'server');
        break;
      }
      case 671: {
        const title = r.string();
        const message = r.string();
        this.log('warn', `${title}：${message}`, 'server');
        break;
      }
      case 204:
        this.postage = r.i32();
        this.emit('postage', this.postage);
        this.update();
        break;
      case 2007:
        this.emit('guild-packet', buffer);
        break;
      default:
        break; // 非核心玩法消息只计数，不累积原始包，防止长连接占用持续增长。
    }
  }
  /** 监听先于发送注册，避免本机测试或快速回包造成确认消息丢失。 */
  waitFor(event, predicate, timeout = 10000) {
    let cancel;
    const promise = new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.off(event, listener);
        this.off('disconnected', closed);
        this.off('server-error', failed);
        this.waiters.delete(cancel);
      };
      const listener = (value) => {
        try {
          if (predicate(value)) {
            cleanup();
            resolve(value);
          }
        } catch (error) {
          cleanup();
          reject(error);
        }
      };
      const closed = () => {
        cleanup();
        reject(new Error('连接已断开'));
      };
      const failed = (error) => {
        cleanup();
        reject(error);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('等待服务器确认超时'));
      }, timeout);
      cancel = () => {
        cleanup();
        reject(new Error('等待已取消'));
      };
      this.on(event, listener);
      this.once('disconnected', closed);
      this.once('server-error', failed);
      this.waiters.add(cancel);
    });
    // 发送过程自身抛错时也会取消等待；预先挂拒绝处理，避免短暂未消费的拒绝。
    promise.catch(() => {});
    return { promise, cancel };
  }
}
