/** 仅用于显式授权后的只读实测；不导入邮寄模块，不发送移物/邮件消息。 */
import { Registry } from '../server/game/registry.js';
import { GameSession } from '../server/game/session.js';
import { mkdir, writeFile } from 'node:fs/promises';

const username = process.env.TIANSHU_USERNAME;
const password = process.env.TIANSHU_PASSWORD;
if (!username || !password) throw new Error('请通过环境变量提供测试账号，勿把凭据写入源码');
const session = new GameSession({ registry: new Registry() });
const summary = {
  startedAt: new Date().toISOString(),
  login: false,
  lines: 0,
  roles: 0,
  inventory: false,
  heartbeats: 0,
  mailSent: false,
};
session.on('log', (log) => console.log(`[${log.source}] ${log.message}`));
let selected = false;
session.on('state', () => {
  if (session.state === 'lines' && !selected) {
    selected = true;
    summary.login = true;
    summary.lines = session.lines.length;
    const line = session.lines.find((l) => l.name.includes('一线')) ?? session.lines[0];
    void session.chooseLine(line.id).catch((e) => console.error(e.message));
  }
  summary.roles = Math.max(summary.roles, session.roles.length);
  summary.inventory ||= Boolean(session.inventoryAt);
  summary.heartbeats = session.heartbeatCount;
});
try {
  await session.login({ username, password, serverCode: 'n27', autoHighest: true });
  const deadline = Date.now() + 105000;
  while (Date.now() < deadline && session.state !== 'disconnected') {
    if (summary.inventory && summary.heartbeats >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  summary.finalState = session.state;
  summary.unlockedSlots = session.snapshot().unlockedSlots;
  summary.occupiedSlots = [...session.items.values()].filter((i) => i.bagId === 1).length;
  summary.highestRoleSelected = Boolean(
    session.selectedRole &&
    session.selectedRole.level === Math.max(...session.roles.map((r) => r.level)),
  );
  summary.rssMiB = Math.round(process.memoryUsage().rss / 1024 / 1024);
  summary.finishedAt = new Date().toISOString();
  await mkdir('work', { recursive: true });
  await writeFile('work/live-verification.json', JSON.stringify(summary, null, 2));
  console.log('只读实测结果：' + JSON.stringify(summary));
  if (!summary.inventory || summary.heartbeats < 2) process.exitCode = 1;
} finally {
  session.dispose();
}
