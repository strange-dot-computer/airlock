import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { type Config, type Target, anyMatch, regex } from './config.js';
import { files, regularFile, run } from './git.js';

export interface CheckOptions { root: string; config: Config; target: Target; skipGit?: boolean }
/** Collect disclosure violations, including custom command failures. */
export function check({ root, config, target, skipGit }: CheckOptions): string[] {
  const violations: string[] = [];
  const d = config.disclosure;
  const paths = files(root, !skipGit);
  for (const path of d.requiredPublicFiles) if (!paths.includes(path)) violations.push(`Missing required file: ${path}`);
  if (d.license) {
    try {
      const content = readFileSync(regularFile(root,d.license.file),'utf8');
      for (const phrase of d.license.mustContain) if (!content.includes(phrase)) violations.push(`License ${d.license.file} missing ${phrase}`);
    } catch { violations.push(`Missing or invalid license: ${d.license.file}`); }
  }
  for (const path of paths) {
    if (target === 'public' && anyMatch(path,config.stagingOnly)) violations.push(`Staging-only path in public: ${path}`);
    if (target === 'staging' && anyMatch(path,config.stagingOnly)) continue;
    try {
      const file = regularFile(root,path);
      if (d.binaryExtensions.includes(extname(path)) || d.binaryExtensions.includes(extname(path).slice(1))) continue;
      const content = readFileSync(file,'utf8');
      const override = Object.entries(d.fileSpecificPatterns ?? {}).find(([glob]) => anyMatch(path,[glob]))?.[1];
      const patterns = [...(override ?? d.forbiddenPatterns), ...(target === 'public' ? d.publicOnlyForbiddenPatterns : [])];
      for (const pattern of patterns) if (regex(pattern).test(content)) violations.push(`${path}: forbidden pattern ${pattern}`);
    } catch (error) { violations.push(`${path}: ${String(error)}`); }
  }
  for (const custom of d.customChecks ?? []) {
    if (custom.targets && !custom.targets.includes(target)) continue;
    try { run('sh',['-c',custom.command],root); } catch (error) { violations.push(`Custom check ${custom.name}: ${String(error)}`); }
  }
  return violations;
}
export function assertDisclosure(options: CheckOptions): void {
  const violations = check(options);
  if (violations.length) throw new Error(`Disclosure check failed:\n${violations.join('\n')}`);
}
