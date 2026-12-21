import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { matches, validateConfig, check, snapshot, sync, exportBranch, parity, refreshPatches, upsertMarker, validatePrUrl, type Config } from '../src/index.js';
import { git } from '../src/git.js';
const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) rmSync(dir,{recursive:true,force:true}); });
function temp() { const dir = mkdtempSync(join(tmpdir(),'airlock-test-')); temporary.push(dir); return dir; }
function write(root:string,path:string,content:string) { const file=join(root,path); mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,content); }
function read(root:string,path:string) { return readFileSync(join(root,path),'utf8'); }
function repo(root:string) { mkdirSync(root,{recursive:true}); git(root,['init','-b','main']); git(root,['config','user.name','Test']); git(root,['config','user.email','test@example.com']); }
function commit(root:string) { git(root,['add','-A']); git(root,['commit','-m','fixture']); return git(root,['rev-parse','HEAD']).trim(); }
function config(): Config { return {stagingRepo:'example/project-staging',publicRepo:'example/project',defaultPublicDir:'public/project',stagingOnly:['.staging/**','private/**'],publicOnly:['public-only.txt'],transforms:{replace:[{files:['shared.txt'],public:'public runner',staging:'private runner'}]},disclosure:{requiredPublicFiles:['shared.txt'],binaryExtensions:[],forbiddenPatterns:['TOP_SECRET'],publicOnlyForbiddenPatterns:['private runner']}}; }
const patch = 'diff --git a/shared.txt b/shared.txt\n--- a/shared.txt\n+++ b/shared.txt\n@@ -1,3 +1,4 @@\n private runner\n context\n+private setting\n end\n';
function fixture() {
  const root=temp(), staging=join(root,'staging'), publicDir=join(root,'public');
  repo(staging); repo(publicDir);
  write(publicDir,'shared.txt','public runner\ncontext\nend\n'); write(publicDir,'public-only.txt','public metadata\n');
  const base=commit(publicDir);
  write(staging,'shared.txt','private runner\ncontext\nprivate setting\nend\n');
  write(staging,'private/notes','TOP_SECRET'); write(staging,'.staging/config.json',JSON.stringify(config()));
  write(staging,'.staging/patches/01.patch',patch); write(staging,'.staging/upstream-rev',base+'\n'); commit(staging);
  return {root,staging,publicDir,base};
}
describe('configuration and patterns',()=>{
  it.each([['file.txt','file.txt',true],['dir/a/b','dir/**',true],['dir/a.ts','**/*.ts',true],['a.ts','**/*.ts',true],['dir/a','*',false],['a','*',true],['foo.txt','fooXtxt',false]])('matches %s against %s', (path,glob,result)=>expect(matches(path,glob)).toBe(result));
  it('rejects malformed fields and regexes',()=>{ const c=config(); expect(()=>validateConfig({...c,stagingOnly:'private'})).toThrow('stagingOnly'); expect(()=>validateConfig({...c,disclosure:{...c.disclosure,forbiddenPatterns:['[']}})).toThrow('regular expression'); });
});
describe('repository operations',()=>{
  it('round trips replacement and patch, exports public-only files and syncs staging-only files',()=>{
    const {root,staging,publicDir}=fixture();
    const target=join(root,'snapshot'); snapshot(target,staging);
    expect(read(target,'shared.txt')).toBe('public runner\ncontext\nend\n'); expect(existsSync(join(target,'private'))).toBe(false);
    expect(parity({stagingRoot:staging,publicDir})).toEqual([]);
    write(staging,'other.txt','exported\n'); commit(staging);
    exportBranch({source:staging,publicDir,branch:'feature',noFetch:true});
    expect(read(publicDir,'public-only.txt')).toBe('public metadata\n'); expect(read(publicDir,'other.txt')).toBe('exported\n');
    git(publicDir,['checkout','main']); git(publicDir,['merge','--ff-only','feature']);
    write(publicDir,'new.txt','new public file'); commit(publicDir);
    expect(()=>exportBranch({source:staging,publicDir,branch:'stale',noFetch:true})).toThrow('Stale upstream revision');
    expect(()=>sync({stagingRoot:staging,publicDir,noFetch:true,check:true})).toThrow('Sync required');
    sync({stagingRoot:staging,publicDir,noFetch:true});
    expect(read(staging,'private/notes')).toBe('TOP_SECRET'); expect(read(staging,'new.txt')).toBe('new public file');
    expect(read(staging,'shared.txt')).toContain('private runner\ncontext\nprivate setting');
    expect(read(staging,'.staging/upstream-rev').trim()).toBe(git(publicDir,['rev-parse','HEAD']).trim());
    expect(parity({stagingRoot:staging,publicDir})).toEqual([]);
    sync({stagingRoot:staging,publicDir,noFetch:true,check:true});
  });
  it('refreshes a patch whose context drifted',()=>{
    const {root,staging,publicDir}=fixture();
    write(publicDir,'shared.txt','public runner\nchanged context\nend\n'); commit(publicDir);
    write(staging,'shared.txt','private runner\nchanged context\nprivate setting\nend\n');
    expect(()=>snapshot(join(root,'before'),staging)).toThrow('patch');
    refreshPatches({stagingRoot:staging,publicDir});
    expect(read(staging,'.staging/patches/01.patch')).toContain('changed context');
    snapshot(join(root,'after'),staging); expect(read(join(root,'after'),'shared.txt')).toBe(read(publicDir,'shared.txt'));
  });
});
describe('disclosure',()=>{
  it('scans target-specific patterns, overrides, required files, private paths and custom checks',()=>{
    const root=temp(), c=config(); c.disclosure.fileSpecificPatterns={'lock.txt':[]}; c.disclosure.customChecks=[{name:'public command',command:'exit 1',targets:['public']}];
    write(root,'secret.txt','TOP_SECRET'); write(root,'lock.txt','TOP_SECRET'); write(root,'runner.txt','private runner'); write(root,'private/notes','TOP_SECRET');
    const staging=check({root,config:c,target:'staging',skipGit:true});
    expect(staging).toEqual(['Missing required file: shared.txt','secret.txt: forbidden pattern TOP_SECRET']);
    const pub=check({root,config:c,target:'public',skipGit:true});
    expect(pub).toContain('Staging-only path in public: private/notes'); expect(pub).toContain('runner.txt: forbidden pattern private runner'); expect(pub.some(v=>v.includes('Custom check public command'))).toBe(true); expect(pub.some(v=>v.includes('lock.txt'))).toBe(false);
  });
});
describe('tracking',()=>{
  it('updates a single marker while preserving surrounding body text',()=>{
    const url='https://github.com/example/project/pull/42';
    const first=upsertMarker('Description','exported',url); const updated=upsertMarker(first,'merged',url);
    expect(updated).toContain('Description'); expect(updated).toContain('Airlock merged'); expect(updated.match(/airlock:start/g)).toHaveLength(1); expect(upsertMarker(updated,'merged',url)).toBe(updated);
    expect(validatePrUrl(url,'example/project')).toBe(42); expect(()=>validatePrUrl(url,'example/other')).toThrow(); expect(()=>validatePrUrl('https://github.com.evil.test/example/project/pull/42')).toThrow();
  });
});
