import express from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Registry } from './game/registry.js';
import { raidTeamAction } from './game/raid-team.js';
import { GameSession } from './game/session.js';
import { MailService } from './game/mail.js';
import { Store } from './store.js';
import { Icons } from './icons.js';
import { Settings } from './settings.js';
import { GuildService } from './game/guild.js';
import { BatchService, parseRecipients } from './game/batch.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function createApplication({
  registry = new Registry(),
  dataDirectory = path.join(root, 'data'),
} = {}) {
  const app = express();
  const store = new Store(dataDirectory);
  const icons = new Icons(path.join(dataDirectory, 'icons'));
  const session = new GameSession({ registry, icons });
  const mail = new MailService(session, store);
  const settings = new Settings(store, dataDirectory);
  const guild = new GuildService(session);
  const batch = new BatchService(session, mail, settings);
  let pendingAccount = null;
  session.on('disconnected', () => { pendingAccount = null; });
  session.on('inventory', () => {
    if (!pendingAccount) return;
    try { settings.saveAccount(pendingAccount); }
    catch (error) { session.log('error', `账号库保存失败：${error.message}`); }
    pendingAccount = null;
  });
  const accessKey = randomBytes(32).toString('hex');
  const clients = new Set();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  // 本机工具只允许本机 Host，阻止恶意站点利用 DNS 重绑定操纵已登录角色。
  app.use((req, res, next) => {
    const hostname = req.hostname;
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname))
      return res.status(403).json({ error: '此工具只接受本机访问' });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (req.path.startsWith('/api')) {
      res.setHeader('Cache-Control', 'no-store');
      const origin = req.get('origin');
      if (origin && origin !== `${req.protocol}://${req.get('host')}`)
        return res.status(403).json({ error: '禁止跨站请求' });
      if (req.method !== 'GET') {
        const supplied = Buffer.from(req.get('x-csrf-token') ?? '');
        const expected = Buffer.from(accessKey);
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
          return res.status(403).json({ error: '页面凭据失效，请刷新页面' });
      }
    }
    next();
  });
  const safe = (handler) => async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };
  app.get('/api/bootstrap', (req, res) =>
    res.json({
      csrf: accessKey,
      state: session.snapshot(),
      logs: session.logs,
      orders: store.list(),
      accounts: settings.accounts(),
      presets: settings.presets(),
      guild: guild.snapshot(),
      batch: batch.snapshot(),
    }),
  );
  app.get(
    '/api/servers',
    safe(async (req, res) => res.json(await registry.catalog())),
  );
  app.post(
    '/api/servers/refresh',
    safe(async (req, res) => res.json(await registry.catalog(true))),
  );
  app.get('/api/state', (req, res) => res.json(session.snapshot()));
  app.post(
    '/api/protection/unlock',
    safe(async (req, res) => {
      await session.unlockProtection(req.body.password ?? '');
      res.json(session.protection);
    }),
  );
  app.post(
    '/api/login',
    safe(async (req, res) => {
      await session.login(req.body);
      if (req.body.rememberAccount) pendingAccount = { ...req.body, id: undefined };
      res.json({ ok: true });
    }),
  );
  app.post(
    '/api/line',
    safe(async (req, res) => {
      await session.chooseLine(String(req.body.id));
      res.json({ ok: true });
    }),
  );
  app.post(
    '/api/role',
    safe(async (req, res) => {
      session.chooseRole(req.body.id);
      res.json({ ok: true });
    }),
  );
  app.post(
    '/api/disconnect',
    safe(async (req, res) => {
      if (session.busy || session.batchRunning) throw new Error('邮寄进行中，请先停止批量任务并等待结果后退出');
      session.disconnect('已主动退出游戏连接');
      res.json({ ok: true });
    }),
  );
  app.post(
    '/api/mail/preview',
    safe(async (req, res) => res.json(mail.preview(req.body))),
  );
  app.post(
    '/api/mail/send',
    safe(async (req, res) => res.json(mail.start(req.body))),
  );
  app.get('/api/accounts', (req, res) => res.json(settings.accounts()));
  app.get('/api/accounts/:id', safe(async (req, res) => res.json(settings.account(req.params.id))));
  app.post('/api/accounts', safe(async (req, res) => res.json(settings.saveAccount(req.body))));
  app.delete('/api/accounts/:id', safe(async (req, res) => res.json(settings.deleteAccount(req.params.id))));
  app.get('/api/presets', (req, res) => res.json(settings.presets()));
  app.post('/api/presets', safe(async (req, res) => res.json(settings.savePreset(req.body))));
  app.delete('/api/presets/:id', safe(async (req, res) => res.json(settings.deletePreset(req.params.id))));
  const daily = session.daily;
  app.post('/api/daily/run', safe(async (req, res) => {
    res.json(await daily.runSelected(req.body.actions, req.body.roleId));
  }));
  app.post('/api/daily/stop', (req, res) => {
    daily.stopSelected();
    res.json({ ok: true });
  });
  app.post('/api/daily/status', safe(async (req, res) => res.json(await daily.refreshCheckIn())));
  app.post('/api/daily/check-in', safe(async (req, res) => res.json(await daily.checkIn())));
  app.post('/api/daily/fashion', safe(async (req, res) => res.json(await daily.fashion())));
  app.post('/api/daily/login-gift', safe(async (req, res) => res.json(await daily.loginGift())));
  app.post('/api/daily/event', safe(async (req, res) => res.json(await daily.event())));
  app.post('/api/daily/event-gift', safe(async (req, res) => res.json(await daily.eventGift())));
  app.post('/api/daily/online-gift', safe(async (req, res) => res.json(await daily.onlineGift())));
  app.post('/api/daily/wish', safe(async (req, res) => res.json(await daily.wish())));
  app.post('/api/daily/wish-gift', safe(async (req, res) => res.json(await daily.wishGift())));
  app.post('/api/daily/liveness', safe(async (req, res) => res.json(await daily.liveness())));
  app.post('/api/daily/liveness-gift', safe(async (req, res) => res.json(await daily.livenessGift(req.body.id))));
  app.post('/api/daily/activities', safe(async (req, res) => res.json(await daily.activities())));
  app.post('/api/daily/bosses', safe(async (req, res) => res.json(await daily.bosses())));
  app.post('/api/battle/flee', safe(async (req, res) => res.json(session.flee(req.body))));
  app.post('/api/gather', safe(async (req, res) => res.json(await session.records.gather(req.body))));
  app.post('/api/gather/stop', (req, res) => {
    session.records.stopGather();
    res.json({ ok: true });
  });
  app.post('/api/task/run', safe(async (req, res) => res.json(await session.records.runRoute(req.body))));
  app.post('/api/task/stop', (req, res) => {
    session.records.stopRoute();
    res.json({ ok: true });
  });
  app.post('/api/task', safe(async (req, res) => res.json(await session.records.task(req.body))));
  app.post('/api/npc/talk', safe(async (req, res) => res.json(await session.records.talk(req.body))));
  app.post('/api/npc/respond', safe(async (req, res) => res.json(await session.records.respond(req.body))));
  app.post('/api/mount', safe(async (req, res) => res.json(await session.records.mount(req.body))));
  app.post('/api/energy', safe(async (req, res) => res.json(await session.records.energy(req.body))));
  app.post('/api/raid/team', safe(async (req, res) => res.json(await raidTeamAction(session.records, req.body))));
  app.post('/api/raid', safe(async (req, res) => res.json(await session.records.raid(req.body))));
  app.post('/api/pet', safe(async (req, res) => res.json(await session.records.pet(req.body))));
  app.post('/api/group', safe(async (req, res) => res.json(await session.records.group(req.body))));
  app.get('/api/skills', (req, res) => res.json(session.records.skills));
  app.post('/api/inbox', safe(async (req, res) => res.json(await daily.inbox())));
  app.post('/api/inbox/read', safe(async (req, res) => {
    res.json(await session.records.read(req.body.id, req.body.box));
  }));
  app.post('/api/world', safe(async (req, res) => res.json(await daily.world())));
  app.post('/api/world/detail', safe(async (req, res) => res.json(await daily.mapDetail(req.body.id))));
  app.post('/api/daily/maps', safe(async (req, res) => res.json(await daily.refreshMaps())));
  app.post('/api/daily/teleport', safe(async (req, res) => res.json(await daily.teleport(req.body.id))));
  app.post('/api/daily/cancel', safe(async (req, res) => {
    daily.cancel();
    res.json({ ok: true });
  }));
  app.get('/api/guild', (req, res) => res.json(guild.snapshot()));
  app.post('/api/guild/refresh', safe(async (req, res) => res.json(await guild.refresh())));
  app.get('/api/guild/export', safe(async (req, res) => {
    const buffer = await guild.workbook();
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''guild-members.xlsx`);
    res.send(Buffer.from(buffer));
  }));
  app.post('/api/batch/parse', safe(async (req, res) => res.json(parseRecipients(req.body.text))));
  app.post('/api/batch/check', safe(async (req, res) => res.json(batch.prepare(req.body))));
  app.post('/api/batch/start', safe(async (req, res) => res.json(batch.start(req.body))));
  app.post('/api/batch/stop', safe(async (req, res) => res.json(batch.stop())));
  app.get('/api/batch', (req, res) => res.json(batch.snapshot()));
  app.get('/api/orders', (req, res) => res.json(store.list()));
  app.post(
    '/api/orders/:id/acknowledge',
    safe(async (req, res) => {
      mail.acknowledge(req.params.id);
      res.json({ ok: true });
    }),
  );
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    clients.add(res);
    res.write('event: state\ndata: ' + JSON.stringify(session.snapshot()) + '\n\n');
    res.write('event: records\ndata: ' + JSON.stringify(session.records.data) + '\n\n');
    const lastId = Number(req.get('last-event-id') ?? req.query.after ?? 0);
    if (Number.isSafeInteger(lastId) && lastId >= 0)
      for (const log of session.logs.filter((l) => l.id > lastId))
        res.write(`id: ${log.id}\nevent: log\ndata: ${JSON.stringify(log)}\n\n`);
    req.on('close', () => clients.delete(res));
  });
  const broadcast = (event, value) => {
    const encoded = `${event === 'log' ? `id: ${value.id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;
    for (const client of clients) {
      if (client.writableLength > 512 * 1024) {
        client.end();
        clients.delete(client);
      } else client.write(encoded);
    }
  };
  let timer;
  session.on('state', () => {
    if (!timer)
      timer = setTimeout(() => {
        timer = null;
        broadcast('state', session.snapshot());
      }, 100);
  });
  session.on('log', (log) => broadcast('log', log));
  // 任务与活动文本较多，仅在数据变化时推送，登录时合并连续回包。
  let recordsTimer;
  session.on('records', () => {
    if (!recordsTimer && clients.size) {
      recordsTimer = setTimeout(() => {
        recordsTimer = null;
        broadcast('records', session.records.data);
      }, 100);
    }
  });
  const keepalive = setInterval(() => {
    for (const client of clients) client.write(': keepalive\n\n');
  }, 15000);
  keepalive.unref();
  app.use(
    '/assets/items',
    express.static(icons.directory, { index: false, immutable: true, maxAge: '30d' }),
  );
  // 入口 HTML 必须每次重验版本；否则浏览器会继续使用旧的打包脚本哈希。
  app.use(express.static(path.join(root, 'dist'), {
    setHeaders(res, filePath) {
      if (path.basename(filePath).toLowerCase() === 'index.html') {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      }
    },
  }));
  app.get('/', (req, res) =>
    res.status(503).type('text').send('请先运行 npm run build 构建网页。'),
  );
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: error.message });
  });
  const close = () => {
    clearTimeout(timer);
    clearTimeout(recordsTimer);
    clearInterval(keepalive);
    for (const client of clients) client.end();
    session.dispose();
    store.close();
  };
  return { app, session, store, close };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app, close } = createApplication();
  const port = Number(process.env.PORT || 3210);
  // 本版本是单机工作台，不开放公网管理入口。
  const server = app.listen(port, '127.0.0.1', () =>
    console.log(`云已启动：http://127.0.0.1:${port}`),
  );
  server.on('error', (error) => {
    console.error(`启动失败：${error.message}`);
    close();
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      close();
      server.close();
    });
}
