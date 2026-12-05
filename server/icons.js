import { readFileSync } from 'node:fs';
import path from 'node:path';
import { iconKey } from './game/item-display.js';

/** 图标已转换并随部署目录携带，请求期间无需 Flash 或额外进程。 */
export class Icons {
  constructor(directory) {
    this.directory = directory;
    try {
      this.manifest = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    } catch {
      this.manifest = {};
    }
  }
  url(image) {
    const key = iconKey(image);
    return key && this.manifest[key]
      ? `/assets/items/${encodeURIComponent(this.manifest[key])}`
      : null;
  }
}
