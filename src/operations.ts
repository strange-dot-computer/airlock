import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { type Config, loadConfig, anyMatch, regex } from './config.js';
import { assertDisclosure } from './disclosure.js';
import { clean, commonRoot, copy, files, git, gitRoot, publicBase, revision, temporary, run } from './git.js';
import { patchFiles, replace, transform } from './transforms.js';

interface Roots { stagingRoot?: string; publicDir?: string }
export interface SyncOptions extends Roots { noFetch?: boolean; noCommit?: boolean; allowNonMain?: boolean; check?: boolean; prMap?: ReadonlyMap<number, number> }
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
function differences(projected: string, destination: string, config: Config, destinationIsGit = true): string[] {
  const expected = files(projected,false).filter(p => shared(p,config));
  const actual = files(destination,destinationIsGit).filter(p => shared(p,config));
  return [...new Set([...expected,...actual])].filter(p => !sameFile(join(projected,p),join(destination,p))).sort();
}
function install(projected: string, destination: string, config: Config): void {
  const expected = new Set(files(projected,false));
  for (const path of files(destination).filter(p => shared(p,config))) if (!expected.has(path)) rmSync(join(destination,path));
  for (const path of expected) copy(projected,destination,path);
}
function commit(root: string, message: string, env?: NodeJS.ProcessEnv): void {
  git(root,['add','-A']);
  if (git(root,['diff','--cached','--name-only']).trim()) git(root,['commit','-m',message], [0], env);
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
const barePr = /(?<![A-Za-z0-9_.\-/&=])#([1-9]\d*)(?![\w.])/g;
function rewriteReferences(message: string, publicRepo: string, prMap?: ReadonlyMap<number, number>): string {
  return message.replace(barePr, (_, digits: string) => prMap?.has(Number(digits)) ? `#${prMap.get(Number(digits))}` : `${publicRepo}#${digits}`);
}
export function rewriteCommitMessage(message: string, publicRepo: string, publicSha: string, prMap?: ReadonlyMap<number, number>): string {
  const text = rewriteReferences(message,publicRepo,prMap).replace(/\n+$/, '');
  const separator = /^[A-Za-z][A-Za-z0-9-]*: /.test(text.split('\n').at(-1) ?? '') ? '\n' : '\n\n';
  return `${text}${separator}Airlock-Public-Commit: ${publicSha}`;
}
function resolveStagingPrMap(staging: string, config: Config): Map<number, number> {
  const map = new Map<number, number>();
  try {
    const prs = JSON.parse(run('gh',['pr','list','--repo',config.stagingRepo,'--state','all','--limit','200','--json','number,body'],staging)) as {number:number; body:string | null}[];
    const escaped = config.publicRepo.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const pattern = new RegExp(`<!-- airlock:start -->\\s*Airlock (?:exported|merged): https://github\\.com/${escaped}/pull/([1-9]\\d*)/?\\s*<!-- airlock:end -->`, 'i');
    for (const pr of prs) { const match = pattern.exec(pr.body ?? ''); if (match && !map.has(Number(match[1]))) map.set(Number(match[1]),pr.number); }
  } catch { return new Map(); }
  return map;
}
export function sync(options: SyncOptions = {}): void {
  const {staging,config,publicDir} = roots(options);
  if (!options.allowNonMain && git(staging,['branch','--show-current']).trim() !== 'main') throw new Error('Sync requires staging main (or --allow-non-main)');
  clean(staging); clean(publicDir);
  const base = publicBase(publicDir,options.noFetch), marker = revPath(staging,config);
  const prevBase = existsSync(marker) ? readFileSync(marker,'utf8').trim() : '';
  temporary(dir => {
    const checkout = checkoutBase(publicDir,dir,base);
    const projection = (sha: string, name: string) => {
      git(checkout,['checkout','--detach','--force',sha]); git(checkout,['clean','-fd']);
      const projected = join(dir,name); mkdirSync(projected);
      project(checkout,projected,staging,config,'staging');
      assertDisclosure({root:projected,config,target:'staging',skipGit:true});
      return projected;
    };
    const writeMarker = (sha: string) => { mkdirSync(dirname(marker),{recursive:true}); writeFileSync(marker,`${sha}\n`); };
    if (options.check || options.noCommit) {
      const projected = join(dir,'projection'); mkdirSync(projected);
      project(checkout,projected,staging,config,'staging');
      if (options.check) {
        const changes = differences(projected,staging,config);
        if (prevBase !== base || changes.length) throw new Error(`Sync required: ${[...(prevBase !== base ? ['upstream revision'] : []),...changes].join(', ')}`);
        return;
      }
      assertDisclosure({root:projected,config,target:'staging',skipGit:true});
      install(projected,staging,config); writeMarker(base); return;
    }
    let ancestor = false;
    if (prevBase && prevBase !== base) {
      try { git(publicDir,['merge-base','--is-ancestor',prevBase,base]); ancestor = true; } catch { /* snapshot for unrelated or invalid revisions */ }
    }
    if (!ancestor) { const projected = projection(base,'projection'); install(projected,staging,config); writeMarker(base); commit(staging,`Sync public ${base.slice(0,12)}`); return; }
    const commits = git(publicDir,['rev-list','--first-parent','--reverse',`${prevBase}..${base}`]).trim().split('\n').filter(Boolean);
    if (!commits.length || git(publicDir,['rev-parse','--verify',`${commits[0]}^1`],[0,128]).trim() !== prevBase) {
      const projected = projection(base,'projection'); install(projected,staging,config); writeMarker(base); commit(staging,`Sync public ${base.slice(0,12)}`); return;
    }
    const messages = commits.map(sha => git(publicDir,['log','-1','--format=%B',sha]));
    const prMap = options.prMap ?? (!options.noFetch && messages.some(message => { barePr.lastIndex = 0; return barePr.test(message); }) ? resolveStagingPrMap(staging,config) : undefined);
    const summary = (indices: number[]) => indices.map(i => `- ${messages[i]!.split('\n')[0]!}`).join('\n');
    const projections: string[] = []; let fallback = false;
    for (let i = 0; i < commits.length; i++) {
      try { projections.push(projection(commits[i]!,`proj-${i}`)); }
      catch (error) { if (i === commits.length - 1) throw error; fallback = true; break; }
    }
    if (fallback) {
      const projected = projection(base,'final'); install(projected,staging,config); writeMarker(base);
      commit(staging,rewriteCommitMessage(`Sync public ${base.slice(0,12)}\n\n${summary(commits.map((_,i)=>i))}`,config.publicRepo,base,prMap)); return;
    }
    let currentTree = staging; let pending: number[] = [];
    for (let i = 0; i < commits.length; i++) {
      const sha = commits[i]!, projected = projections[i]!;
      if (!differences(projected,currentTree,config,currentTree === staging).length) { pending.push(i); continue; }
      install(projected,staging,config); writeMarker(sha);
      const [name,email,date] = git(publicDir,['log','-1','--format=%an%x00%ae%x00%aI',sha]).trim().split('\0');
      commit(staging,rewriteCommitMessage(messages[i]!,config.publicRepo,sha,prMap),{GIT_AUTHOR_NAME:name,GIT_AUTHOR_EMAIL:email,GIT_AUTHOR_DATE:date});
      pending = []; currentTree = projected;
    }
    if (readFileSync(marker,'utf8').trim() !== base) {
      writeMarker(base); commit(staging,rewriteCommitMessage(`Sync public ${base.slice(0,12)}\n\n${summary(pending)}`,config.publicRepo,base,prMap));
    }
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
