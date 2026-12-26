<script setup>
import { computed, ref, watch } from 'vue';
import { money } from './money.js';

const props = defineProps(['api', 'state', 'panel', 'data']);
const emit = defineEmits(['write', 'raid']);
const names = {
  activities: '活动一览', tasks: '已接任务', friends: '好友', inbox: '收件箱',
  bosses: '首领刷新', npcs: '当前地图 NPC', group: '我的队伍',
};
const refresh = {
  activities: ['/daily/activities', '刷新活动'], inbox: ['/inbox', '读取邮箱'], bosses: ['/daily/bosses', '查询首领'],
};
const query = ref('');
const filter = ref(false);
const error = ref('');
const loading = ref(false);
const letter = ref(null);
const reward = ref(null);
const modes = ['队长审批', '直接加入', '队员可审批'];
const leader = computed(() => !!props.data.group?.length && props.data.group[0].id === props.state.selectedRole?.id);
const applicants = computed(() => {
  if (!props.data.group?.length) {
    return props.data.invitation ? [props.data.invitation] : [];
  }
  return leader.value || props.data.groupMode === 2 ? props.data.requests || [] : [];
});
const dialog = computed(() => props.data.dialog);
watch(() => dialog.value?.version, () => {
  reward.value = null;
});
const pending = computed(() => props.state.state !== 'online' || props.state.busy || props.state.batchRunning
  || props.state.daily?.pending || loading.value);
const list = computed(() => props.data[props.panel === 'inbox' ? 'letters' : props.panel] || []);
const rows = computed(() => {
  const word = query.value.trim().toLowerCase();
  return list.value.filter(row => {
    if (filter.value) {
      if (props.panel === 'friends' && !row.online) {
        return false;
      }
      if (props.panel === 'inbox' && (row.read || row.box === 1)) {
        return false;
      }
      if (props.panel === 'bosses' && !row.available) {
        return false;
      }
    }
    const fields = [
      row.name, row.job, row.title, row.from, row.place, row.npc, row.location, row.remark, row.description,
    ];
    return !word || fields.some(field => field?.toLowerCase().includes(word));
  });
});
const filterName = computed(() => ({
  friends: '在线', inbox: '未读', bosses: '已刷新',
})[props.panel]);
let version = 0;
watch([() => props.panel, () => props.state.state], () => {
  version++;
  query.value = '';
  error.value = '';
  letter.value = null;
  filter.value = false;
});

async function operate(path, body) {
  const current = version;
  loading.value = true;
  error.value = '';
  try {
    const result = await props.api(path, { ...body, roleId: props.state.selectedRole.id });
    if (current === version && [235, 680, 763, 790].includes(result?.command)) {
      emit('raid');
    }
  } catch (e) {
    if (current === version) {
      error.value = e.message;
    }
  } finally {
    loading.value = false;
  }
}

function respond(option) {
  const row = dialog.value;
  const label = row.options[option]?.title || row.label;
  const prompt = [row.title, row.cost, '确认执行「' + label + '」？'].filter(Boolean).join('\n');
  if (confirm(prompt)) {
    operate('/npc/respond', { version: row.version, option, reward: reward.value });
  }
}

function setMode(mode) {
  if (mode !== 1 || confirm('启用后，申请者可直接加入队伍，确认修改？')) {
    operate('/group', { action: 'mode', mode });
  }
}

function transfer(row) {
  if (confirm('确认将队长移交给「' + row.name + '」？')) {
    operate('/group', { action: 'transfer', id: row.id });
  }
}

function changeGroup() {
  const joined = list.value.length > 0;
  if (!joined || confirm('确认离开当前队伍？')) {
    operate('/group', { action: joined ? 'exit' : 'create' });
  }
}

async function request(row) {
  const current = version;
  loading.value = true;
  error.value = '';
  letter.value = null;
  try {
    if (row) {
      const result = await props.api('/inbox/read', { id: row.id, box: row.box });
      if (current === version) {
        letter.value = result;
      }
    } else {
      await props.api(refresh[props.panel][0], {});
    }
  } catch (e) {
    if (current === version) {
      error.value = e.message;
    }
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <section v-if="names[panel]" class="card records">
    <div class="section-title">
      <div><h2>{{ names[panel] }}</h2><span class="tag">{{ rows.length }} / {{ list.length }}</span></div>
      <button v-if="panel === 'group'" class="button secondary" :disabled="pending" @click="changeGroup">
        {{ list.length ? '离开队伍' : '创建队伍' }}
      </button>
      <span v-if="panel === 'npcs'" class="tag">{{ state.daily?.map?.name }}</span>
      <button v-if="refresh[panel]" class="button secondary" :disabled="pending"
        @click="request()">{{ loading ? '读取中…' : refresh[panel][1] }}</button>
    </div>
    <div class="operation-row">
      <input v-model="query" type="search" :placeholder="'搜索' + names[panel]" />
      <label v-if="filterName" class="check"><input v-model="filter" type="checkbox" />仅{{ filterName }}</label>
    </div>
    <p v-if="error" role="alert" class="inline-warning">{{ error }}</p>
    <template v-if="panel === 'group'">
      <div v-if="list.length" class="tool-menu">
        <span class="muted">入队设置</span>
        <button v-for="(mode, i) in modes" :key="i" :aria-pressed="data.groupMode === i"
          :disabled="pending || !leader || data.groupMode === i" @click="setMode(i)">{{ mode }}</button>
      </div>
      <div v-for="person in applicants" :key="person.id" class="operation-row">
        <strong>{{ list.length ? '申请' : '邀请' }} · {{ person.name }}</strong>
        <span>{{ person.job }} · {{ person.level }} 级</span>
        <button v-for="accept in [true, false]" :key="String(accept)" class="button secondary" :disabled="pending"
          @click="operate('/group', { action: list.length ? 'request' : 'invitation', id: person.id, accept })">
          {{ accept ? '同意' : '拒绝' }}
        </button>
      </div>
    </template>
    <article v-if="panel === 'npcs' && dialog" class="dialog">
      <strong>{{ dialog.name }} {{ dialog.title }}</strong>
      <p v-for="line in [dialog.text, dialog.description, dialog.condition, dialog.members].filter(Boolean)">
        {{ line }}
      </p>
      <p v-if="dialog.finishNpc">交付给 {{ dialog.finishNpc }}</p>
      <p v-if="dialog.rewards?.length">奖励 {{ dialog.rewards.map(r => r.name + ' × ' + r.count).join('、') }}</p>
      <div v-if="dialog.choices?.length" class="operation-row">
        <label v-for="item in dialog.choices" :key="item.id" class="check" :title="item.description">
          <input v-if="dialog.action === 1" v-model="reward" type="radio" name="reward" :value="item.id" />
          {{ item.name }} × {{ item.count }}
        </label>
      </div>
      <p v-if="dialog.cost || dialog.warning" class="inline-warning">{{ dialog.cost }} {{ dialog.warning }}</p>
      <div class="operation-row">
        <button v-for="(option, i) in dialog.options" :key="i" class="button secondary" :disabled="pending"
          @click="respond(i)">{{ option.title }}</button>
        <button v-if="dialog.label" class="button primary" @click="respond()"
          :disabled="pending || (dialog.action === 1 && dialog.choices.length > 0 && reward == null)">
          {{ dialog.label }}
        </button>
      </div>
    </article>
    <p v-if="panel === 'npcs'" class="muted">仅在对话 NPC 身旁可交谈，传送到同一张地图后仍需靠近。</p>
    <p v-if="panel === 'inbox'" class="muted">打开邮件可能标记为已读，不领取附件、不支付邮资。</p>
    <p v-if="panel === 'bosses'" class="muted">按官方面板的限制，每 60 秒可查询一次。</p>
    <article v-if="letter" class="letter">
      <button class="text-button" @click="letter = null">关闭</button>
      <strong>{{ letter.title || '无标题' }} · {{ letter.from }}</strong>
      <p>{{ letter.content }}</p>
      <div class="attachments">
        <span v-for="(item, i) in letter.items" :key="i" :title="item.description">
          {{ item.name }} × {{ item.count }}
        </span>
        <span v-if="letter.silver">
          {{ ({ 1: '银子', 2: '银票', 4: '金子', 8: '金票' })[letter.currency] || '金额' }}
          {{ money(letter.silver) }}
        </span>
      </div>
    </article>
    <p v-if="!rows.length" class="muted">
      {{ state.state !== 'online' ? '请先登录角色' : list.length ? '没有匹配的记录' : '暂无数据' }}
    </p>
    <div v-else-if="panel === 'tasks' || panel === 'activities'" class="entries">
      <details v-for="item in rows" :key="item.id">
        <summary>
          <strong>{{ item.title || item.name }}</strong>
          <span>{{ item.place || item.location }} {{ item.time || item.group }}</span>
          <span v-if="item.level">{{ item.level }} 级</span>
        </summary>
        <p>{{ item.description }}</p>
        <p v-if="item.objective">{{ item.objective }}</p>
        <p v-if="item.finishNpc">交付给 {{ item.finishNpc }}</p>
        <div v-for="(part, i) in item.progress" :key="i">{{ part.status === 1 ? '✓' : '·' }} {{ part.text }}</div>
        <p v-if="item.rewards?.length">奖励 {{ item.rewards.map(r => r.name + ' × ' + r.count).join('、') }}</p>
        <p v-if="item.choices?.length">可选 {{ item.choices.map(r => r.name + ' × ' + r.count).join('、') }}</p>
      </details>
    </div>
    <div v-else class="table-scroll">
      <table v-if="panel === 'group'">
        <thead><tr><th>身份</th><th>成员</th><th>等级</th><th>职业</th><th>帮会</th><th>状态</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td>{{ row.id === list[0].id ? '队长' : '队员' }}</td><td>{{ row.name }}</td>
            <td>{{ row.level }}</td><td>{{ row.job }}</td><td>{{ row.guild || '—' }}</td>
            <td>
              {{ row.fighting ? '战斗中' : '非战斗' }}
              <button v-if="leader && row.id !== list[0].id" class="text-button" :disabled="pending"
                @click="transfer(row)">移交队长</button>
            </td>
          </tr>
        </tbody>
      </table>
      <table v-else-if="panel === 'npcs'">
        <thead><tr><th>名称</th><th>坐标</th><th>说明</th><th></th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id + '/' + row.x + '/' + row.y">
            <td>{{ row.name }}</td><td>{{ row.x }}, {{ row.y }}</td>
            <td>{{ row.description || ({ 3: '传送点', 5: '资源点' })[row.type] || '—' }}</td>
            <td>
              <button v-if="row.type === 1" class="text-button" :disabled="pending"
                @click="operate('/npc/talk', { mapId: state.daily.map?.id, npcId: row.id })">交谈</button>
            </td>
          </tr>
        </tbody>
      </table>
      <table v-else-if="panel === 'bosses'">
        <thead><tr><th>首领</th><th>等级</th><th>地图</th><th>状态</th><th>刷新时间</th><th>击败者</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td>{{ row.name }}</td><td>{{ row.level }}</td><td>{{ row.location }}</td>
            <td>{{ row.available ? '已刷新' : '刷新中' }}</td>
            <td>{{ row.time === '-1' ? '—' : row.time }}</td><td>{{ row.killer || '—' }}</td>
          </tr>
        </tbody>
      </table>
      <table v-else-if="panel === 'friends'">
        <thead><tr><th>好友</th><th>等级</th><th>职业</th><th>位置</th><th>友好度</th><th>备注</th><th></th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td>{{ row.name }}</td><td>{{ row.level }}</td><td>{{ row.job }}</td>
            <td>{{ row.online ? row.position || '在线' : '离线' }}</td><td>{{ row.affinity }}</td>
            <td>{{ row.remark || row.relation }}</td>
            <td><button class="text-button" :disabled="pending" @click="emit('write', row.name)">写邮件</button></td>
          </tr>
        </tbody>
      </table>
      <table v-else>
        <thead><tr><th>状态</th><th>发件人</th><th>标题</th><th>剩余 / 时间</th><th></th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.box + '-' + row.id">
            <td>{{ row.box === 1 ? '收藏' : row.read ? '已读' : '未读' }}</td>
            <td>{{ row.from }}</td><td>{{ row.title || '无标题' }}</td>
            <td>{{ row.box === 0 ? row.days + ' 天' : row.time }}</td>
            <td><button class="text-button" :disabled="pending" @click="request(row)">查看</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.entries details { border-bottom: 1px solid #e3eff9; padding: 9px 5px; }
.entries summary { cursor: pointer; }
.entries summary span { margin-left: 12px; color: var(--muted); font-size: 12px; }
.entries p, .letter p { white-space: pre-line; line-height: 1.7; overflow-wrap: anywhere; }
.dialog { background: #edf6ff; border-radius: 5px; padding: 10px; white-space: pre-line; overflow-wrap: anywhere; }
.dialog p { margin: 5px 0; }
.letter { padding: 12px; background: #edf6ff; border-radius: 5px; }
.letter button { float: right; }
.attachments { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
