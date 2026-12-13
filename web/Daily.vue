<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps(['api', 'state']);
const error = ref('');
const daily = computed(() => props.state.daily ?? {});
const today = computed(() => daily.value.today);
const map = computed(() => daily.value.map);
const selected = ref(null);
const target = computed(() => daily.value.destinations?.find(item => item.id === selected.value));
const sending = ref('');
const disabled = computed(() => props.state.state !== 'online' || props.state.busy || props.state.batchRunning
  || Boolean(daily.value.pending || sending.value));

watch(() => props.state.state, () => {
  selected.value = null;
  error.value = '';
});

async function run(action) {
  error.value = '';
  if (action === 'maps') {
    selected.value = null;
  }
  if (action === 'teleport') {
    const name = target.value?.name;
    if (!name || !confirm(`确定传送到「${name}」？游戏可能扣除银票，费用以服务器为准。`)) {
      return;
    }
  }
  sending.value = action;
  try {
    await props.api('/daily/' + action, action === 'teleport' ? { id: selected.value } : {});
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
  <section id="daily" class="card operations-card">
    <div class="section-title">
      <div><span class="section-number">08</span><h2>签到与传送</h2></div>
      <span v-if="daily.pending" role="status" class="tag">{{ daily.pending }}中…</span>
    </div>
    <div class="daily-tools">
      <div>
        <div><strong>每日签到</strong><span v-if="today?.date">{{ today.date }}</span></div>
        <p v-if="today?.signed">今日已签到</p>
        <p v-else-if="today">今日未签到</p>
        <p v-else>可直接签到或先查看今日奖励</p>
        <div v-if="today?.name || daily.totals">
          <span v-if="today?.name">{{ today.name }} × {{ today.count }}</span>
          <span v-if="daily.totals">累计 {{ daily.totals.days }} 天，补签 {{ daily.totals.extra }} 天</span>
        </div>
        <div class="operation-row">
          <button class="button secondary" :disabled="disabled" @click="run('status')">刷新签到</button>
          <button class="button primary" :disabled="disabled || today?.signed" @click="run('check-in')">
            {{ today?.signed ? '已签到' : '今日签到' }}
          </button>
        </div>
      </div>
      <div>
        <div><strong>地图传送</strong><span v-if="map">当前位于 {{ map.name }}</span></div>
        <p>传送可能消耗银票，费用以服务器为准</p>
        <div class="operation-row">
          <button class="button secondary" :disabled="disabled" @click="run('maps')">
            {{ daily.destinations ? '刷新' : '读取' }}传送点
          </button>
          <select v-model="selected" aria-label="传送目的地" :disabled="disabled || !daily.destinations?.length">
            <option :value="null">{{ daily.destinations?.length === 0 ? '暂无传送点' : '选择目的地' }}</option>
            <option v-for="item in daily.destinations" :key="item.id" :value="item.id" :disabled="item.id === map?.id">
              {{ item.name }}
            </option>
          </select>
          <button v-if="daily.canCancel" class="button danger" :disabled="sending === 'cancel'" @click="run('cancel')">
            取消传送
          </button>
          <button v-else class="button primary" :disabled="disabled || !target || target.id === map?.id"
            @click="run('teleport')">传送</button>
        </div>
      </div>
    </div>
    <p v-if="error" class="inline-warning" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.daily-tools { display: grid; grid-template-columns: 2fr 3fr; gap: 20px; }
.daily-tools > div { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.daily-tools p, .daily-tools span { margin: 0; color: var(--muted); font-size: 13px; }
.daily-tools span:not(:first-child) { margin-left: 12px; }
.operation-row { margin: auto 0 0; padding-top: 6px; }
.operation-row > select { min-width: 110px; }
@media (max-width: 850px) {
  .daily-tools { grid-template-columns: 1fr; }
}
</style>
