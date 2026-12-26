<script setup>
import { computed, ref } from 'vue';
import RaidRun from './RaidRun.vue';

const emit = defineEmits(['dialog']);

const props = defineProps(['api', 'state', 'data', 'panel']);
const mounts = computed(() => props.panel === 'mounts');
const energy = computed(() => props.data.energy);
const amount = ref(50);
const income = ref(0);
const total = computed(() => amount.value || energy.value.available);
const unit = computed(() => {
  const base = income.value === 0 ? energy.value.template.exp : energy.value.template.spirit;
  return Math.floor(base * (1 + energy.value.ability / 50000));
});
const loading = ref(false);
const error = ref('');
const word = ref('');
const busy = computed(() => loading.value || props.state.state !== 'online' || props.state.busy ||
  props.state.batchRunning || props.state.daily?.pending || props.state.daily?.queue);
const collection = computed(() => props.data.collection);
const raids = computed(() => props.data.raids || []);
const result = computed(() => props.data.recruitment);
const current = computed(() => raids.value.find(row => row.id === result.value?.id));

function jobs(mask) {
  if (!mask || mask === 15) {
    return '不限';
  }
  return ['侠客', '刺客', '术士', '修真'].filter((_, i) => mask & (1 << i)).join('、');
}

async function query(action, options = {}) {
  loading.value = true;
  error.value = '';
  try {
    const roleId = props.state.selectedRole.id;
    const url = { mounts: '/mount', raids: '/raid', energy: '/energy' }[props.panel];
    await props.api(url, { roleId, action, ...options });
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

function start() {
  const count = amount.value || '全部';
  if (confirm('确认使用' + count + '活力获取' + (income.value ? '元神' : '经验') + '？')) {
    query('start', { amount: amount.value, income: income.value });
  }
}

function toggle(row, action) {
  const enable = action === 'ride' ? Number(row.riding) !== 1 : !(row.state & 4);
  const confirmBind = enable && Number(row.bind) === 0;
  if (confirmBind && !confirm('此操作可能绑定「' + row.name + '」，确认继续？')) {
    return;
  }
  query(action, { id: row.id, enable, confirmBind });
}
</script>

<template>
  <section class="card records">
    <div class="section-title">
      <h2 v-if="panel === 'energy'">活力挂机</h2>
      <h2 v-else>{{ mounts ? '骑宠' : '副本' }}</h2>
      <button v-if="panel === 'energy'" class="button secondary" @click="query('query')"
        :disabled="busy || energy?.running || energy?.enabled === false">查询活力</button>
      <button v-else-if="mounts" class="button secondary" :disabled="busy" @click="query('collection')">查询宝鉴</button>
      <div v-else class="tool-menu">
        <button :disabled="busy" @click="query('progress')">我的进度</button>
        <button :disabled="busy" @click="query('list')">招募目录</button>
      </div>
    </div>
    <p v-if="error" class="inline-warning" role="alert">{{ error }}</p>
    <p v-if="state.state !== 'online'" class="muted">请先登录角色</p>
    <template v-else-if="panel === 'energy'">
      <div v-if="energy?.running" class="operation-row">
        <strong>挂机中 · 剩余活力 {{ energy.available }}</strong>
        <button class="button secondary" :disabled="busy" @click="query('stop')">停止挂机</button>
      </div>
      <p v-else-if="energy?.enabled === false" class="muted">当前角色未开放活力挂机</p>
      <template v-else-if="energy?.template && energy?.income !== undefined">
        <p>剩余活力 {{ energy.available }} · 战力 {{ energy.ability }} · 挂机点 {{ energy.points }}</p>
        <p v-if="energy.multiple !== 0" class="inline-warning">请先在客户端切换为普通倍率，再查询活力。</p>
        <div v-else>
          <div class="tool-menu">
            <button v-for="n in [50, 100, 0]" :key="n" :aria-pressed="amount === n" :disabled="n > energy.available"
              @click="amount = n">{{ n || '全部' }}活力</button>
            <button v-for="(name, i) in ['经验', '元神']" :key="i" :aria-pressed="income === i"
              @click="income = i">{{ name }}</button>
          </div>
          <div class="operation-row">
            <button class="button primary" :disabled="busy || !total || total > energy.available" @click="start">
              开始挂机
            </button>
            <span v-if="total > energy.available">剩余活力不足</span>
            <span v-else>普通倍率 · 预计 {{ unit * total }} {{ income ? '元神' : '经验' }}
              · {{ total * energy.template.seconds }} 秒</span>
          </div>
        </div>
      </template>
      <p v-else class="muted">查询活力后选择数量和收益类型。</p>
    </template>
    <template v-else-if="mounts">
      <p v-if="!data.mounts?.length" class="muted">暂无骑宠</p>
      <article v-for="row in data.mounts" :key="row.id">
        <div class="tool-menu">
          <strong>{{ row.name }} · Lv.{{ row.level }}/{{ row.levelMax }}</strong>
          <button :disabled="busy" @click="toggle(row, 'ride')">{{ Number(row.riding) === 1 ? '下骑' : '骑乘' }}</button>
          <button :disabled="busy" @click="toggle(row, 'control')">{{ row.state & 4 ? '取消驾驭' : '驾驭' }}</button>
        </div>
        <div>忠诚 {{ row.loyalty }}/{{ row.loyaltyMax }} · 寿命 {{ row.life }}/{{ row.lifeMax }} · 成长 {{ row.growth }}</div>
        <div>经验 {{ row.exp }}/{{ row.expMax }} · 技能点 {{ row.skillPoints }}</div>
        <div v-for="(talent, i) in row.talents" :key="i">
          {{ talent.title }} Lv.{{ talent.level }}　{{ talent.properties.join(' · ') }}
        </div>
      </article>
      <template v-if="collection">
        <strong>宝鉴 Lv.{{ collection.level }} · 已激活
          {{ collection.entries.filter(row => row.active).length }}/{{ collection.entries.length }}
        </strong>
        <p>{{ collection.properties.join(' · ') }}</p>
        <div class="entries">
          <span v-for="item in collection.entries" :key="item.id" :class="item.active ? 'tag' : 'muted'">
            {{ item.active ? '✓ ' : '' }}{{ item.name }}
          </span>
        </div>
      </template>
    </template>
    <template v-else>
      <RaidRun :data="data" :state="state" :api="api" :busy="!!busy" @error="error = $event" @dialog="emit('dialog')" />
      <div v-if="data.progress" class="entries">
        <strong>我的进度</strong>
        <span v-if="!data.progress.length">暂无进度</span>
        <span v-for="(item, i) in data.progress" :key="i" class="tag">{{ item.name }} · 编号 {{ item.progress }}</span>
      </div>
      <article v-if="current">
        <strong>{{ current.name }} · {{ result.teams ? '招募队伍' : '报名玩家' }} ({{ result.rows.length }})</strong>
        <div v-for="(row, i) in result.rows" :key="i">
          {{ row.name }} Lv.{{ row.level }} · {{ row.detail }} · 进度 {{ row.progress }}
          <span v-if="result.teams"> · 需求 {{ jobs(row.jobs) }}</span>
        </div>
      </article>
      <div class="operation-row">
        <input v-if="data.raids" v-model.trim="word" type="search" placeholder="搜索副本" />
        <span class="muted">{{ data.raids ? '目录缓存 5 分钟，点击队伍或玩家查询最新名单' : '点击招募目录查看副本' }}</span>
      </div>
      <div v-if="data.raids" class="table-scroll">
        <table>
          <thead><tr><th>副本</th><th>人数</th><th>查询</th></tr></thead>
          <tbody>
            <tr v-for="item in raids.filter(row => row.name.includes(word))" :key="item.id">
              <td>{{ item.name }}</td><td>{{ item.players }}</td>
              <td><div class="tool-menu">
                <button :disabled="busy" @click="query('teams', { id: item.id })">队伍</button>
                <button :disabled="busy" @click="query('players', { id: item.id })">玩家</button>
              </div></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
article { padding: 8px 0; border-bottom: 1px solid var(--border); margin-bottom: 8px; line-height: 1.8; }
.entries { display: flex; gap: 6px 10px; flex-wrap: wrap; align-items: center; margin: 8px 0; }
</style>
