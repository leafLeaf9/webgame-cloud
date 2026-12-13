<script setup>
import { computed, onUnmounted, ref, watch } from 'vue';

const props = defineProps(['api', 'state', 'panel']);
const error = ref('');
const daily = computed(() => props.state.daily ?? {});
const today = computed(() => daily.value.today);
const calendar = computed(() => daily.value.calendar);
const live = computed(() => daily.value.liveness ?? {});
const now = ref(Date.now());
const remaining = computed(() => Math.max(0, Math.ceil(((daily.value.onlineGift?.readyAt || 0) - now.value) / 1000)));
const clock = setInterval(() => {
  now.value = Date.now();
}, 1000);
onUnmounted(() => clearInterval(clock));
const awards = computed(() => {
  const { login, event, onlineGift, wish, fashionSigned, fashionPoints } = daily.value;
  return [
    {
      label: '每日签到', action: 'check-in', query: 'status', button: today.value?.signed ? '已签到' : '签到',
      text: today.value?.name ? today.value.name + ' × ' + today.value.count : '查询今日奖励和签到日历',
      blocked: today.value?.signed,
    },
    {
      label: '时装签到', action: 'fashion', button: fashionSigned ? '已签到' : '签到',
      text: fashionPoints == null ? '时装商城每日签到' : '时尚值 ' + fashionPoints, blocked: fashionSigned,
    },
    {
      label: '登录奖励', action: 'login-gift', button: '领取',
      text: login ? `登录 ${login.days} 天 · ${login.free?.name || '暂无免费奖励'}` : '等待登录推送',
      hint: login?.free?.description, blocked: !login?.free,
    },
    {
      label: '活动奖励', action: 'event-gift', query: 'event', button: '领取',
      text: event ? event.free?.name || '暂无免费奖励' : '查询本期免费奖励',
      hint: event?.free?.description || event?.text, blocked: !event?.free,
    },
    {
      label: '在线奖励', action: 'online-gift', button: '领取',
      text: !onlineGift ? '暂无奖励' : remaining.value ? `还需在线 ${remaining.value} 秒` : '可领取',
      hint: onlineGift?.description, blocked: !onlineGift || remaining.value > 0,
    },
    {
      label: '祝福瓶', action: 'wish-gift', query: 'wish', button: '领取',
      text: wish ? `祝福进度 ${wish.current} / ${wish.max}` : '查询好友祝福进度',
      hint: wish?.description, blocked: !wish || wish.max <= 0 || wish.current < wish.max,
    },
  ];
});
const map = computed(() => daily.value.map);
const selected = ref(null);
const search = ref('');
const maps = computed(() => daily.value.destinations?.filter(item => item.name.includes(search.value.trim())));
const requestedMap = ref(null);
const target = computed(() => daily.value.destinations?.find(item => item.id === selected.value));
const sending = ref('');
const checked = ref([]);
const selectedActions = computed(() => awards.value.filter(row => !row.blocked && checked.value.includes(row.action))
  .map(row => row.action));
const disabled = computed(() => props.state.state !== 'online' || props.state.busy || props.state.batchRunning
  || Boolean(daily.value.pending || sending.value));

watch(selectedActions, available => {
  if (available.length !== checked.value.length) {
    checked.value = available;
  }
});

watch(() => props.state.state, () => {
  selected.value = null;
  checked.value = [];
  requestedMap.value = null;
  search.value = '';
  error.value = '';
});

// 从任务地点跳转只定位地图，实际传送仍需玩家确认。
function locate(id) {
  search.value = '';
  error.value = '';
  requestedMap.value = id;
  selected.value = id;
  if (!daily.value.destinations) {
    run('maps');
  }
}
defineExpose({ locate });

watch(search, () => {
  if (target.value && !target.value.name.includes(search.value.trim())) {
    selected.value = null;
  }
});

async function run(action, body = {}) {
  error.value = '';
  if (action === 'maps') {
    selected.value = requestedMap.value;
  }
  if (action === 'teleport') {
    const name = target.value?.name;
    if (!name || !confirm(`确定传送到「${name}」？游戏可能扣除银票，费用以服务器为准。`)) {
      return;
    }
  }
  sending.value = action;
  try {
    await props.api('/daily/' + action, action === 'teleport' ? { id: selected.value } : body);
  } catch (e) {
    if (props.state.state === 'online') {
      error.value = e.message;
    }
  } finally {
    sending.value = '';
  }
}
</script>

<template>
  <section v-show="['daily', 'travel', 'live'].includes(panel)" id="daily" class="card">
    <div class="section-title">
      <div>
        <h2>{{ { daily: '每日签到', travel: '地图传送', live: '活跃度' }[panel] }}</h2>
        <span v-if="panel === 'daily'" class="tag">{{ today?.date || '仅免费奖励' }}</span>
        <span v-if="panel === 'travel' && map" class="tag">当前位于 {{ map.name }}</span>
        <span v-if="panel === 'live' && live.value != null" class="tag">当前活跃度 {{ live.value }}</span>
      </div>
      <span v-if="daily.pending" role="status" class="tag">{{ daily.pending }}中…</span>
      <button v-if="panel === 'live'" class="button secondary" :disabled="disabled" @click="run('liveness')">
        刷新活跃度
      </button>
    </div>
    <p v-if="error" class="inline-warning" role="alert">{{ error }}</p>
    <template v-if="panel === 'daily'">
      <div class="queue-tools">
        <span v-if="daily.queue">{{ daily.queue.done }}/{{ daily.queue.total }} 项已确认</span>
        <span v-else>勾选可执行的日常，逐项确认，间隔 1 秒。</span>
        <button v-if="daily.queue" class="button danger" :disabled="daily.queue.stopping" @click="run('stop')">
          {{ daily.queue.stopping ? '等待当前项结束' : '停止后续' }}
        </button>
        <button v-else class="button primary" :disabled="disabled || !selectedActions.length"
          @click="run('run', { actions: selectedActions, roleId: state.selectedRole.id })">
          执行所选 ({{ selectedActions.length }})
        </button>
      </div>
      <div class="award-list">
        <div v-for="row in awards" :key="row.action" class="award">
          <label class="check">
            <input v-model="checked" type="checkbox" :disabled="disabled || row.blocked" :value="row.action" />
            <strong>{{ row.label }}</strong>
          </label>
          <span :title="row.hint || row.text">{{ row.text }}</span>
          <button v-if="row.query" class="text-button" :disabled="disabled" @click="run(row.query)">
            {{ row.query === 'status' ? '刷新签到' : '查询' }}
          </button>
          <button class="button primary" :disabled="disabled || row.blocked" @click="run(row.action)">
            {{ row.button }}
          </button>
        </div>
      </div>
      <div class="section-title calendar-title">
        <h2>签到日历</h2>
        <span v-if="daily.totals">累计 {{ daily.totals.days }} 天 · 补签 {{ daily.totals.extra }} 天</span>
        <button v-if="calendar" class="text-button" :disabled="disabled" @click="run('status')">刷新日历</button>
      </div>
      <div v-if="calendar" class="month">
        <strong v-for="day in '一二三四五六日'" :key="day">周{{ day }}</strong>
        <div v-for="row in calendar.entries" :key="row.day" :class="{ today: row.day === calendar.day }"
          :style="{ gridColumnStart: row.day === 1 ? calendar.first : undefined }">
          <b>{{ row.day }}</b>
          <small v-if="row.status">{{ row.status === 2 ? '补签' : '已签' }}</small>
          <span :title="row.name">{{ row.name }} × {{ row.count }}</span>
        </div>
      </div>
      <p v-else class="muted">点击「刷新签到」查看本月每日奖励与 10、20、30 天累计奖励。</p>
      <div v-if="calendar" class="milestones">
        <div v-for="row in calendar.milestones" :key="row.target">
          <strong>{{ row.target }} 天 {{ row.claimed ? '· 已领' : '' }}</strong>
          <span v-for="(item, index) in row.items" :key="index">{{ item.name }} × {{ item.count }}</span>
        </div>
      </div>
    </template>
    <template v-if="panel === 'live'">
      <div v-if="live.gifts?.length" class="gift-strip">
        <button v-for="(gift, index) in live.gifts" :key="gift.id" class="button secondary"
          :disabled="disabled || live.states.length !== live.gifts.length || live.states[index] !== 1"
          :title="gift.description" @click="run('liveness-gift', { id: gift.id })">
          {{ gift.required }} 点 · {{ ['未达成', '领取', '已领取'][live.states[index]] || '待同步' }}
        </button>
      </div>
      <div v-if="live.tasks?.length" class="table-scroll">
        <table>
          <thead><tr><th>活跃任务</th><th>活跃值</th><th>状态</th><th>说明</th></tr></thead>
          <tbody>
            <tr v-for="task in live.tasks" :key="task.id">
              <td>{{ task.name }}</td><td>{{ task.current }}/{{ task.max }}</td>
              <td>{{ ['未开放', '可参与', '已完成'][task.status] || '—' }}</td><td class="wrap">{{ task.tips }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="muted">{{ live.tasks ? '当前没有活跃任务' : '刷新后查看活跃任务与可领档位。' }}</p>
    </template>
    <template v-if="panel === 'travel'">
      <div class="operation-row">
        <button class="button secondary" :disabled="disabled" @click="run('maps')">
          {{ daily.destinations ? '刷新' : '读取' }}传送点
        </button>
        <input v-model="search" type="search" placeholder="搜索地图" aria-label="搜索地图" />
        <button v-if="daily.canCancel" class="button danger" :disabled="sending === 'cancel'" @click="run('cancel')">
          取消传送
        </button>
        <button v-else class="button primary" :disabled="disabled || !target || target.id === map?.id"
          @click="run('teleport')">传送{{ target ? '至 ' + target.name : '' }}</button>
      </div>
      <p v-if="requestedMap && daily.destinations && !target" class="muted">该任务地点没有对应的可用传送点。</p>
      <p class="muted">选择地图后确认传送，可能消耗银票，费用以服务器为准。</p>
      <div class="destinations">
        <button v-for="item in maps" :key="item.id" :disabled="disabled || item.id === map?.id"
          :aria-pressed="selected === item.id" @click="selected = item.id; requestedMap = null">{{ item.name }}</button>
      </div>
      <p v-if="maps && !maps.length" class="muted">未找到传送点</p>
    </template>
  </section>
</template>

<style scoped>
.queue-tools { display: flex; gap: 8px; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.queue-tools span { font-size: 12px; color: var(--muted); }
.queue-tools button { white-space: nowrap; }
.award-list { display: grid; gap: 5px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); }
.award { display: flex; align-items: center; gap: 10px; padding: 5px 9px; background: #f3f8fe; border-radius: 5px; }
.award strong { min-width: 54px; color: #23476d; }
.award span { flex: 1; color: #54718d; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.award .button { min-width: 64px; }
.compact .calendar-title { margin-top: 16px; }
.month { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 3px; }
.month strong { text-align: center; font-size: 12px; color: #527694; }
.month > div { background: #f6faff; border: 1px solid #daebfa; border-radius: 4px; padding: 5px; }
.month .today { border-color: #2676c4; background: #e0efff; }
.month small { float: right; color: #1766ae; }
.month span { display: block; font-size: 12px; margin-top: 4px; overflow: hidden; }
.gift-strip, .milestones { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.milestones div { flex: 1; font-size: 12px; }
.milestones span { display: block; padding-top: 3px; }
.destinations { display: grid; gap: 5px; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); }
@media (max-width: 520px) {
  .award { flex-wrap: wrap; gap: 5px; }
  .award span { flex-basis: 100%; order: 2; white-space: normal; }
  .award label { margin-right: auto; }
  .month > div { padding: 2px; }
  .month small { display: block; float: none; }
  .month span { white-space: normal; font-size: 10px; }
}
</style>
