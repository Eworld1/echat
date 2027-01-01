import fs from 'node:fs';
import path from 'node:path';

/**
 * Echat Chat > Settings > About Echat > Open-source licences: every open-source package that is really inside
 * the app (read from the finished build, so the list is always current), with its version and licence.
 */
/** @returns {import('vite').Plugin} */
export const openSourceLicences = () => ({
  name: 'echat-licences',
  apply: 'build',
  generateBundle(_options, bundle) {
    const roots = new Set();
    for (const file of Object.values(bundle)) {
      if (file.type !== 'chunk') continue;
      for (const id of Object.keys(file.modules)) {
        const clean = id.replace(/^\0/, '').split('?')[0];
        const match = clean.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/);
        if (match) roots.add(match[1]);
      }
    }
    const seen = new Set();
    /** @type {{ name: string; version: string; license: string; url: string }[]} */
    const list = [];
    for (const root of roots) {
      try {
        const info = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        if (!info.name || seen.has(`${info.name}@${info.version}`)) continue;
        seen.add(`${info.name}@${info.version}`);
        const repo = typeof info.repository === 'string' ? info.repository : info.repository?.url || '';
        const url = String(info.homepage || repo || `https://www.npmjs.com/package/${info.name}`).replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://');
        list.push({ name: info.name, version: String(info.version || ''), license: String(typeof info.license === 'string' ? info.license : info.license?.type || 'See the package'), url: /^https?:\/\//.test(url) ? url : `https://www.npmjs.com/package/${info.name}` });
      } catch { /* a folder without package.json: skip */ }
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    this.emitFile({ type: 'asset', fileName: 'licences.json', source: JSON.stringify({ packages: list }) });
  },
});
