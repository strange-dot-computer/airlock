import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, mkdirSync, copyFileSync, chmodSync, rmSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

export function run(command: string, args: string[], cwd: string, allowed = [0], input?: string, env?: NodeJS.ProcessEnv): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, input, env: env ? { ...process.env, ...env } : process.env });
  if (result.error) throw result.error;
  if (!allowed.includes(result.status ?? -1)) throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`.trim());
  return result.stdout;
}
export const git = (root: string, args: string[], allowed = [0], env?: NodeJS.ProcessEnv) => run('git', args, root, allowed, undefined, env);
export const gitRoot = (root: string) => git(root, ['rev-parse', '--show-toplevel']).trim();
export const revision = (root: string, ref = 'HEAD') => git(root, ['rev-parse', '--verify', ref]).trim();
export function files(root: string, useGit = true): string[] {
  if (useGit) return [...new Set(git(root, ['ls-files','-z','--cached','--others','--exclude-standard']).split('\0').filter(Boolean))].filter(p => existsSync(join(root,p)) || isLink(join(root,p))).sort();
  function visit(dir: string, prefix = ''): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      if (entry.name === '.git') return [];
      const path = prefix + entry.name;
      return entry.isDirectory() ? visit(join(dir,entry.name), `${path}/`) : [path];
    });
  }
  return visit(root).sort();
}
function isLink(path: string): boolean { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } }
export function regularFile(root: string, path: string): string {
  let current = root;
  for (const part of path.split('/')) {
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error(`Symbolic link is unsupported: ${path}`);
  }
  if (!lstatSync(current).isFile()) throw new Error(`Expected regular file: ${path}`);
  return current;
}
export function copy(root: string, target: string, path: string): void {
  const source = regularFile(root,path);
  const destination = join(target,path);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source,destination);
  chmodSync(destination,lstatSync(source).mode & 0o777);
}
export function temporary<T>(action: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(),'airlock-'));
  try { return action(dir); } finally { rmSync(dir,{ recursive: true, force: true }); }
}
export function commonRoot(root: string): string { return dirname(resolve(root, git(root,['rev-parse','--git-common-dir']).trim())); }
export function clean(root: string): void {
  if (git(root,['status','--porcelain','--untracked-files=all']).trim()) throw new Error(`Working tree is dirty: ${root}`);
}
export function publicBase(root: string, noFetch = false): string {
  const remotes = git(root,['remote']).trim().split('\n');
  if (remotes.includes('origin')) {
    if (!noFetch) git(root,['fetch','origin','main']);
    return revision(root,'refs/remotes/origin/main');
  }
  return revision(root,'refs/heads/main');
}
