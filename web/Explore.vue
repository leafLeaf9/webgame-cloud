<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps(['api', 'panel', 'data', 'state']);
const emit = defineEmits(['locate', 'dialog']);
const checked = ref([]);
const fly = ref(false);
const accept = ref(true);
const submit = ref(false);
const repeat = ref(1);
const tab = ref(null);
const guildTabs = ['普通', '重要', '绝密', '声望'];
const titles = { routines: '日常任务', available: '可接任务 NPC', resources: '当前地图采集点', world: '世界地图' };
const word = ref('');
const count = ref(1);
const category = ref('全部');
const hideDone = ref(false);
const selected = ref(null);
const loading = ref(false);
const error = ref('');
const world = computed(() => props.panel === 'world');
const routines = computed(() => props.panel === 'routines');
const busy = computed(() => props.state.state !== 'online' || props.state.batchRunning || props.state.busy
  || props.state.daily?.pending || loading.value);
const categories = computed(() => {
  const daily = (props.data.routines || []).map(row => ({ ...row, source: 'routines' }));
  const guild = (props.data.guildRoutines || []).map(row => ({ ...row, source: 'guildRoutines' }));
  const tasks = tab.value === null ? guild : (props.data.guildTasks?.[tab.value] || [])
    .map(row => ({ ...row, source: 'guild', tab: tab.value }));
  return {
    全部: [...daily, ...guild],
    常用: daily.filter(row => /挑战|家园建设|五百万经验|连登的奖励|五百两银票|修为的奖励|兑换破碎|师徒同心/.test(row.title)),
    单人: daily.filter(row => !row.team),
    多人: daily.filter(row => row.team),
    帮会: tasks,
  };
});
const maps = computed(() => {
  const names = new Map();
  for (const row of categories.value.全部.concat(props.data.available || [])) {
    names.set(row.mapId, row.location);
  }
  for (const row of props.state.daily?.destinations || []) {
    names.set(row.id, row.name);
  }
  const current = props.state.daily?.map;
  if (current) {
    names.set(current.id, current.name);
  }
  return (props.data.world || []).map(row => ({
    ...row, name: row.detail?.name || names.get(row.id) || '地图 ' + row.id,
  }));
});

function done(row) {
  return row.count > 0 && row.finished >= row.count;
}

const rows = computed(() => {
  let list = props.data.available || [];
  if (routines.value) {
    list = categories.value[category.value];
  } else if (world.value) {
    list = maps.value;
  } else if (props.panel === 'resources') {
    list = (props.data.npcs || []).filter(row => row.type === 5);
  }
  const term = word.value.trim().toLowerCase();
  return list.filter(row => {
    if (hideDone.value && done(row)) {
      return false;
    }
    const fields = [row.id, row.title, row.npc, row.name, row.location, row.description,
      ...(row.detail?.monsters.map(m => m.name) || [])];
    return !term || fields.some(value => String(value ?? '').toLowerCase().includes(term));
  });
});
const active = computed(() => rows.value.find(row => row.id === selected.value));
watch(() => props.state.state, () => {
  selected.value = null;
  checked.value = [];
  error.value = '';
});

function target(row) {
  return { source: row.source || 'available', id: row.id, npcId: row.npcId ?? row.id, tab: row.tab };
}

async function refresh(index = null) {
  loading.value = true;
  error.value = '';
  tab.value = index;
  try {
    const action = index === null ? props.panel : 'guild';
    await props.api('/task', { roleId: props.state.selectedRole.id, action, tab: index });
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

async function execute(row) {
  const rows = row ? [target(row)] : checked.value.slice();
  const rounds = routines.value && accept.value && submit.value ? repeat.value : 1;
  if (!Number.isSafeInteger(rounds) || rounds < 1) {
    error.value = '执行次数应为正整数';
    return;
  }
  const hints = ['按勾选顺序执行 ' + rows.length + ' 项，每项最多 ' + rounds + ' 次，可能消耗传送资源。'];
  if (fly.value) {
    hints.push('允许在同一地图飞往 NPC，可能消耗飞行道具。');
  }
  if (routines.value && submit.value) {
    hints.push('交付可能扣除任务材料。选奖、装备上交和费用提示需手动处理。');
  }
  if (!confirm(hints.join('\n'))) {
    return;
  }
  error.value = '';
  loading.value = true;
  try {
    const result = await props.api('/task/run', {
      roleId: props.state.selectedRole.id, rows, fly: fly.value, accept: accept.value, submit: submit.value,
      repeat: rounds,
    });
    if (result.done) {
      checked.value.splice(0, result.done);
    }
    if (result.dialog) {
      emit('dialog');
    }
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

async function gather(row) {
  if (!Number.isSafeInteger(count.value) || count.value < 1) {
    error.value = '采集次数应为正整数';
    return;
  }
  if (!confirm('确认采集「' + row.name + '」' + count.value + ' 次？可能消耗活力或工具耐久。')) {
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    await props.api('/gather', {
      roleId: props.state.selectedRole.id, mapId: props.state.daily.map?.id,
      npcId: row.id, x: row.x, y: row.y, count: count.value,
    });
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

async function queryMap(row) {
  selected.value = row?.id ?? null;
  error.value = '';
  if (row?.detail) {
    return;
  }
  loading.value = true;
  try {
    if (row) {
      await props.api('/world/detail', { id: row.id });
    } else {
      await props.api('/world', {});
    }
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <section class="card records">
    <div class="section-title">
      <div><h2>{{ titles[panel] }}</h2><span class="tag">{{ rows.length }}</span></div>
      <button v-if="world" class="button secondary" :disabled="busy" @click="queryMap()">
        {{ loading ? '查询中…' : '读取世界地图' }}
      </button>
      <button v-else-if="routines || panel === 'available'" class="button secondary" :disabled="busy"
        @click="refresh(category === '帮会' ? tab : null)">刷新列表</button>
      <span v-else class="tag">{{ state.daily?.map?.name }}</span>
    </div>
    <div class="operation-row">
      <input v-model="word" type="search" :placeholder="world ? '搜索地图、编号或已查询的怪物' : '搜索' + titles[panel]" />
      <label v-if="routines" class="check"><input v-model="hideDone" type="checkbox" />仅未完成</label>
    </div>
    <div v-if="routines" class="tool-menu">
      <button v-for="(group, key) in categories" :key="key" :aria-pressed="key === category" @click="category = key">
        {{ key }} · {{ group.filter(row => !done(row)).length }}/{{ group.length }}
      </button>
      <span class="muted">未完成 / 总数</span>
    </div>
    <div v-if="routines && category === '帮会'" class="tool-menu">
      <button v-for="i in [3, 0, 1, 2]" :key="i" :disabled="busy" :aria-pressed="tab === i"
        @click="refresh(i)">{{ guildTabs[i] }}任务</button>
    </div>
    <div v-if="routines || panel === 'available'" class="operation-row">
      <label class="check"><input type="checkbox" v-model="fly" />同图飞行</label>
      <template v-if="routines">
        <label class="check"><input type="checkbox" v-model="accept" />接取</label>
        <label class="check"><input type="checkbox" v-model="submit" />交付</label>
        <label v-if="accept && submit">每项最多
          <input v-model.number="repeat" class="rounds" type="number" min="1" step="1" :disabled="busy" /> 次
        </label>
        <button class="button primary" :disabled="busy || !checked.length || !(accept || submit)" @click="execute()">
          执行所选 ({{ checked.length }})
        </button>
        <button class="text-button" :disabled="busy" @click="checked = []">清空</button>
      </template>
      <button v-if="data.dialog" class="text-button" @click="emit('dialog')">查看当前对话</button>
    </div>
    <div v-if="panel === 'resources'" class="operation-row">
      <label>采集次数 <input v-model.number="count" type="number" min="1" step="1" :disabled="busy" /></label>
      <span class="muted">{{ data.gathering ? '正在' + data.gathering : '仅限附近资源。产出以背包更新为准。' }}</span>
    </div>
    <p v-if="error" class="inline-warning" role="alert">{{ error }}</p>
    <p v-if="!rows.length" class="muted">
      {{ state.state !== 'online' ? '请先登录角色' : world && !maps.length ? '先读取世界地图' : '暂无匹配记录' }}
    </p>
    <template v-if="world">
      <article v-if="active" class="detail">
        <button class="button secondary" :disabled="busy" @click="emit('locate', active.id)">查看传送点</button>
        <strong>{{ active.name }} {{ active.detail?.level }}</strong>
        <p>{{ active.detail?.description }}</p>
        <div v-for="(monster, i) in active.detail?.monsters" :key="i">
          {{ monster.name }} · {{ monster.level }} · {{ monster.attack }}
        </div>
        <small v-if="active.detail && !active.detail.monsters.length">该地图未列出怪物</small>
      </article>
      <div class="tiles">
        <button v-for="row in rows" :key="row.id" :aria-pressed="row.id === selected" :disabled="busy"
          @click="queryMap(row)">
          <strong>{{ row.name }}</strong>
          <small>{{ ['未到达', '已到达', '当前位置'][row.state] }} · {{ row.type === 1 ? '野外' : '城镇' }}</small>
        </button>
      </div>
    </template>
    <div v-else class="tiles">
      <article v-for="(row, i) in rows" :key="i" :class="{ done: done(row) }">
        <label v-if="routines" class="check">
          <input type="checkbox" v-model="checked" :value="target(row)" :disabled="busy || done(row)" />
          <strong>{{ row.title }}</strong>
        </label>
        <strong v-else>{{ row.name }}</strong>
        <small v-if="routines">{{ row.level }} · {{ row.team ? '多人' : '单人' }} · {{ row.finished }}/{{ row.count }}
          <b v-if="done(row)">已完成</b>
        </small>
        <small v-if="row.npc">{{ row.npc }}</small>
        <details v-if="row.source === 'guild'">
          <summary>条件及奖励</summary>
          <div>等级 {{ row.requiredLevel }} · 声望 {{ row.requiredRep }} · 资金 {{ row.requiredMoney || 0 }}</div>
          <div>消耗声望 {{ row.costRep }} · 奖励声望 {{ row.reputation }} · 活跃 {{ row.activity }}</div>
          <div>经验 {{ row.exp || 0 }} · 货币 {{ row.coin || 0 }}</div>
          <div v-for="item in row.rewards" :title="item.description">{{ item.name }} × {{ item.count }}</div>
        </details>
        <button v-if="panel === 'available'" class="text-button" :disabled="busy" @click="execute(row)">前往交谈</button>
        <button v-if="row.mapId" class="text-button" :disabled="busy" @click="emit('locate', row.mapId)">
          传送 · {{ row.location || row.mapId }} ({{ row.x }}, {{ row.y }})
        </button>
        <small v-else>{{ row.description }} ({{ row.x }}, {{ row.y }})</small>
        <div v-if="panel === 'resources'" class="tool-menu">
          <button :disabled="busy || !!data.gathering" @click="gather(row)">采集</button>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.rounds { max-width: 72px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(144px, 1fr)); gap: 5px; margin-top: 8px; }
.tiles > *, .detail { background: #f5faff; border: 1px solid #c9e0f5; border-radius: 6px; padding: 8px; }
.tiles > * { display: grid; gap: 3px; color: #1d4674; text-align: left; overflow-wrap: anywhere; }
.tiles > button:hover, .tiles > button[aria-pressed=true] { background: #e0eeff; border-color: #468bdb; }
.tiles small { color: #4f6987; font-size: 12px; }
.tiles b { margin-left: 4px; color: #1d6dba; }
.tiles .done { background: #f7f8fb; color: #63768e; }
.tiles .text-button { text-align: left; font-size: 12px; }
.detail { display: flow-root; line-height: 1.6; }
.detail button { float: right; }
</style>
