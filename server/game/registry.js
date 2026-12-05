import http from 'node:http';
import https from 'node:https';

/** 用标准库读取官方 HTTP 配置，避免引入请求框架和代理环境差异。 */
export function download(url, redirects = 3) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const request = (parsed.protocol === 'https:' ? https : http).get(
      parsed,
      { timeout: 12000 },
      (response) => {
        if (
          response.statusCode >= 300 &&
          response.statusCode < 400 &&
          response.headers.location &&
          redirects
        ) {
          response.resume();
          resolve(download(new URL(response.headers.location, parsed), redirects - 1));
          return;
        }
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`官方配置请求失败：HTTP ${response.statusCode}`));
          return;
        }
        const parts = [];
        let size = 0;
        response.on('data', (b) => {
          size += b.length;
          if (size > 2 * 1024 * 1024) response.destroy(new Error('官方配置过大'));
          else parts.push(b);
        });
        response.on('end', () => resolve(Buffer.concat(parts)));
        response.on('error', reject);
      },
    );
    request.on('timeout', () => request.destroy(new Error('官方配置请求超时')));
    request.on('error', reject);
  });
}

export function parseCatalog(buffer) {
  const text =
    buffer[0] === 255 && buffer[1] === 254
      ? buffer.toString('utf16le').replace(/^\uFEFF/, '')
      : buffer.toString('utf8');
  const sections = new Map();
  let section;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.trim().match(/^\[([^\]]+)\]$/);
    if (heading) {
      section = sections.get(heading[1]) ?? {};
      sections.set(heading[1], section);
    } else if (section && line.includes('=')) {
      const at = line.indexOf('=');
      section[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
    // 官方列表存在单独的 title 行；没有等号的行按空注释处理。
  }
  return [...sections]
    .filter(([, value]) => value.config && value.name)
    .map(([id, value]) => {
      const url = new URL(value.config);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.endsWith('.t.imop.com'))
        return null;
      const code = url.hostname.split('.')[0];
      return { id, code, name: value.name, state: value.state, configUrl: url.href };
    })
    .filter(Boolean);
}

export function parseConfig(buffer) {
  const xml = buffer.toString('utf8');
  const tag = (name) => xml.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`))?.[1] ?? '';
  const ip = tag('server_ip');
  const ports = tag('server_port');
  if (!ip || !/^[\d,]+$/.test(ports)) throw new Error('大区配置缺少有效登录地址');
  return { ip, ports, operation: Number(tag('operation_com')) || 0, version: tag('version') };
}

export class Registry {
  servers = [];
  loadedAt = 0;
  async catalog(refresh = false) {
    if (!refresh && this.servers.length && Date.now() - this.loadedAt < 3600000)
      return this.servers;
    this.servers = parseCatalog(await download('http://patch.ts.imop.com/serverlist.ini'));
    this.loadedAt = Date.now();
    return this.servers;
  }
  async config(code) {
    const servers = await this.catalog();
    const server = servers.find((s) => s.code.toLowerCase() === code.toLowerCase());
    if (!server) throw new Error('请选择官方列表中的大区');
    return { ...(await this.readConfig(server.configUrl)), server };
  }
  async readConfig(url) {
    return parseConfig(await download(url));
  }
}
