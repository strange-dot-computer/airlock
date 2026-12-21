import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Config, type Target, anyMatch } from './config.js';
import { files, git, regularFile } from './git.js';

export function patchFiles(root: string, config: Config): string[] {
  const dir = resolve(root,config.transforms.patchesDir ?? '.staging/patches');
  return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.patch')).sort().map(name => join(dir,name)) : [];
}
export function replace(root: string, config: Config, target: Target, paths = files(root,false)): void {
  const rules = config.transforms.replace ?? [];
  for (const rule of target === 'public' ? [...rules].reverse() : rules) {
    const selected = paths.filter(path => anyMatch(path,rule.files));
    if (!selected.length && rule.required !== false) throw new Error(`Required replacement has no matching files: ${rule.files.join(', ')}`);
    const from = target === 'public' ? rule.staging : rule.public;
    const to = rule[target];
    for (const path of selected) {
      const file = regularFile(root,path);
      const content = readFileSync(file,'utf8');
      if (!content.includes(from)) {
        if (rule.required !== false) throw new Error(`Required replacement missing in ${path}: ${from}`);
        continue;
      }
      const updated = content.replaceAll(from,to);
      if (updated.replaceAll(to,from) !== content) throw new Error(`Ambiguous replacement in ${path}: inverse would change unrelated text`);
      writeFileSync(file,updated);
    }
  }
}
/** Apply inverse transforms in the opposite order to preserve patch context. */
export function transform(root: string, configRoot: string, config: Config, target: Target): void {
  const patches = patchFiles(configRoot,config);
  if (target === 'staging') replace(root,config,target);
  for (const patch of target === 'public' ? patches.reverse() : patches) {
    git(root,['apply',...(target === 'public' ? ['-R'] : []),patch]);
  }
  if (target === 'public') replace(root,config,target);
}
