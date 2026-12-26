<script setup>
import { computed, ref } from 'vue';

const props = defineProps(['state', 'data', 'busy', 'query']);
const team = computed(() => props.data.raidTeam);
const leader = computed(() => team.value?.members[0]?.id === props.state.selectedRole?.id);
const word = ref('');
const raids = computed(() => props.data.raids || []);
const result = computed(() => props.data.recruitment);
const current = computed(() => raids.value.find(row => row.id === result.value?.id));

function jobs(mask) {
  if (!mask || mask >= 15) {
    return '不限';
  }
  return ['侠客', '刺客', '术士', '修真'].filter((_, i) => mask & (1 << i)).join('、');
}

function teamAction(action, row = {}, prompt, accept) {
  if (prompt && !confirm(prompt)) {
    return;
  }
  props.query(action, { id: row.id, teamId: row.teamId, accept }, '/raid/team');
}
</script>

<template>
  <div class="tool-menu">
    <strong>副本团队 {{ team?.members.length || 0 }}/{{ team?.capacity || '—' }}</strong>
    <button :disabled="busy" @click="teamAction('refresh')">刷新团队</button>
    <span v-if="team?.refreshRequested" class="muted">已请求，尚未收到新名单</span>
    <button v-if="!team?.members.length" :disabled="busy" @click="teamAction('create')">创建团队</button>
    <button v-else :disabled="busy" @click="teamAction('leave', {}, '确认退出副本团队？')">退出团队</button>
    <button :disabled="busy" @click="query('progress')">我的进度</button>
    <button :disabled="busy" @click="query('list')">招募目录</button>
  </div>
  <article v-if="team">
    <div v-for="(member, i) in team.members" :key="member.id" class="tool-menu">
      <span>{{ i ? '成员' : '团长' }} · {{ member.name }} Lv.{{ member.level }} {{ member.job }}</span>
      <template v-if="leader && i">
        <button :disabled="busy" @click="teamAction('transfer', member, '转让团长给' + member.name + '？')">移交</button>
        <button :disabled="busy" @click="teamAction('kick', member, '将' + member.name + '移出团队？')">移出</button>
      </template>
    </div>
    <div v-if="team.invitation && !team.members.length" class="tool-menu">
      <strong>{{ team.invitation.name }} 邀请你加入副本团队</strong>
      <button :disabled="busy" @click="teamAction('reply', team.invitation, '', true)">接受</button>
      <button :disabled="busy" @click="teamAction('reply', team.invitation, '', false)">拒绝</button>
    </div>
    <template v-if="leader">
      <div class="tool-menu" v-for="person in team.requests" :key="person.id">
        {{ person.name }} Lv.{{ person.level }} {{ person.job }} · 申请入团
        <button :disabled="busy" @click="teamAction('review', person, '', true)">同意</button>
        <button :disabled="busy" @click="teamAction('review', person, '', false)">拒绝</button>
      </div>
    </template>
    <div v-if="team.match" class="tool-menu">
      <span>同进度 · {{ team.match.name || '暂无团队' }} {{ team.match.job }}
        {{ team.match.count }}/{{ team.match.capacity }}</span>
      <button v-if="team.match.teamId && team.match.name && !team.members.length" :disabled="busy"
        @click="teamAction('join', team.match, '申请加入' + team.match.name + '的团队？')">申请入团</button>
    </div>
  </article>
  <div v-if="data.progress" class="tool-menu">
    <strong>我的进度</strong>
    <span v-if="!data.progress.length">暂无进度</span>
    <button v-for="item in data.progress" :key="item.instance" :disabled="busy || !item.instance"
      @click="teamAction('same', { id: item.instance })">{{ item.name }} · 编号 {{ item.progress }} · 查同进度</button>
  </div>
  <article v-if="current">
    <strong>{{ current.name }} · {{ result.teams ? '招募队伍' : '报名玩家' }} ({{ result.rows.length }})</strong>
    <div v-for="(row, i) in result.rows" :key="i">
      {{ row.name }} Lv.{{ row.level }} · {{ row.detail }} · 进度编号 {{ row.progress }}
      <span v-if="result.teams"> · 需求 {{ jobs(row.jobs) }}</span>
      <button v-if="result.teams && !team?.members.length" class="text-button" :disabled="busy"
        @click="teamAction('join', row, '申请加入' + row.name + '的团队？')">申请入团</button>
      <button v-if="!result.teams && leader" class="text-button" :disabled="busy"
        @click="teamAction('invite', row, '邀请' + row.name + '加入团队？')">邀请</button>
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

<style scoped>
article { margin: 6px 0; line-height: 1.8; }
</style>
