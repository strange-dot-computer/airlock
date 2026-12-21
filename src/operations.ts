import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { type Config, loadConfig, anyMatch, regex } from './config.js';
import { assertDisclosure } from './disclosure.js';
import { clean, commonRoot, copy, files, git, gitRoot, publicBase, revision, temporary, run } from './git.js';
import { patchFiles, replace, transform } from './transforms.js';

interface Roots { stagingRoot?: string; publicDir?: string }
interface SyncOptions extends Roots { noFetch?: boolean; noCommit?: boolean; allowNonMain?: boolean; check?: boolean }
export interface ExportOptions { source?: string; publicDir?: string; branch: string; message?: string; noFetch?: boolean; resetBranch?: boolean; forceStaleBase?: boolean; noChangeset?: boolean; publicPr?: string; stagingPr?: number }
function roots(options: Roots) {
  const staging = gitRoot(resolve(options.stagingRoot ?? process.cwd()));
  const config = loadConfig(staging);
  const publicDir = resolve(options.publicDir ?? join(commonRoot(staging),config.defaultPublicDir));
  if (publicDir === staging) throw new Error('Public and staging directories must differ');
  return { staging, config, publicDir };
}
function shared(path: string, config: Config): boolean {
  return !anyMatch(path,[...config.stagingOnly,...config.publicOnly,config.upstreamRevFile ?? '.staging/upstream-rev',config.transforms.patchesDir ?? '.staging/patches', '.staging/**']);
}
function project(source: string, destination: string, staging: string, config: Config, target: 'public' | 'staging'): void {
  for (const path of files(source)) if (shared(path,config)) copy(source,destination,path);
  transform(destination,staging,config,target);
}
function sameFile(a: string,b: string): boolean {
  return existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b)) && (statSync(a).mode & 0o111) === (statSync(b).mode & 0o111);
}
function differences(projected: string, destination: string, config: Config): string[] {
  const expected = files(projected,false).filter(p => shared(p,config));
  const actual = files(destination).filter(p => shared(p,config));
  return [...new Set([...expected,...actual])].filter(p => !sameFile(join(projected,p),join(destination,p))).sort();
}
function install(projected: string, destination: string, config: Config): void {
  const expected = new Set(files(projected,false));
  for (const path of files(destination).filter(p => shared(p,config))) if (!expected.has(path)) rmSync(join(destination,path));
  for (const path of expected) copy(projected,destination,path);
}
function commit(root: string, message: string): void {
  git(root,['add','-A']);
  if (git(root,['diff','--cached','--name-only']).trim()) git(root,['commit','-m',message]);
}
// Materialize the chosen commit without changing the user's public checkout.
function checkoutBase(publicDir: string, dir: string, base: string): string {
  const checkout = join(dir,'base');
  git(dir,['clone','--local','--no-checkout','--',publicDir,checkout]);
  git(checkout,['checkout','--detach',base]);
  return checkout;
}
function revPath(staging: string, config: Config): string { return join(staging,config.upstreamRevFile ?? '.staging/upstream-rev'); }
export function snapshot(targetDir: string, source = process.cwd()): void {
  const staging = gitRoot(resolve(source));
  const config = loadConfig(staging);
  const target = resolve(targetDir);
  if (existsSync(target)) throw new Error(`Snapshot target already exists: ${target}`);
  temporary(dir => {
    project(staging,dir,staging,config,'public');
    assertDisclosure({root:dir,config,target:'public',skipGit:true});
    mkdirSync(target,{recursive:true});
    for (const path of files(dir,false)) copy(dir,target,path);
  });
}
export function parity(options: Roots = {}): string[] {
  const {staging,config,publicDir} = roots(options);
  return temporary(dir => {
    project(staging,dir,staging,config,'public');
    return differences(dir,publicDir,config);
  });
}
export function sync(options: SyncOptions = {}): void {
  const {staging,config,publicDir} = roots(options);
  if (!options.allowNonMain && git(staging,['branch','--show-current']).trim() !== 'main') throw new Error('Sync requires staging main (or --allow-non-main)');
  clean(staging); clean(publicDir);
  const base = publicBase(publicDir,options.noFetch);
  temporary(dir => {
    const projected = join(dir,'projection'); mkdirSync(projected);
    const checkout = checkoutBase(publicDir,dir,base);
    project(checkout,projected,staging,config,'staging');
    const marker = revPath(staging,config);
    const stale = !existsSync(marker) || readFileSync(marker,'utf8').trim() !== base;
    if (options.check) {
      const changes = differences(projected,staging,config);
      if (stale || changes.length) throw new Error(`Sync required: ${[...(stale ? ['upstream revision'] : []),...changes].join(', ')}`);
      return;
    }
    // Check the prospective shared tree before modifying staging.
    assertDisclosure({root:projected,config,target:'staging',skipGit:true});
    install(projected,staging,config);
    mkdirSync(dirname(marker),{recursive:true}); writeFileSync(marker,`${base}\n`);
    if (!options.noCommit) commit(staging,`Sync public ${base.slice(0,12)}`);
  });
}
export function exportBranch(options: ExportOptions): void {
  const {staging,config,publicDir} = roots({stagingRoot:options.source,publicDir:options.publicDir});
  if (options.branch === 'main' || options.branch.startsWith('-')) throw new Error('Export requires a non-main branch');
  git(publicDir,['check-ref-format','--branch',options.branch]);
  if (options.publicPr) validatePrUrl(options.publicPr,config.publicRepo);
  if (options.stagingPr !== undefined && (!Number.isSafeInteger(options.stagingPr) || options.stagingPr <= 0)) throw new Error('Invalid staging PR number');
  clean(publicDir);
  const base = publicBase(publicDir,options.noFetch);
  const marker = revPath(staging,config);
  if (!options.forceStaleBase && (!existsSync(marker) || readFileSync(marker,'utf8').trim() !== base)) throw new Error('Stale upstream revision: sync first or use --force-stale-base');
  const existing = git(publicDir,['branch','--list',options.branch]).trim();
  if (existing && !options.resetBranch) throw new Error(`Export branch already exists: ${options.branch}`);
  const message = options.message !== undefined
    ? options.message.trim()
    : (git(staging,['rev-parse','--verify','--quiet','HEAD'],[0,1]).trim() ? git(staging,['log','-1','--format=%s']).trim() : '') || `Update ${options.branch}`;
  if (!message) throw new Error('Export commit message must not be empty');
  for (const pattern of [...config.disclosure.forbiddenPatterns, ...(config.disclosure.publicOnlyForbiddenPatterns ?? [])]) {
    if (regex(pattern).test(message)) throw new Error(`Disclosure check failed:\nCommit message: forbidden pattern ${pattern}`);
  }
  temporary(dir => {
    const projected = join(dir,'projection'); mkdirSync(projected);
    project(staging,projected,staging,config,'public');
    const checkout = checkoutBase(publicDir,dir,base);
    for (const path of files(checkout)) if (anyMatch(path,config.publicOnly)) copy(checkout,projected,path);
    assertDisclosure({root:projected,config,target:'public',skipGit:true});
    if (config.changeset && !options.noChangeset) {
      const changed = differences(projected,checkout,config);
      const matched = changed.filter(p => anyMatch(p,config.changeset!.requireFor));
      if (matched.length) {
        const changesetDir = config.changeset.dir ?? '.changeset';
        const prefix = changesetDir + '/';
        const hasChangeset = changed.some(path => {
          const name = path.slice(prefix.length);
          return path.startsWith(prefix) && !name.includes('/') && name.endsWith('.md')
            && name.toLowerCase() !== 'readme.md' && existsSync(join(projected,path));
        });
        if (!hasChangeset) {
          const summary = matched.slice(0,5).join(', ') + (matched.length > 5 ? ` (+${matched.length - 5} more)` : '');
          throw new Error(`Changeset required for ${summary}. Add a changeset in staging (${changesetDir}/*.md) or pass --no-changeset.`);
        }
      }
    }
    git(publicDir,['checkout',options.resetBranch ? '-B' : '-b',options.branch,base]);
    install(projected,publicDir,config);
    commit(publicDir,message);
  });
  if (options.publicPr) track('exported',{publicPr:options.publicPr,stagingPr:options.stagingPr,source:staging});
}
/** Refresh each patch against the public baseline, retaining its file ownership. */
export function refreshPatches(options: Roots = {}): void {
  const {staging,config,publicDir} = roots(options);
  const patches = patchFiles(staging,config);
  const owners = new Set<string>();
  const refreshed = new Map<string,string>();
  temporary(dir => {
    const baseline = join(dir,'baseline'); mkdirSync(baseline);
    for (const path of files(publicDir)) if (shared(path,config)) copy(publicDir,baseline,path);
    replace(baseline,config,'staging');
    for (const patch of patches) {
      const stats = git(publicDir,['apply','--numstat','-z',patch]).split('\0').filter(Boolean);
      const targets = stats.map(row => row.split('\t').slice(2).join('\t'));
      let output = '';
      for (const path of targets) {
        if (!path || !shared(path,config) || path.split('/').includes('..') || path.startsWith('/')) throw new Error(`Unsupported patch path: ${path}`);
        if (owners.has(path)) throw new Error(`Cannot refresh overlapping patch target: ${path}`);
        owners.add(path);
        const a = join('baseline',path), b = join('current',path);
        if (existsSync(join(staging,path))) copy(staging,join(dir,'current'),path);
        const old = existsSync(join(dir,a)) ? a : '/dev/null';
        const next = existsSync(join(dir,b)) ? b : '/dev/null';
        if (old === '/dev/null' && next === '/dev/null') continue;
        const diff = git(dir,['diff','--no-index','--binary','--no-ext-diff','--',old,next],[0,1]);
        output += diff.split('\n').map(line => {
          if (/^(diff --git |--- |\+\+\+ )/.test(line)) return line.replaceAll('a/baseline/','a/').replaceAll('b/current/','b/').replaceAll('a/current/','a/').replaceAll('b/baseline/','b/');
          return line;
        }).join('\n');
      }
      if (!output) throw new Error(`Patch has no remaining changes: ${patch}`);
      refreshed.set(patch,output);
    }
  });
  for (const [patch,content] of refreshed) writeFileSync(patch,content);
}
export function validatePrUrl(url: string, repo?: string): number {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/.exec(url);
  if (!match || (repo && match[1]!.toLowerCase() !== repo.toLowerCase()) || !Number.isSafeInteger(Number(match[2]))) throw new Error(`Invalid public PR URL: ${url}`);
  return Number(match[2]);
}
export function upsertMarker(body: string, state: 'exported' | 'merged', publicPr: string): string {
  validatePrUrl(publicPr);
  const marker = `<!-- airlock:start -->\nAirlock ${state}: ${publicPr}\n<!-- airlock:end -->`;
  const pattern = /<!-- airlock:start -->[\s\S]*?<!-- airlock:end -->/;
  return pattern.test(body) ? body.replace(pattern,marker) : `${body.trimEnd()}${body.trim() ? '\n\n' : ''}${marker}\n`;
}
export function track(state: 'exported' | 'merged', options: {publicPr:string; stagingPr?:number; source?:string; noClose?:boolean}): void {
  const root = gitRoot(resolve(options.source ?? process.cwd()));
  const config = loadConfig(root);
  validatePrUrl(options.publicPr,config.publicRepo);
  const pr = options.stagingPr ?? Number(run('gh',['pr','view','--json','number','--jq','.number'],root).trim());
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error('Invalid staging PR number');
  const args = ['--repo',config.stagingRepo];
  const body = JSON.parse(run('gh',['pr','view',String(pr),...args,'--json','body'],root)).body as string;
  run('gh',['pr','edit',String(pr),...args,'--body-file','-'],root,[0],upsertMarker(body,state,options.publicPr));
  if (state === 'merged' && !options.noClose) run('gh',['pr','close',String(pr),...args],root);
}
