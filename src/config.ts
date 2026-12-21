import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type Target = 'staging' | 'public';
export interface Replacement { files: string[]; public: string; staging: string; required?: boolean }
export interface Config {
  stagingRepo: string;
  publicRepo: string;
  defaultPublicDir: string;
  upstreamRevFile?: string;
  stagingOnly: string[];
  publicOnly: string[];
  changeset?: { dir?: string; requireFor: string[] };
  transforms: { replace?: Replacement[]; patchesDir?: string };
  disclosure: {
    requiredPublicFiles: string[];
    license?: { file: string; mustContain: string[] };
    binaryExtensions: string[];
    forbiddenPatterns: string[];
    publicOnlyForbiddenPatterns: string[];
    fileSpecificPatterns?: Record<string, string[]>;
    customChecks?: { name: string; command: string; targets?: Target[] }[];
  };
}

function fail(path: string, expected: string): never { throw new Error(`Invalid config ${path}: expected ${expected}`); }
function object(value: unknown, path: string, keys?: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'object');
  const result = value as Record<string, unknown>;
  for (const key of Object.keys(result)) if (keys && !keys.includes(key)) fail(`${path}.${key}`, 'known property');
  return result;
}
function string(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.length) fail(path, 'nonempty string');
  return value;
}
function pathString(value: unknown, path: string): string {
  const result = string(value, path);
  if (result.startsWith('/') || result.includes('\\') || result.split('/').some(part => part === '..' || part === '.git') || result === '.') fail(path, 'safe relative path');
  return result;
}
function array(value: unknown, path: string, validate: (v: unknown, p: string) => unknown): void {
  if (!Array.isArray(value)) fail(path, 'array');
  value.forEach((item, i) => validate(item, `${path}[${i}]`));
}
export function regex(pattern: string): RegExp {
  const literal = /^\/(.*)\/([a-z]*)$/s.exec(pattern);
  return literal ? new RegExp(literal[1]!, literal[2]) : new RegExp(pattern);
}
function pattern(value: unknown, path: string): void {
  try { regex(string(value, path)); } catch { fail(path, 'valid regular expression'); }
}
/** Validate every configured field before any repository mutation. */
export function validateConfig(value: unknown): Config {
  const c = object(value, '', ['stagingRepo','publicRepo','defaultPublicDir','upstreamRevFile','stagingOnly','publicOnly','transforms','disclosure','changeset']);
  for (const key of ['stagingRepo','publicRepo']) if (!/^[\w.-]+\/[\w.-]+$/.test(string(c[key], key))) fail(key, 'owner/repository');
  pathString(c.defaultPublicDir, 'defaultPublicDir');
  if (c.upstreamRevFile !== undefined) pathString(c.upstreamRevFile, 'upstreamRevFile');
  for (const key of ['stagingOnly','publicOnly']) array(c[key], key, pathString);
  if (c.changeset !== undefined) {
    const changeset = object(c.changeset, 'changeset', ['dir','requireFor']);
    if (changeset.dir !== undefined) pathString(changeset.dir, 'changeset.dir');
    if (!Array.isArray(changeset.requireFor) || !changeset.requireFor.length) fail('changeset.requireFor', 'nonempty array');
    array(changeset.requireFor, 'changeset.requireFor', pathString);
  }
  const t = object(c.transforms, 'transforms', ['replace','patchesDir']);
  if (t.patchesDir !== undefined) pathString(t.patchesDir, 'transforms.patchesDir');
  if (t.replace !== undefined) array(t.replace, 'transforms.replace', (value, p) => {
    const r = object(value, p, ['files','public','staging','required']);
    array(r.files, `${p}.files`, pathString);
    string(r.public, `${p}.public`); string(r.staging, `${p}.staging`);
    if (r.public === r.staging) fail(p, 'different replacement strings');
    if (r.required !== undefined && typeof r.required !== 'boolean') fail(`${p}.required`, 'boolean');
  });
  const d = object(c.disclosure, 'disclosure', ['requiredPublicFiles','license','binaryExtensions','forbiddenPatterns','publicOnlyForbiddenPatterns','fileSpecificPatterns','customChecks']);
  array(d.requiredPublicFiles, 'disclosure.requiredPublicFiles', pathString);
  array(d.binaryExtensions, 'disclosure.binaryExtensions', string);
  for (const key of ['forbiddenPatterns','publicOnlyForbiddenPatterns']) array(d[key], `disclosure.${key}`, pattern);
  if (d.license !== undefined) {
    const l = object(d.license, 'disclosure.license', ['file','mustContain']);
    pathString(l.file, 'license.file'); array(l.mustContain, 'license.mustContain', string);
  }
  if (d.fileSpecificPatterns !== undefined) for (const [key, patterns] of Object.entries(object(d.fileSpecificPatterns, 'disclosure.fileSpecificPatterns'))) {
    pathString(key, 'fileSpecificPatterns key'); array(patterns, `fileSpecificPatterns.${key}`, pattern);
  }
  if (d.customChecks !== undefined) array(d.customChecks, 'disclosure.customChecks', (value, p) => {
    const check = object(value, p, ['name','command','targets']);
    string(check.name, `${p}.name`); string(check.command, `${p}.command`);
    if (check.targets !== undefined) array(check.targets, `${p}.targets`, (v, k) => { if (v !== 'staging' && v !== 'public') fail(k, 'staging or public'); });
  });
  return value as Config;
}
export function loadConfig(root: string, file = '.staging/config.json'): Config {
  return validateConfig(JSON.parse(readFileSync(resolve(root, file), 'utf8')));
}
/** Match repository-relative paths with slash-aware stars and recursive double stars. */
export function matches(path: string, glob: string): boolean {
  const expression = glob.split(/(\*\*\/|\*\*|\*)/).map(part => {
    if (part === '**/') return '(?:.*/)?';
    if (part === '**') return '.*';
    if (part === '*') return '[^/]*';
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp(`^${expression}$`).test(path);
}
export function anyMatch(path: string, patterns: string[]): boolean { return patterns.some(glob => matches(path, glob)); }
