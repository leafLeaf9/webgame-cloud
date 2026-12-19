<script setup>
import { computed, ref, watch } from 'vue';
import { money } from './money.js';

const props = defineProps(['data', 'panel', 'api', 'state']);
const switching = ref(false);
const selected = ref('');
const owner = ref('player');
const search = ref('');
const skills = ref([]);
const error = ref('');
const pets = computed(() => props.data.pets ?? []);
const subject = computed(() => props.panel === 'character' ? props.data.character
  : pets.value.find(pet => pet.id === selected.value) || pets.value[0]);
const available = computed(() => skills.value.filter(item => {
  const word = search.value;
  const match = !word || item.name.includes(word) || item.ranks.some(r => r.title.includes(word));
  return item.owner === owner.value && match;
}));
const stats = [
  ['strong', '强壮'], ['intellect', '智力'], ['vitality', '耐力'], ['agile', '敏捷'], ['belief', '信仰'],
  ['attack', '物攻'], ['defense', '物防'], ['speed', '速度'], ['spirit', '灵力'], ['restore', '恢复'],
  ['left', '剩余点数'], ['magicAttack', '法攻'], ['magicDefense', '法防'], ['skillPoints', '剩余技能点'],
  ['usedPoints', '已用技能点'], ['rating', '评分'], ['growth', '成长率'], ['savvy', '悟性'],
];
const resources = [['hp', '生命'], ['mp', '法力'], ['sp', '怒气'], ['exp', '经验'], ['life', '寿命'], ['loyalty', '忠诚']];
const currencies = [['silver', '银子'], ['silverNote', '银票'], ['gold', '金子'], ['goldNote', '金票']];

async function switchPet() {
  const pet = subject.value;
  const battle = Number(pet.state) === 0;
  const confirmBind = battle && Number(pet.bind) === 0;
  if (confirmBind && !confirm('「' + pet.name + '」尚未绑定，出战可能会绑定该宠物，确认出战？')) {
    return;
  }
  switching.value = true;
  error.value = '';
  try {
    await props.api('/pet', { id: pet.id, battle, confirmBind, roleId: props.state.selectedRole.id });
  } catch (e) {
    error.value = e.message;
  } finally {
    switching.value = false;
  }
}

// 技能详情较长，按需取本地快照。忽略关闭面板或切换角色前的旧响应。
watch([() => props.panel, () => props.data.skillVersion], async ([panel, version], _, onCleanup) => {
  let active = true;
  onCleanup(() => {
    active = false;
  });
  if (!version) {
    skills.value = [];
    owner.value = 'player';
    selected.value = '';
  }
  if (panel !== 'skills' || !version) {
    return;
  }
  error.value = '';
  try {
    const result = await props.api('/skills');
    if (active) {
      skills.value = result;
    }
  } catch (e) {
    if (active) {
      error.value = e.message;
    }
  }
}, { immediate: true });
</script>

<template>
  <section class="card">
    <div class="section-title">
      <h2>{{ { character: '角色属性', pets: '携带宠物', skills: '技能一览' }[panel] }}</h2>
      <span v-if="panel === 'pets'" class="tag">{{ pets.length }} 只</span>
      <span v-if="panel === 'skills'" class="tag">{{ available.length }} 项</span>
    </div>
    <template v-if="panel === 'skills'">
      <div class="operation-row">
        <select v-model="owner" aria-label="选择角色或宠物">
          <option value="player">角色技能</option>
          <option v-for="(pet, i) in pets" :key="pet.id" :value="pet.id">{{ i + 1 }} · {{ pet.name }}</option>
        </select>
        <input v-model.trim="search" type="search" placeholder="搜索技能名" />
      </div>
      <p v-if="error" role="alert" class="inline-warning">{{ error }}</p>
      <p v-if="!available.length" class="muted">暂无匹配的技能</p>
      <details v-for="skill in available" :key="skill.owner + skill.id">
        <summary>
          <strong>{{ skill.name }}</strong> · {{ skill.ranks.length }} 档
          <span v-if="skill.levelMax > 0"> / 上限 {{ skill.levelMax }}</span>
        </summary>
        <article v-for="rank in skill.ranks" :key="rank.sid + '-' + rank.level">
          <b>Lv.{{ rank.level }} {{ rank.title }}</b>
          <span v-if="rank.max"> 熟练度 {{ rank.current }}/{{ rank.max }}</span>
          <p>{{ rank.consume }}</p>
          <p>{{ rank.description }}</p>
        </article>
      </details>
    </template>
    <template v-else-if="subject">
      <div v-if="panel === 'pets'" class="destinations">
        <button v-for="(pet, i) in pets" :key="pet.id" :aria-pressed="subject.id === pet.id" @click="selected = pet.id">
          {{ i + 1 }} · {{ pet.name }} Lv.{{ pet.level }} {{ Number(pet.state) === 1 ? '· 出战' : '' }}
        </button>
      </div>
      <h3>
        {{ subject.name }} · Lv.{{ subject.level }} {{ subject.job }} {{ subject.sex }} {{ subject.party }}
        <span v-if="panel === 'pets'"> · 进化 {{ subject.evolution }}/{{ subject.evolutionMax }}</span>
      </h3>
      <div v-if="panel === 'pets'" class="operation-row">
        <span>{{ Number(subject.bind) === 0 ? '未绑定' : '已绑定' }}</span>
        <button v-if="[0, 1].includes(Number(subject.state))" class="button secondary" @click="switchPet"
          :disabled="switching || state.busy || state.batchRunning || !!state.daily?.pending || !state.selectedRole">
          {{ Number(subject.state) === 1 ? '让它休息' : '设为出战' }}
        </button>
        <span v-if="error" role="alert" class="inline-warning">{{ error }}</span>
      </div>
      <dl v-if="panel === 'character'">
        <div v-for="[key, label] in currencies" :key="key"><dt>{{ label }}</dt><dd>{{ money(subject[key]) }}</dd></div>
      </dl>
      <dl>
        <template v-for="[key, label] in resources" :key="key">
          <div v-if="subject[key] != null">
            <dt>{{ label }}</dt>
            <dd>{{ subject[key] }} / {{ subject[key + 'Max'] }}</dd>
            <progress v-if="Number(subject[key + 'Max']) > 0" :value="subject[key]" :max="subject[key + 'Max']" />
          </div>
        </template>
      </dl>
      <dl class="stats">
        <template v-for="[key, label] in stats" :key="key">
          <div v-if="subject[key] != null"><dt>{{ label }}</dt><dd>{{ subject[key] }}</dd></div>
        </template>
      </dl>
    </template>
    <p v-else class="muted">暂无数据，请登录角色后查看。</p>
  </section>
</template>

<style scoped>
.destinations { display: flex; flex-wrap: wrap; gap: 4px; }
dl { display: grid; gap: 5px; grid-template-columns: repeat(auto-fit, minmax(166px, 1fr)); }
dl div { background: #f0f7ff; padding: 8px 10px; border-radius: 5px; }
.stats { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
.stats div { display: flex; justify-content: space-between; }
dt { color: #557597; }
dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
progress { accent-color: #3185ca; height: 7px; width: 100%; }
details { padding: 8px 4px; border-bottom: 1px solid #deedfa; }
summary { cursor: pointer; }
article { line-height: 1.6; padding: 7px; margin-top: 4px; background: #f0f7ff; white-space: pre-line; }
</style>
