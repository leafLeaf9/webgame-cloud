<script setup>
import { ref, onMounted, onUnmounted, watch, computed } from 'vue';
const props = defineProps(['api', 'state', 'credentials', 'mode']);
const emit = defineEmits(['select-account', 'error', 'notice']);
const accounts = ref([]), accountId = ref(''), manage = ref(false);
const presets = ref([]), eventId = ref(''), edit = ref(null);
const text = ref(''), recipients = ref([]), duplicates = ref(0), interval = ref(3000);
const batch = ref({ entries: [] }), check = ref(null), guild = ref({ data: null });
const working = ref(false), guildLoading = ref(false), guildSearch = ref(''), guildPage = ref(1);
const guildMembers = computed(() => (guild.value.data?.members ?? []).filter(m => !guildSearch.value || m.name.includes(guildSearch.value)));
const shownMembers = computed(() => guildMembers.value.slice((guildPage.value - 1) * 50, guildPage.value * 50));
const successCount = computed(() => batch.value.entries.filter(e => e.status === 'success').length);
let poll;
async function run(fn) {
  working.value = true;
  try { await fn(); } catch (e) { emit('error', e.message); }
  finally { working.value = false; }
}
async function refreshAccounts() { accounts.value = await props.api('/accounts'); }
async function selectAccount() {
  if (!accountId.value) return;
  await run(async () => emit('select-account', await props.api(`/accounts/${accountId.value}`)));
}
async function removeAccount() {
  if (!accountId.value || !confirm('从本机账号库删除所选账号？')) return;
  await run(async () => { accounts.value = await props.api(`/accounts/${accountId.value}`, null, 'DELETE'); accountId.value = ''; });
}
async function saveAccount() {
  await run(async () => {
    accounts.value = await props.api('/accounts', { ...props.credentials, id: accountId.value || undefined });
    emit('notice', '账号资料已保存。');
  });
}
async function parse() {
  check.value = null;
  const result = await props.api('/batch/parse', { text: text.value });
  recipients.value = result.recipients; duplicates.value = result.duplicates;
}
async function importList(event) {
  const file = event.target.files?.[0]; if (!file) return;
  await run(async () => { text.value = await file.text(); await parse(); });
  event.target.value = '';
}
const payload = () => ({ eventId: eventId.value, text: text.value, interval: Number(interval.value) });
async function startBatch() {
  if (!confirm('确认按当前活动预设逐人发送邮件？发送后物品将转移给收件人。')) return;
  await run(async () => { await parse(); batch.value = await props.api('/batch/start', payload()); });
}
function editPreset(fresh = false) {
  edit.value = fresh ? { name: '', items: [{ name: '', quantity: 1 }] } : JSON.parse(JSON.stringify(presets.value.find(p => p.id === eventId.value)));
}
async function savePreset() {
  await run(async () => {
    presets.value = await props.api('/presets', edit.value);
    eventId.value = edit.value.id || presets.value.at(-1).id; edit.value = null; check.value = null;
  });
}
async function removePreset() {
  if (!eventId.value || !confirm('删除当前活动预设？')) return;
  await run(async () => { presets.value = await props.api(`/presets/${eventId.value}`, null, 'DELETE'); eventId.value = presets.value[0]?.id || ''; });
}
async function refreshGuild() {
  guildLoading.value = true;
  try { guild.value = await props.api('/guild/refresh', {}); guildPage.value = 1; }
  catch (e) { emit('error', e.message); guild.value = await props.api('/guild'); }
  finally { guildLoading.value = false; }
}
watch(() => props.state.state, async value => {
  if (value === 'online') await refreshAccounts();
  if (value === 'disconnected') guild.value = { data: null };
});
watch([text, eventId, interval], () => { check.value = null; });
watch(guildSearch, () => { guildPage.value = 1; });
onMounted(async () => {
  await run(async () => {
    await refreshAccounts(); presets.value = await props.api('/presets'); eventId.value = presets.value[0]?.id || '';
    batch.value = await props.api('/batch'); guild.value = await props.api('/guild');
  });
  if (props.mode !== 'accounts') poll = setInterval(async () => { try { batch.value = await props.api('/batch'); } catch {} }, 1200);
});
onUnmounted(() => clearInterval(poll));
const statusLabel = status => ({ pending: '待发送', sending: '正在发送', success: '成功', uncertain: '待核对', failed: '失败' }[status] || status);
</script>

<template>
  <section v-if="mode === 'accounts'" id="accounts" class="card operations-card">
    <div class="section-title"><div><span class="section-number">05</span><h2>本机账号库</h2></div><button class="text-button" @click="manage = !manage">{{ manage ? '收起管理' : '管理账号' }}</button></div>
    <div class="operation-row">
      <select v-model="accountId" :disabled="state.state !== 'disconnected'" @change="selectAccount">
        <option value="">选择已登录账号，或在下方输入新账号</option>
        <option v-for="account in accounts" :key="account.id" :value="account.id">{{ account.serverCode.toUpperCase() }} · {{ account.username }}</option>
      </select><button class="button secondary" :disabled="working" @click="run(refreshAccounts)">刷新</button>
    </div>
    <div v-if="manage" class="account-management">
      <p>选择账号会将资料填入下方登录表单，可修改后保存。密码在本机加密保存，请妥善保管 data 下的密钥与数据库。</p>
      <div class="operation-row">
        <button class="button secondary" :disabled="working || !credentials.password" @click="saveAccount">
          保存账号资料
        </button>
        <button class="button danger" :disabled="!accountId || working" @click="removeAccount">删除所选账号</button>
      </div>
    </div>
  </section>

  <section v-if="mode !== 'accounts'" v-show="mode === 'batch'" id="batch" class="card operations-card">
    <div class="section-title"><div><span class="section-number">06</span><h2>活动批量邮寄</h2></div><span class="tag">逐人确认 · 间隔可调</span></div>
    <div class="operation-row">
      <label class="grow">活动预设<select v-model="eventId" :disabled="batch.running"><option v-for="event in presets" :key="event.id" :value="event.id">{{ event.name }}</option></select></label>
      <button class="button secondary" :disabled="!eventId || batch.running" @click="editPreset()">修改</button><button class="button secondary" :disabled="batch.running" @click="editPreset(true)">新增</button><button class="text-button" :disabled="!eventId || batch.running" @click="removePreset">删除</button>
    </div>
    <div class="preset-materials" v-if="!edit"><span v-for="item in presets.find(p => p.id === eventId)?.items || []" :key="item.name">{{ item.name }} <b>× {{ item.quantity.toLocaleString() }}</b></span></div>
    <div v-if="edit" class="preset-editor">
      <label>活动名称<input v-model="edit.name" maxlength="60" /></label>
      <div v-for="(item, index) in edit.items" :key="index" class="operation-row"><input v-model="item.name" placeholder="物品完整名称" /><input v-model.number="item.quantity" type="number" min="1" placeholder="数量" /><button class="text-button" @click="edit.items.splice(index, 1)">移除</button></div>
      <div class="operation-row"><button class="button secondary" @click="edit.items.push({ name: '', quantity: 1 })">添加材料</button><button class="button primary" :disabled="working" @click="savePreset">保存预设</button><button class="text-button" @click="edit = null">取消</button></div>
    </div>
    <label>收件名单（支持接龙编号，或每行一个角色名；角色名原样保留）<textarea v-model="text" rows="6" :disabled="batch.running" placeholder="1.角色甲&#10;2.角色乙" /></label>
    <div class="operation-row"><label class="file-button button secondary">导入接龙 TXT<input type="file" accept=".txt,text/plain" :disabled="batch.running" @change="importList" /></label><button class="button secondary" :disabled="working || batch.running" @click="run(parse)">解析名单</button><label>收件人间隔（毫秒）<input v-model.number="interval" type="number" min="0" max="3600000" :disabled="batch.running" /></label></div>
    <p v-if="recipients.length">共 {{ recipients.length }} 位收件人<span v-if="duplicates">，已去除 {{ duplicates }} 个重复名字</span>。请核对下方名单。</p>
    <div v-if="recipients.length" class="recipient-chips"><span v-for="(name, index) in recipients" :key="name">{{ index + 1 }}. {{ name }}</span></div>
    <div v-if="check" class="preview-box"><strong>全部材料充足，共 {{ check.recipients.length }} 人</strong><p v-for="item in check.totals" :key="item.name">{{ item.name }} 合计 {{ item.quantity.toLocaleString() }}</p></div>
    <div class="operation-row"><button class="button secondary" :disabled="working || batch.running || state.state !== 'online'" @click="run(async () => { await parse(); check = await api('/batch/check', payload()); })">核对全部材料</button><button class="button primary" :disabled="working || batch.running || state.state !== 'online'" @click="startBatch">开始批量邮寄</button><button class="button danger" :disabled="!batch.running" @click="run(async () => { batch = await api('/batch/stop', {}); })">停止批量</button></div>
    <p class="muted">开始时与每位收件人发送前都会重新核对材料。失败或结果不确定即停止；重启后不自动续发。</p>
    <div v-if="batch.id" class="batch-progress"><strong>{{ batch.message }}</strong><p>成功 {{ successCount }} / {{ batch.entries.length }}</p><div class="table-scroll batch-results"><table><thead><tr><th>收件人</th><th>结果</th><th>详情</th></tr></thead><tbody><tr v-for="entry in batch.entries" :key="entry.name"><td>{{ entry.name }}</td><td>{{ statusLabel(entry.status) }}</td><td>{{ entry.detail || '—' }}</td></tr></tbody></table></div></div>
  </section>

  <section v-if="mode !== 'accounts'" v-show="mode === 'guild'" id="guild" class="card operations-card">
    <div class="section-title"><div><span class="section-number">07</span><h2>帮会成员</h2></div><div class="operation-row"><button class="button secondary" :disabled="guildLoading || state.state !== 'online'" @click="refreshGuild">{{ guildLoading ? '正在读取完整成员…' : '读取 / 刷新帮会' }}</button><a v-if="guild.data && state.state === 'online'" class="button primary" href="/api/guild/export" download>导出完整 Excel</a></div></div>
    <p v-if="!guild.data">登录后读取帮会信息。官方协议一次返回全部成员，界面每页显示 50 人；重复请求间隔至少 1 秒。</p>
    <div v-if="guild.error" class="inline-warning">{{ guild.error }}</div>
    <template v-if="guild.data">
      <p><strong>{{ guild.data.name }}</strong> · {{ guild.data.level }} 级 · 全部 {{ guild.data.members.length }} 人 · 在线 {{ guild.data.online }} 人 · 读取时间 {{ new Date(guild.data.loadedAt).toLocaleString() }}</p>
      <input v-model="guildSearch" placeholder="按角色名搜索（仅影响页面显示，导出仍包含所有成员）" />
      <div class="table-scroll"><table><thead><tr><th>姓名</th><th>所在分线 / 位置</th><th>等级</th><th>职业</th><th>职位</th><th>贡献度</th><th>状态</th></tr></thead><tbody><tr v-for="member in shownMembers" :key="member.id"><td>{{ member.name }}</td><td>{{ member.position }}</td><td>{{ member.level }}</td><td>{{ member.job }}</td><td>{{ member.hall }}{{ member.rank }}</td><td><b>{{ member.contribution.toLocaleString() }}</b></td><td>{{ member.status === 1 ? '在线' : '离线' }}</td></tr></tbody></table></div>
      <div class="operation-row"><button class="button secondary" :disabled="guildPage <= 1" @click="guildPage--">上一页</button><span>第 {{ guildPage }} / {{ Math.max(1, Math.ceil(guildMembers.length / 50)) }} 页</span><button class="button secondary" :disabled="guildPage * 50 >= guildMembers.length" @click="guildPage++">下一页</button></div>
    </template>
  </section>
</template>
