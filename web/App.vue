<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import Operations from './Operations.vue';
import Daily from './Daily.vue';
import Records from './Records.vue';
import Character from './Character.vue';
import Explore from './Explore.vue';
import Adventures from './Adventures.vue';

const gauges = [['hp', '生命'], ['mp', '法力'], ['sp', '怒气'], ['exp', '经验']];

const panels = [
  ['connection', '登录'], ['character', '角色'], ['pets', '宠物'], ['mounts', '骑宠'],
  ['skills', '技能'], ['inventory', '背包'],
  ['daily', '每日签到'], ['live', '活跃度'], ['activities', '活动'], ['tasks', '已接任务'], ['routines', '日常任务'],
  ['available', '可接任务'], ['resources', '采集点'], ['world', '世界地图'], ['raids', '副本'], ['energy', '活力挂机'],
  ['travel', '地图传送'], ['npcs', 'NPC'], ['bosses', '首领'],
  ['inbox', '收件箱'], ['mail', '写邮件'], ['batch', '批量邮寄'], ['friends', '好友'], ['group', '队伍'], ['guild', '帮会'],
];
const panel = ref('connection');
const dailyPanel = ref(null);
const records = ref({});
const unread = computed(() => records.value.letters?.filter(row => !row.read && row.box !== 1).length || 0);

function flee() {
  const body = { roleId: state.value.selectedRole.id, version: records.value.battle.version };
  action(() => api('/battle/flee', body));
}

function openPanel(key) {
  panel.value = key;
  hideItemTooltip();
  notice.value = '';
  error.value = '';
  window.scrollTo(0, 0);
}

function writeTo(name) {
  if (recipient.value && recipient.value !== name && !confirm('将当前收件人改为「' + name + '」？')) {
    return;
  }
  recipient.value = name;
  openPanel('mail');
}

function locateMap(id) {
  openPanel('travel');
  dailyPanel.value.locate(id);
}

const state = ref({ state: 'disconnected', items: [], roles: [], lines: [], unlockedSlots: 0 });
const logs = ref([]);
const orders = ref([]);
const servers = ref([]);
const csrf = ref('');
const error = ref('');
const notice = ref('');
const loading = ref(false);
const connected = ref(false);
const credentials = ref({
  username: '',
  password: '',
  protectionPassword: '',
  serverCode: 'n27',
  autoHighest: true,
  lineNumber: 1,
  forceLogin: false,
  rememberAccount: true,
});
const brokenIcons = ref(new Set());
const chosenRole = ref('');
const page = ref(0);
const selectedIndex = ref(null);
const hoveredIndex = ref(null);
const hoverPosition = ref({ left: 0, top: 0 });
const search = ref('');
const recipient = ref('');
const title = ref('物品邮寄');
const content = ref('请查收邮件附件。');
const rows = ref([{ name: '', quantity: 1, templateId: '' }]);
const preview = ref(null);
const posting = ref(false);
const logSource = ref('all');
const logSearch = ref('');
const followLogs = ref(true);
const logPanel = ref(null);
let events;
let orderTimer;
const labels = {
  disconnected: '未连接',
  connecting: '连接登录服',
  authenticating: '验证账号',
  lines: '选择线路',
  'connecting-line': '连接线路',
  'loading-roles': '读取角色',
  roles: '选择角色',
  entering: '进入角色',
  online: '角色在线',
};
const orderLabels = {
  preparing: '准备附件',
  sending: '提交邮件',
  success: '发送成功',
  uncertain: '结果待核对',
  failed: '发送失败',
  reviewed: '已人工核对',
};
const isOnline = computed(() => state.value.state === 'online');
const bagItems = computed(() => state.value.items.filter((i) => i.bagId === 1));
const itemMap = computed(() => new Map(bagItems.value.map((i) => [i.index, i])));
const slots = computed(() =>
  Array.from({ length: 36 }, (_, i) => ({
    index: page.value * 36 + i,
    item: itemMap.value.get(page.value * 36 + i),
    locked: page.value * 36 + i >= state.value.unlockedSlots,
  })),
);
const selectedItem = computed(() => itemMap.value.get(selectedIndex.value));
const hoveredItem = computed(() => itemMap.value.get(hoveredIndex.value));
const suggestions = computed(() => [...new Set(bagItems.value.map((i) => i.name))].sort());
const shownLogs = computed(() =>
  logs.value.filter(
    (l) =>
      (logSource.value === 'all' || l.source === logSource.value) &&
      (!logSearch.value || l.message.includes(logSearch.value)),
  ),
);
const unresolved = computed(() => orders.value.some((o) => o.status === 'uncertain'));
const usedSlots = computed(() => bagItems.value.length);
const canStartLogin = computed(
  () =>
    !loading.value &&
    !state.value.busy &&
    state.value.state === 'disconnected' &&
    credentials.value.username &&
    credentials.value.password &&
    servers.value.length,
);
const mailPayload = () => ({
  recipient: recipient.value,
  title: title.value,
  content: content.value,
  items: rows.value
    .filter((r) => r.name.trim())
    .map((r) => ({
      name: r.name.trim(),
      quantity: Number(r.quantity),
      templateId: r.templateId ? Number(r.templateId) : undefined,
    })),
});
async function api(url, body, method) {
  const response = await fetch(`/api${url}`, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.value },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}
async function action(fn) {
  error.value = '';
  notice.value = '';
  loading.value = true;
  try {
    await fn();
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}
function applyState(value) {
  if (value.state === 'disconnected') {
    hideItemTooltip();
    records.value = {};
  }
  if (value.state === 'online' && state.value.state !== 'online' && panel.value === 'connection') {
    openPanel('daily');
  }
  if (value.state === 'roles' && state.value.state !== 'roles') {
    openPanel('connection');
  }
  state.value = value;
  if (!chosenRole.value && value.roles.length)
    chosenRole.value = String([...value.roles].sort((a, b) => b.level - a.level)[0].id);
  if (value.mailStatus && !orderTimer)
    orderTimer = setTimeout(async () => {
      orderTimer = null;
      try {
        orders.value = await api('/orders');
      } catch {}
    }, 400);
}
async function login() {
  const payload = { ...credentials.value };
  hideItemTooltip();
  chosenRole.value = '';
  await action(async () => {
    await api('/login', payload);
    credentials.value.password = '';
    credentials.value.protectionPassword = '';
  });
}
async function refreshBag() {
  await action(async () => {
    applyState(await api('/state'));
    notice.value = '已刷新当前背包数据。';
  });
}
function addSelected() {
  const item = selectedItem.value;
  if (!item) return;
  const empty = rows.value.find((r) => !r.name);
  const next = { name: item.name, quantity: 1, templateId: item.templateId };
  if (empty) Object.assign(empty, next);
  else rows.value.push(next);
  notice.value = `已加入「${item.name}」，可在“写邮件”中调整数量。`;
}
function syncTemplate(row) {
  row.templateId = '';
  preview.value = null;
}
async function prepareMail() {
  await action(async () => {
    preview.value = await api('/mail/preview', mailPayload());
  });
}
async function sendMail() {
  if (posting.value) return;
  if (!window.confirm(`确认向「${recipient.value}」发送当前列表物品？核对仅为辅助，服务器会验证附件。`)) return;
  posting.value = true;
  await action(async () => {
    await api('/mail/send', mailPayload());
    preview.value = null;
    notice.value = '邮寄任务已提交，请查看任务状态和游戏日志。';
    orders.value = await api('/orders');
  });
  posting.value = false;
}
async function acknowledge(order) {
  if (!window.confirm('请先在游戏中核对收件结果和附件状态。确认已完成核对？这不会重新发送邮件。'))
    return;
  await action(async () => {
    await api(`/orders/${order.id}/acknowledge`, {});
    orders.value = await api('/orders');
  });
}
function jumpSearch() {
  const found = bagItems.value.find((i) => i.name.includes(search.value));
  if (!found) return;
  page.value = Math.floor(found.index / 36);
  selectedIndex.value = found.index;
}
function time(value) {
  return value ? new Date(value).toLocaleTimeString('zh-CN', { hour12: false }) : '—';
}
function formatCount(n) {
  return Number(n).toLocaleString('zh-CN');
}
function iconFailed(url) {
  brokenIcons.value = new Set([...brokenIcons.value, url]);
}
function showItemTooltip(slot, event) {
  hoveredIndex.value = slot.item ? slot.index : null;
  if (!slot.item) return;
  const box = event.currentTarget.getBoundingClientRect();
  const width = Math.min(340, window.innerWidth - 24);
  hoverPosition.value = {
    left: Math.max(
      12,
      box.right + width + 12 < window.innerWidth ? box.right + 12 : box.left - width - 12,
    ),
    top: Math.max(12, Math.min(box.top, window.innerHeight - 370)),
  };
}
function hideItemTooltip() {
  hoveredIndex.value = null;
}
async function retryProtection() {
  await action(async () => {
    const result = await api('/protection/unlock', {
      password: credentials.value.protectionPassword,
    });
    credentials.value.protectionPassword = '';
    if (result.status !== 'unlocked') throw new Error(result.message);
  });
}
watch(
  [recipient, title, content, rows],
  () => {
    preview.value = null;
  },
  { deep: true },
);
watch(
  () => logs.value.length,
  () => {
    if (followLogs.value)
      requestAnimationFrame(() => {
        if (logPanel.value) logPanel.value.scrollTop = logPanel.value.scrollHeight;
      });
  },
);
onMounted(async () => {
  await action(async () => {
    const bootstrap = await api('/bootstrap');
    csrf.value = bootstrap.csrf;
    applyState(bootstrap.state);
    logs.value = bootstrap.logs;
    orders.value = bootstrap.orders;
    events = new EventSource(`/api/events?after=${logs.value.at(-1)?.id || 0}`);
    events.onopen = () => {
      connected.value = true;
    };
    events.onerror = () => {
      connected.value = false;
    };
    events.addEventListener('state', (event) => applyState(JSON.parse(event.data)));
    events.addEventListener('records', event => {
      records.value = JSON.parse(event.data);
    });
    events.addEventListener('log', (event) => {
      const entry = JSON.parse(event.data);
      if (entry.id <= (logs.value.at(-1)?.id || 0)) return;
      logs.value.push(entry);
      if (logs.value.length > 1000) logs.value.shift();
    });
    servers.value = await api('/servers');
  });
});
onUnmounted(() => {
  events?.close();
  clearTimeout(orderTimer);
});
</script>

<template>
  <div class="workspace compact">
    <main>
      <header class="console-head">
        <h1><span>R</span>角色工作台</h1>
        <span class="status-pill" :class="{ online: isOnline }"><i></i>{{ labels[state.state] }}</span>
        <template v-if="isOnline">
          <strong>{{ state.selectedRole?.name }} · Lv.{{ state.selectedRole?.level }}</strong>
          <span>{{ state.server?.name }} {{ state.line?.name }}</span>
          <span>{{ state.daily?.map?.name }}</span>
          <span>背包 {{ usedSlots }}/{{ state.unlockedSlots }}</span>
          <span :title="time(state.lastHeartbeatAt)">心跳 {{ state.heartbeatCount }}</span>
          <button class="text-button" :title="state.protection?.message" @click="openPanel('connection')">
            {{ state.protection?.status === 'unlocked' ? '二级已解锁' : '查看二级保护' }}
          </button>
        </template>
        <button v-if="isOnline && records.battle && !records.battle.watch" class="button secondary"
          :disabled="loading || !records.battle.canFlee" @click="flee">战斗中 · 逃跑</button>
        <button class="button exit-button" :disabled="state.state === 'disconnected' || state.busy || loading"
          @click="action(async () => { await api('/disconnect', {}); openPanel('connection'); })">退出</button>
      </header>
      <div v-if="isOnline && records.character" class="vitals">
        <div v-for="[key, label] in gauges" :key="key" :class="key">
          <progress :value="Number(records.character[key])" :max="Number(records.character[key + 'Max']) || 1" />
          <span>{{ label }} {{ records.character[key] }} / {{ records.character[key + 'Max'] }}</span>
        </div>
      </div>
      <nav class="tool-menu" aria-label="工作台菜单">
        <button v-for="[key, label] in panels" :key="key" :aria-pressed="panel === key" @click="openPanel(key)">
          {{ label }}<b v-if="key === 'inbox' && unread">{{ unread }}</b>
          <b v-if="key === 'raids' && (records.raid?.entry || records.raid?.active || records.raid?.bonus)">
            {{ records.raid.entry ? '入场' : records.raid.bonus ? '结算' : '进行中' }}
          </b>
          <b v-if="key === 'raids' && (records.raidTeam?.invitation || records.raidTeam?.requests.length)">待处理</b>
          <b v-if="key === 'group' && (records.invitation || records.requests?.length)">待处理</b>
          <b v-if="key === 'energy' && records.energy?.running">运行中</b>
          <b v-if="key === 'batch' && state.batchRunning">运行中</b>
        </button>
      </nav>
      <div v-if="state.daily?.route" class="operation-row">
        <strong>日常 {{ state.daily.route.done }}/{{ state.daily.route.total }} · {{ state.daily.route.title }}
          · {{ state.daily.route.stop || state.daily.route.step }}</strong>
        <button class="button secondary" :disabled="!!state.daily.route.stop"
          @click="api('/task/stop', {}).catch(e => error = e.message)">停止任务</button>
      </div>
      <div v-if="state.daily?.collect" class="operation-row">
        <strong>
          {{ state.daily.collect.name }} · 已结束 {{ state.daily.collect.done }}/{{ state.daily.collect.total }} 次
        </strong>
        <button class="button secondary" :disabled="state.daily.collect.stopping"
          @click="api('/gather/stop', {}).catch(e => error = e.message)">停止后续采集</button>
      </div>
      <div v-if="error" role="alert" class="banner error global-error">
        <strong>操作未完成</strong>{{ error
        }}<button @click="error = ''" aria-label="关闭错误">×</button>
      </div>
      <div v-if="notice" role="status" class="banner notice">
        {{ notice }}<button @click="notice = ''" aria-label="关闭提示">×</button>
      </div>

      <div class="dashboard-grid">
        <div class="main-column">
          <div v-show="panel === 'connection'">
          <Operations mode="accounts" :api="api" :state="state" :credentials="credentials"
            @select-account="value => { credentials = { ...credentials, ...value, id: undefined, forceLogin: false }; }"
            @error="value => error = value" @notice="value => notice = value" />
          <section id="connection" class="card connection-card">
            <div class="section-title">
              <div>
                <span class="section-number">01</span>
                <h2>连接与角色</h2>
              </div>
              <button
                class="text-button"
                :disabled="loading || !servers.length"
                @click="
                  action(async () => {
                    servers = await api('/servers/refresh', {});
                  })
                "
              >
                更新区服列表 ↗
              </button>
            </div>
            <div class="login-grid">
              <label
                >游戏大区<select
                  v-model="credentials.serverCode"
                  :disabled="state.state !== 'disconnected' || loading"
                >
                  <option v-if="!servers.length" value="n27">正在读取官方区服…</option>
                  <option v-for="server in servers" :key="server.id" :value="server.code">
                    {{ server.name }}
                  </option>
                </select></label
              >
              <label
                >游戏账号<input
                  v-model="credentials.username"
                  autocomplete="username"
                  placeholder="输入游戏账号"
                  :disabled="state.state !== 'disconnected'"
              /></label>
              <label
                >游戏密码<input
                  v-model="credentials.password"
                  type="password"
                  autocomplete="current-password"
                  placeholder="输入游戏密码"
                  :disabled="state.state !== 'disconnected'"
                  @keyup.enter="canStartLogin && login()"
              /></label>
              <label
                >二级保护密码<input
                  v-model="credentials.protectionPassword"
                  type="password"
                  autocomplete="off"
                  placeholder="可选，进入角色后自动解锁"
                  :disabled="
                    loading || ['checking', 'unlocking'].includes(state.protection?.status)
                  "
                  @keyup.enter="isOnline && retryProtection()"
              /></label>
              <label
                >游戏线路<select
                  v-model="credentials.lineNumber"
                  :disabled="state.state !== 'disconnected' || loading"
                >
                  <option
                    v-for="(line, index) in ['一线', '二线', '三线', '四线']"
                    :key="line"
                    :value="index + 1"
                  >
                    {{ line }}
                  </option>
                </select></label
              >
              <button class="button primary login-button" :disabled="!canStartLogin" @click="login">
                {{ loading ? '连接中…' : '登录账号' }} <span>→</span>
              </button>
            </div>
            <div class="role-row">
              <label class="role-select"
                >角色<select v-model="chosenRole" :disabled="state.state !== 'roles' || loading">
                  <option value="">连接线路后读取角色</option>
                  <option v-for="role in state.roles" :key="role.id" :value="role.id">
                    {{ role.name }} · {{ role.level }}级
                  </option>
                </select></label
              >
              <button
                class="button secondary"
                :disabled="state.state !== 'roles' || !chosenRole || loading"
                @click="action(() => api('/role', { id: Number(chosenRole) }))"
              >
                进入角色
              </button>
            </div>
            <div class="connection-footer">
              <label class="check"><input v-model="credentials.forceLogin" type="checkbox" :disabled="state.state !== 'disconnected'" />强制登录（顶下其他连接）</label>
              <label class="check"><input v-model="credentials.rememberAccount" type="checkbox" />登录成功后记入账号库</label>
              <label class="check"
                ><input
                  v-model="credentials.autoHighest"
                  type="checkbox"
                  :disabled="state.state !== 'disconnected'"
                />
                自动选择等级最高角色</label
              >
            </div>
            <div v-if="isOnline" class="protection-status" :class="state.protection?.status">
              <strong>二级保护</strong
              ><span>{{ state.protection?.message || '正在查询保护状态' }}</span>
              <button
                v-if="state.protection?.status !== 'unlocked'"
                class="button small secondary"
                :disabled="loading || ['checking', 'unlocking'].includes(state.protection?.status)"
                @click="retryProtection"
              >
                解锁二级
              </button>
            </div>
          </section>
          </div>
          <Daily ref="dailyPanel" :api="api" :state="state" :panel="panel" />
          <Character v-if="['character', 'pets', 'skills'].includes(panel)" :api="api"
            :panel="panel" :data="records" :state="state" />
          <Explore v-if="['routines', 'available', 'resources', 'world'].includes(panel)" :key="panel"
            :api="api" :state="state" :panel="panel" :data="records" @locate="locateMap"
            @dialog="openPanel('npcs')" />
          <Adventures v-if="['mounts', 'raids', 'energy'].includes(panel)" :key="panel"
            :api="api" :state="state" :panel="panel" :data="records" @dialog="openPanel('npcs')" />
          <Records :api="api" :state="state" :panel="panel" :data="records" @write="writeTo"
            @raid="openPanel('raids')" />
          <div v-show="['inventory', 'mail'].includes(panel)" class="content-grid">
            <section v-show="panel === 'inventory'" id="inventory" class="card inventory-card">
              <div class="section-title">
                <div>
                  <span class="section-number">02</span>
                  <h2>角色背包</h2>
                </div>
                <span class="tag">同步于 {{ time(state.inventoryAt) }}</span>
                <button class="text-button" :disabled="!isOnline || loading" @click="refreshBag">
                  刷新背包 ↻
                </button>
              </div>
              <div class="bag-toolbar">
                <div class="search-field">
                  <span>⌕</span
                  ><input
                    v-model="search"
                    aria-label="查找背包物品"
                    placeholder="查找物品，回车定位"
                    @keyup.enter="jumpSearch"
                  />
                </div>
                <span class="bag-dimension">6 × 6 / 页</span>
              </div>
              <div class="page-tabs" role="tablist" aria-label="背包页码">
                <button
                  v-for="p in 6"
                  :key="p"
                  role="tab"
                  :aria-selected="page === p - 1"
                  :class="{ active: page === p - 1 }"
                  @click="page = p - 1"
                >
                  第 {{ p }} 页
                </button>
              </div>
              <div class="bag-grid">
                <button
                  v-for="slot in slots"
                  :key="slot.index"
                  class="bag-slot"
                  :class="{
                    locked: slot.locked,
                    occupied: slot.item,
                    selected: selectedIndex === slot.index,
                    match: search && slot.item?.name.includes(search),
                  }"
                  :aria-label="`格子 ${slot.index + 1}：${slot.locked ? '未解锁' : slot.item ? slot.item.name + '，数量 ' + slot.item.count : '空格'}`"
                  @mouseenter="showItemTooltip(slot, $event)"
                  @mouseleave="hideItemTooltip"
                  @focus="showItemTooltip(slot, $event)"
                  @blur="hideItemTooltip"
                  @click="selectedIndex = slot.index"
                >
                  <span class="slot-index">{{
                    String(slot.index + 1).padStart(2, '0')
                  }}</span><template v-if="slot.item"
                    ><img
                      v-if="slot.item.iconUrl && !brokenIcons.has(slot.item.iconUrl)"
                      class="item-icon"
                      :src="slot.item.iconUrl"
                      :alt="slot.item.name"
                      @error="iconFailed(slot.item.iconUrl)"
                    /><span v-else class="icon-missing" title="图标资源暂缺">?</span
                    ><span class="slot-name">{{ slot.item.name }}</span
                    ><span class="slot-count">{{ formatCount(slot.item.count) }}</span
                    ><span v-if="slot.item.protected" class="protected-dot" title="受保护"
                      >●</span
                    ></template
                  ><span v-else-if="slot.locked" class="lock-glyph">−</span
                  ><span v-else class="empty-glyph">·</span>
                </button>
              </div>
              <div class="item-detail" v-if="selectedItem">
                <div class="item-detail-heading">
                  <div>
                    <strong>{{ selectedItem.name }}</strong><span
                      >{{ selectedItem.count }} 个 · 模板 {{ selectedItem.templateId }} · 第
                      {{ selectedItem.index + 1 }} 格</span
                    >
                  </div>
                  <button
                    class="button small secondary"
                    :disabled="!isOnline || state.busy"
                    @click="addSelected"
                  >
                    加入邮寄 +
                  </button>
                </div>
                <div class="description official-item-html" v-html="selectedItem.description"></div>
              </div>
              <div v-else class="bag-hint">
                <span>↖</span> 点击物品查看详情，或将物品加入邮寄清单。
              </div>
              <div class="bag-legend">
                <span><i></i> 可用格子</span><span><i class="locked"></i> 未解锁</span
                ><span>格子与官方背包位置一一对应</span>
              </div>
            </section>

            <section v-show="panel === 'mail'" id="mail" class="card mail-card">
              <div class="section-title">
                <div>
                  <span class="section-number">03</span>
                  <h2>自定义邮寄</h2>
                </div>
                <span class="tag">精确数量 · 自动分堆</span>
              </div>
              <label class="full-label"
                >收件角色名<input
                  v-model="recipient"
                  placeholder="输入完整的目标角色名"
                  maxlength="40"
                  :disabled="state.busy"
              /></label>
              <div class="list-heading">
                <span>物品清单</span
                ><button
                  class="text-button"
                  :disabled="state.busy || rows.length >= 100"
                  @click="rows.push({ name: '', quantity: 1, templateId: '' })"
                >
                  + 添加物品
                </button>
              </div>
              <datalist id="bag-item-names">
                <option v-for="name in suggestions" :key="name" :value="name" />
              </datalist>
              <div class="mail-list">
                <div class="mail-list-labels">
                  <span>物品名称</span><span>数量</span><span></span>
                </div>
                <div v-for="(row, index) in rows" :key="index" class="mail-item-row">
                  <div>
                    <input
                      v-model="row.name"
                      list="bag-item-names"
                      :aria-label="`第 ${index + 1} 项物品名称`"
                      placeholder="输入物品名或从背包添加"
                      :disabled="state.busy"
                      @input="syncTemplate(row)"
                    /><small v-if="row.templateId">模板 {{ row.templateId }}</small>
                  </div>
                  <input
                    v-model="row.quantity"
                    type="number"
                    min="1"
                    max="10000000"
                    :aria-label="`第 ${index + 1} 项数量`"
                    :disabled="state.busy"
                  /><button
                    class="remove-row"
                    :disabled="state.busy"
                    :aria-label="`删除第 ${index + 1} 项`"
                    @click="
                      rows.length > 1
                        ? rows.splice(index, 1)
                        : (rows[0] = { name: '', quantity: 1, templateId: '' })
                    "
                  >
                    ×
                  </button>
                </div>
              </div>
              <details class="mail-options">
                <summary>邮件标题与正文 <span>可使用默认内容</span></summary>
                <label>标题<input v-model="title" maxlength="60" :disabled="state.busy" /></label
                ><label
                  >正文<textarea
                    v-model="content"
                    maxlength="500"
                    rows="2"
                    :disabled="state.busy"
                  ></textarea>
                </label>
              </details>
              <div class="mail-note">
                <span>↗</span>
                <p>
                  按背包实际库存准备附件，每封最多 6 格。邮寄可能产生游戏邮资，发送后自动同步背包。
                </p>
              </div>
              <div v-if="unresolved" class="inline-warning">
                存在结果待核对的任务，请先查看下方历史记录。
              </div>
              <button
                class="button primary preview-button"
                :disabled="
                  !isOnline ||
                  state.busy ||
                  loading ||
                  unresolved
                "
                @click="prepareMail"
              >
                {{ state.busy ? '正在邮寄，请等待服务器确认…' : '核对物品与数量' }} <span>→</span>
              </button>
              <div v-if="preview" class="preview-box">
                <strong>确认发送至「{{ preview.recipient }}」</strong>
                <p>{{ preview.attachments }} 格附件，分 {{ preview.letters }} 封邮件发送</p>
                <ul>
                  <li v-for="(move, i) in preview.moves" :key="i">
                    {{ move.name }} <b>× {{ formatCount(move.count) }}</b>
                  </li>
                </ul>
                <button class="text-button" @click="preview = null">收起核对结果</button>
              </div>
              <p v-if="error" class="inline-warning" role="alert">{{ error }}</p>
              <p v-if="notice" class="inline-notice" role="status">{{ notice }}</p>
              <button class="button primary direct-send" :disabled="posting || loading || state.busy || !isOnline" @click="sendMail">发送邮件</button>
              <div class="history">
                <div class="list-heading">
                  <span>最近任务</span><span class="muted">{{ orders.length }} 条</span>
                </div>
                <div v-if="!orders.length" class="empty-history">
                  还没有邮寄任务。每次执行结果都会保存在本机。
                </div>
                <div v-for="order in orders.slice(0, 6)" :key="order.id" class="order">
                  <div>
                    <strong>{{ order.payload.recipient }}</strong><span
                      class="order-status"
                      :class="order.status"
                      >{{ orderLabels[order.status] }}</span
                    >
                  </div>
                  <p>{{ order.detail }}</p>
                  <small>{{ time(order.updatedAt) }}</small><button
                    v-if="order.status === 'uncertain'"
                    class="text-button"
                    :disabled="state.busy"
                    @click="acknowledge(order)"
                  >
                    已人工核对结果
                  </button>
                </div>
              </div>
            </section>
          </div>
          <Operations :mode="panel" :api="api" :state="state" :credentials="credentials"
            @error="value => error = value" @notice="value => notice = value" />
        </div>
        <aside class="activity-column">
          <section id="logs" class="card logs-card">
            <div class="section-title">
              <div>
                <span class="section-number">04</span>
                <h2>实时日志</h2>
                <span class="tag">{{ logs.length }} / 1000</span>
              </div>
              <label class="check"><input v-model="followLogs" type="checkbox" /> 跟随最新</label>
            </div>
            <div class="log-toolbar">
              <div class="log-filters">
                <button
                  v-for="filter in [
                    { id: 'all', name: '全部' },
                    { id: 'server', name: '服务器提示' },
                    { id: 'daily', name: '日常' },
                    { id: 'mail', name: '邮寄任务' },
                    { id: 'heartbeat', name: '心跳' },
                    { id: 'chat', name: '聊天' },
                  ]"
                  :key="filter.id"
                  :class="{ active: logSource === filter.id }"
                  @click="logSource = filter.id"
                >
                  {{ filter.name }}
                </button>
              </div>
              <input v-model="logSearch" aria-label="搜索日志" placeholder="搜索日志内容…" />
            </div>
            <div class="log-panel" ref="logPanel" role="log" aria-live="polite">
              <div v-if="!shownLogs.length" class="empty-logs">
                <span>⌁</span><strong>等待新的连接</strong>
                <p>登录、心跳、服务器提示与邮寄结果将在这里实时显示。</p>
              </div>
              <div v-for="log in shownLogs" :key="log.id" class="log-entry" :class="log.level">
                <time>{{ time(log.time) }}</time><span class="log-source">{{
                  {
                    client: '客户端',
                    daily: '日常',
                    server: '服务器',
                    heartbeat: '心跳',
                    mail: '邮寄',
                    chat: '聊天',
                  }[log.source] || log.source
                }}</span>
                <p>{{ log.message }}</p>
              </div>
            </div>
            <div class="log-footer">
              <span
                ><i :class="{ live: connected }"></i
                >{{ connected ? '实时日志连接正常' : '日志连接中断，正在重连' }}</span
              ><span>已接收 {{ state.packetCount || 0 }} 条游戏消息</span>
            </div>
          </section>
        </aside>
      </div>
      <footer class="page-footer">
        云 · 轻量角色工作台<span>连接由本机服务维护，关闭网页不会退出游戏。</span>
      </footer>
      <Teleport to="body"
        ><div
          v-if="hoveredItem"
          class="item-tooltip"
          role="tooltip"
          :style="{ left: hoverPosition.left + 'px', top: hoverPosition.top + 'px' }"
        >
          <div class="official-item-html" v-if="hoveredItem.description" v-html="hoveredItem.description"></div>
          <div v-else>{{ hoveredItem.prop || hoveredItem.name }}</div>
        </div></Teleport
      >
    </main>
  </div>
</template>
