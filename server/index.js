import express from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Registry } from './game/registry.js';
import { GameSession } from './game/session.js';
import { MailService } from './game/mail.js';
import { Store } from './store.js';
import { Icons } from './icons.js';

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
    '/api/item/detail',
    safe(async (req, res) => res.json(await session.queryItemDetail(req.body.index))),
  );
  app.post(
    '/api/login',
    safe(async (req, res) => {
      await session.login(req.body);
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
      if (session.busy) throw new Error('邮寄进行中，请等待结果后退出');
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
  const keepalive = setInterval(() => {
    for (const client of clients) client.write(': keepalive\n\n');
  }, 15000);
  keepalive.unref();
  app.use(
    '/assets/items',
    express.static(icons.directory, { index: false, immutable: true, maxAge: '30d' }),
  );
  app.use(express.static(path.join(root, 'dist')));
  app.get('/', (req, res) =>
    res.status(503).type('text').send('请先运行 npm run build 构建网页。'),
  );
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: error.message });
  });
  const close = () => {
    clearTimeout(timer);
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
    console.log(`天书云已启动：http://127.0.0.1:${port}`),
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
