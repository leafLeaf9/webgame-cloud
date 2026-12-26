<script setup>
import { computed, onUnmounted, ref } from 'vue';

const props = defineProps(['api', 'state', 'data', 'busy']);
const emit = defineEmits(['dialog', 'error']);
const raid = computed(() => props.data.raid || {});
const map = computed(() => props.state.daily?.map);
const entry = computed(() => raid.value.entry);
const bonus = computed(() => raid.value.bonus);
const tower = computed(() => raid.value.tower);
const levels = computed(() => raid.value.levels);
const auto = computed(() => raid.value.auto);
const now = ref(Date.now());
const timer = setInterval(() => now.value = Date.now(), 1000);
onUnmounted(() => clearInterval(timer));
const remaining = expires => Math.max(0, Math.ceil((expires - now.value) / 1000));
const loading = ref(false);
const locked = computed(() => props.busy || loading.value || props.data.battle);
const active = ref('');
const npc = ref('');
const candidates = computed(() => (props.data.npcs || []).filter(row => row.type === 1 &&
  (row.name + row.description).includes(npc.value)));
const states = ['', '进行中', '失败', '已完成', '计时中', '暂停'];

// 入口地图仅作定位，传送前必须与当前角色实际传送点核对，入场 NPC 由当前地图下发。
const entrances = [
  ['保卫灵昌', 13], ['兜仙殿', 152], ['迷魂谷', 151], ['五行宫', 172], ['灵宠幻境', 71],
  ['精灵王国', 156], ['绿野仙踪', 87], ['天渊殿堂', 80], ['天空逆袭', 83], ['鬼谷炼狱', 151],
  ['双星殿', 95], ['燃烧的村庄', 91], ['古墓历险', 68], ['拯救灵昌', 13],
  ['主母之林', 109], ['勇闯地宫', 205], ['勇闯亡语秘境', 80], ['万兽谷', 84], ['各显神通', 71],
  ['回梦', 13], ['御剑门', 12], ['鬼府地牢', 100],
];
const destination = computed(() => {
  const id = entrances.find(row => row[0] === active.value)?.[1];
  return props.state.daily?.destinations?.find(row => row.id === id);
});

async function request(path, body) {
  loading.value = true;
  emit('error', '');
  try {
    return await props.api(path, { ...body, roleId: props.state.selectedRole.id });
  } catch (e) {
    emit('error', e.message);
  } finally {
    loading.value = false;
  }
}

async function locate(name) {
  active.value = name;
  npc.value = '';
  if (!props.state.daily?.destinations) {
    await request('/daily/maps', {});
  }
}

function travel() {
  if (confirm('传送到「' + destination.value.name + '」？可能消耗传送资源，落地后选择入口 NPC。')) {
    request('/daily/teleport', { id: destination.value.id });
  }
}

async function talk(row) {
  if (!confirm('前往「' + row.name + '」并交谈？距离较远时使用同图飞行，可能消耗道具。')) {
    return;
  }
  const target = { source: 'npcs', mapId: map.value.id, npcId: row.id, x: row.x, y: row.y };
  const result = await request('/task/run', { rows: [target], fly: true });
  if (result?.dialog) {
    emit('dialog');
  }
}

function choose(panel, action, message, id) {
  if (!message || confirm(message)) {
    request('/raid', { action, version: panel.version, id });
  }
}
</script>

<template>
  <article v-if="entry && remaining(entry.expires)">
    <strong>{{ entry.title }} · 待入场 {{ remaining(entry.expires) }} 秒</strong>
    <div class="table-scroll">
      <table>
        <thead><tr><th>进度</th><th v-for="name in entry.members">{{ name }}</th></tr></thead>
        <tbody>
          <tr v-for="line in entry.cells">
            <td v-for="(value, i) in line">{{ i && value === '1' ? '✓' : i && value === '0' ? '—' : value }}</td>
          </tr>
          <tr><th>准备</th><td v-for="name in entry.members">{{ entry.ready.includes(name) ? '已准备' : '等待' }}</td></tr>
        </tbody>
      </table>
    </div>
    <div v-if="!entry.sent && !entry.ready.includes(state.selectedRole.name)" class="tool-menu">
      <button :disabled="locked" @click="choose(entry, 'ready', '确认当前进度并进入副本？')">准备进入</button>
      <button :disabled="locked" @click="choose(entry, 'decline', '确认取消本次入场？')">取消入场</button>
    </div>
  </article>
  <article v-if="raid.active">
    <strong>副本目标</strong>
    <div v-for="goal in raid.active.goals" :key="goal.main + '/' + goal.id">
      {{ goal.main ? '主线' : '支线' }} · {{ goal.text }} · {{ states[goal.state] }}
      <span v-if="goal.expires">剩余 {{ remaining(goal.expires) }} 秒</span>
    </div>
  </article>
  <article v-if="bonus">
    <strong>副本结算 · 等级 {{ bonus.grade }} · 得分 {{ bonus.score }}</strong>
    <p v-if="bonus.fixed.name" :title="bonus.fixed.description">{{ bonus.fixed.name }} × {{ bonus.fixed.count }}</p>
    <div v-if="bonus.phase === 1 && !bonus.sent" class="tool-menu">
      <button v-for="n in 4" :disabled="locked" @click="choose(bonus, 'box', '确认选择第 ' + n + ' 个宝箱？', n - 1)">
        宝箱 {{ n }}
      </button>
    </div>
    <span v-else-if="bonus.phase !== 3">等待开箱结果</span>
    <template v-else>
      <div v-for="member in [bonus.self, ...bonus.others]">
      {{ member.name }} · {{ member.selected >= 0 ? '宝箱 ' + (member.selected + 1) : '未选' }}
      {{ member.boxes[member.selected]?.description }} {{ member.boxes[member.selected]?.count }}
      </div>
    </template>
  </article>
  <article v-if="tower">
    <strong>修行塔 · 第 {{ tower.floor }} 层 · 收益 {{ tower.income }}</strong>
    <div v-if="remaining(tower.expires)" class="tool-menu">
      扫荡剩余 {{ remaining(tower.expires) }} 秒
      <button :disabled="locked || tower.sent" @click="choose(tower, 'stopSweep', '确认停止扫荡？')">停止扫荡</button>
    </div>
    <div v-else class="tool-menu">
      <button :disabled="locked || tower.sent" @click="choose(tower, 'climb', '确认挑战当前层？')">挑战</button>
      <button :disabled="locked || tower.sent || !tower.sweep"
        @click="choose(tower, 'sweep', '确认开始扫荡？')">扫荡</button>
      <button :disabled="locked || tower.sent || tower.freeSwitch <= 0"
        @click="choose(tower, 'switch', '使用一次免费切换？')">切换 {{ tower.freeSwitch }}</button>
      <button :disabled="locked || tower.sent || tower.freeRefresh <= 0"
        @click="choose(tower, 'refresh', '使用一次免费刷新？')">刷新 {{ tower.freeRefresh }}</button>
    </div>
  </article>
  <article v-if="levels">
    <div class="tool-menu">
      <strong>挑战关卡</strong>
      <button :disabled="locked || levels.sent || levels.page === 0 || levels.edge === -1 || auto?.running"
        @click="choose(levels, 'previous')">上一页</button>
      <button :disabled="locked || levels.sent || ![-1, 0].includes(levels.edge) || auto?.running"
        @click="choose(levels, 'next')">下一页</button>
      <button :disabled="locked || levels.sent || auto?.running" @click="choose(levels, 'openAuto')">查看自动挑战</button>
    </div>
    <div v-for="row in levels.rows" :key="row.id">
      <button class="text-button" :disabled="locked || levels.sent || auto?.running || row.done >= row.total"
        @click="choose(levels, 'challenge', '挑战「' + row.title + '」？消耗 ' + row.cost, row.id)">
        {{ row.title }} {{ row.done }}/{{ row.total }}
      </button>
      {{ row.passed ? '已通过' : '未通过' }} · 奖励 {{ row.reward }} · 消耗 {{ row.cost }}
    </div>
  </article>
  <article v-if="auto">
    <div class="tool-menu">
      <strong>自动挑战 · {{ auto.running ? remaining(auto.expires) + ' 秒' : '未运行' }}</strong>
      <button v-if="auto.running" :disabled="locked || auto.sent"
        @click="choose(auto, 'stopAuto', '确认停止自动挑战？')">停止</button>
      <button v-else :disabled="locked || auto.sent"
        @click="choose(auto, 'startAuto', '按服务器设置自动挑战，将消耗对应关卡资源，确认开始？')">开始</button>
    </div>
    <div>{{ auto.report }}</div>
  </article>
  <article>
    <div class="tool-menu">
      <button v-for="[name] in entrances" :key="name" :disabled="locked" :aria-pressed="active === name"
        @click="locate(name)">{{ name }}</button>
    </div>
    <div v-if="active" class="operation-row">
      <strong>{{ active }}</strong>
      <span v-if="!destination" class="muted">当前传送列表没有对应入口地图</span>
      <button v-else-if="destination.id !== map?.id" class="button secondary"
        :disabled="locked" @click="travel">传送至{{ destination.name }}</button>
      <span v-else>已在入口地图，请选择 NPC</span>
    </div>
    <div class="operation-row">
      <strong>{{ map?.name }} · 当前地图 NPC</strong>
      <input type="search" v-model.trim="npc" placeholder="搜索入口或 NPC" />
      <button v-if="data.dialog" class="text-button" @click="emit('dialog')">查看对话</button>
    </div>
    <div class="tool-menu">
      <button v-for="row in candidates" :key="row.id" :title="row.description" :disabled="locked" @click="talk(row)">
        {{ row.name }} ({{ row.x }},{{ row.y }})
      </button>
    </div>
  </article>
</template>

<style scoped>
article { padding: 7px 0; border-bottom: 1px solid var(--border); line-height: 1.7; overflow-wrap: anywhere; }
.tool-menu { margin: 4px 0; }
</style>
