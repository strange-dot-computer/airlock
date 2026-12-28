import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { matches, validateConfig, init, check, snapshot, sync, exportBranch, parity, refreshPatches, rewriteCommitMessage, upsertMarker, validatePrUrl, type Config } from '../src/index.js';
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
    expect(git(publicDir,['log','-1','--format=%s']).trim()).toBe('fixture');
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
  it('replays projected commits, folds public-only changes and preserves authors',()=>{
    const {staging,publicDir}=fixture();
    write(publicDir,'a.txt','a'); git(publicDir,['add','-A']); git(publicDir,['commit','--author','Alice <alice@example.com>','-m','First #12 and #34 other/repo#9']);
    const first=git(publicDir,['rev-parse','HEAD']).trim();
    write(publicDir,'public-only.txt','middle'); git(publicDir,['add','-A']); git(publicDir,['commit','-m','Middle']);
    write(publicDir,'b.txt','b'); git(publicDir,['add','-A']); git(publicDir,['commit','-m','Second']);
    write(publicDir,'public-only.txt','last'); git(publicDir,['add','-A']); git(publicDir,['commit','-m','Trailing #12']);
    const last=git(publicDir,['rev-parse','HEAD']).trim();
    sync({stagingRoot:staging,publicDir,noFetch:true,prMap:new Map([[12,99]])});
    const log=git(staging,['log','-3','--format=%B%x00%an <%ae>']);
    expect(log).toContain('First #99 and example/project#34 other/repo#9');
    expect(log).toContain(`Airlock-Public-Commit: ${first}`); expect(log).toContain('Alice <alice@example.com>');
    expect(log).toContain(`Sync public ${last.slice(0,12)}`); expect(log).toContain('- Trailing #99');
    expect(read(staging,'.staging/upstream-rev').trim()).toBe(last);
  });
  it('falls back for an invalid intermediate projection and rejects an invalid final projection',()=>{
    const {staging,publicDir}=fixture();
    write(publicDir,'shared.txt','broken'); git(publicDir,['add','-A']); git(publicDir,['commit','-m','Broken #12']);
    write(publicDir,'shared.txt','public runner\ncontext\nend\n'); write(publicDir,'new.txt','ok'); git(publicDir,['add','-A']); git(publicDir,['commit','-m','Fixed']);
    const base=git(publicDir,['rev-parse','HEAD']).trim();
    sync({stagingRoot:staging,publicDir,noFetch:true,prMap:new Map([[12,99]])});
    expect(git(staging,['log','-1','--format=%B'])).toContain(`Sync public ${base.slice(0,12)}\n\n- Broken #99\n- Fixed`);
    const head=git(staging,['rev-parse','HEAD']);
    write(publicDir,'shared.txt','broken again'); commit(publicDir);
    expect(()=>sync({stagingRoot:staging,publicDir,noFetch:true})).toThrow();
    expect(git(staging,['rev-parse','HEAD'])).toBe(head); expect(git(staging,['status','--porcelain'])).toBe('');
  });
  it('does not rewrite URL query values or decimal references',()=>{
    expect(rewriteCommitMessage('See https://example.com/?id=#12 and #123.45 and #12','example/project','abc',new Map([[12,99]])))
      .toBe('See https://example.com/?id=#12 and #123.45 and #99\n\nAirlock-Public-Commit: abc');
  });
  it('uses a snapshot when the previous base is only a second-parent ancestor',()=>{
    const {staging,publicDir}=fixture();
    git(publicDir,['checkout','-b','side']); write(publicDir,'side.txt','side'); const previous=commit(publicDir);
    git(publicDir,['checkout','main']); write(publicDir,'main.txt','main'); commit(publicDir);
    git(publicDir,['merge','--no-ff','side','-m','Merge side']);
    const base=git(publicDir,['rev-parse','HEAD']).trim();
    write(staging,'.staging/upstream-rev',previous+'\n'); commit(staging);
    const before=git(staging,['rev-parse','HEAD']).trim();
    sync({stagingRoot:staging,publicDir,noFetch:true});
    expect(git(staging,['log','--format=%s',`${before}..HEAD`]).trim()).toBe(`Sync public ${base.slice(0,12)}`);
    expect(read(staging,'side.txt')).toBe('side'); expect(read(staging,'main.txt')).toBe('main');
  });
  it('overrides the exported commit message and checks commit messages against public disclosure patterns',()=>{
    const {root,staging,publicDir,base}=fixture();
    write(staging,'other.txt','exported\n'); commit(staging);
    exportBranch({source:staging,publicDir,branch:'override',noFetch:true,message:'Publish clean feature'});
    expect(git(publicDir,['log','-1','--format=%s']).trim()).toBe('Publish clean feature');
    git(publicDir,['checkout','main']);
    const assertUnchanged=(branch:string)=>{
      expect(git(publicDir,['branch','--show-current']).trim()).toBe('main');
      expect(git(publicDir,['rev-parse','HEAD']).trim()).toBe(base);
      expect(git(publicDir,['status','--porcelain'])).toBe('');
      expect(git(publicDir,['branch','--list',branch])).toBe('');
    };
    expect(()=>exportBranch({source:staging,publicDir,branch:'empty',noFetch:true,message:'   '})).toThrow('Export commit message must not be empty');
    assertUnchanged('empty');
    expect(()=>exportBranch({source:staging,publicDir,branch:'override-secret',noFetch:true,message:'Leak TOP_SECRET'})).toThrow(/Disclosure check failed:[\s\S]*Commit message: forbidden pattern/);
    assertUnchanged('override-secret');
    expect(()=>exportBranch({source:staging,publicDir,branch:'override-private',noFetch:true,message:'Mention private runner'})).toThrow(/Disclosure check failed:[\s\S]*Commit message: forbidden pattern/);
    assertUnchanged('override-private');
    git(staging,['commit','--allow-empty','-m','Subject with TOP_SECRET']);
    expect(()=>exportBranch({source:staging,publicDir,branch:'staging-secret',noFetch:true})).toThrow(/Disclosure check failed:[\s\S]*Commit message: forbidden pattern/);
    assertUnchanged('staging-secret');
    git(staging,['commit','--allow-empty','-m','Subject with private runner']);
    expect(()=>exportBranch({source:staging,publicDir,branch:'staging-private',noFetch:true})).toThrow(/Disclosure check failed:[\s\S]*Commit message: forbidden pattern/);
    assertUnchanged('staging-private');
    const unbornStaging=join(root,'unborn-staging');
    repo(unbornStaging);
    write(unbornStaging,'.staging/config.json',JSON.stringify(config()));
    write(unbornStaging,'.staging/upstream-rev',base+'\n');
    write(unbornStaging,'shared.txt','private runner\ncontext\nchanged\nend\n');
    exportBranch({source:unbornStaging,publicDir,branch:'unborn',noFetch:true});
    expect(git(publicDir,['log','-1','--format=%s']).trim()).toBe('Update unborn');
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

describe('changeset configuration',()=>{
  it('accepts default and custom changeset directories',()=>{
    for (const changeset of [{requireFor:['src/**']},{dir:'releases',requireFor:['src/**']}]) {
      expect(validateConfig({...config(),changeset}).changeset).toEqual(changeset);
    }
  });
  it.each([
    [{requireFor:[]},'changeset.requireFor'],
    [{dir:'../outside',requireFor:['src/**']},'changeset.dir'],
    [{requireFor:['../outside']},'changeset.requireFor[0]'],
  ])('rejects invalid changeset configuration %j',(changeset,path)=>{
    expect(()=>validateConfig({...config(),changeset})).toThrow(path);
  });
});
describe('changeset export gate',()=>{
  function gatedFixture(dir?: string) {
    const f=fixture();
    write(f.staging,'.staging/config.json',JSON.stringify({...config(),changeset:{dir,requireFor:['src/**']}}));
    return f;
  }
  it.each(['missing','README','nested','deleted'])('rejects a %s changeset before mutating public main',kind=>{
    const {staging,publicDir}=gatedFixture();
    if (kind==='README') write(staging,'.changeset/README.md','instructions');
    if (kind==='nested') write(staging,'.changeset/nested/release.md','release');
    if (kind==='deleted') {
      write(publicDir,'.changeset/old.md','release');
      write(staging,'.staging/upstream-rev',commit(publicDir)+'\n');
    }
    write(staging,'src/feature.ts','feature');
    const head=git(publicDir,['rev-parse','HEAD']);
    expect(()=>exportBranch({source:staging,publicDir,branch:'feature',noFetch:true})).toThrow(/src\/feature\.ts.*\.changeset\/\*\.md.*--no-changeset/s);
    expect(git(publicDir,['branch','--show-current']).trim()).toBe('main');
    expect(git(publicDir,['rev-parse','HEAD'])).toBe(head);
    expect(git(publicDir,['status','--porcelain'])).toBe('');
    expect(git(publicDir,['branch','--list','feature'])).toBe('');
  });
  it.each(['.changeset','releases'])('exports with a live changeset in %s',dir=>{
    const {staging,publicDir}=gatedFixture(dir==='.changeset' ? undefined : dir);
    write(staging,'src/feature.ts','feature');
    write(staging,`${dir}/feature.md`,'release');
    exportBranch({source:staging,publicDir,branch:'feature',noFetch:true});
    expect(read(publicDir,`${dir}/feature.md`)).toBe('release');
    expect(read(publicDir,'src/feature.ts')).toBe('feature');
  });
  it.each([false,true])('exports without a changeset with bypass=%s',noChangeset=>{
    const {staging,publicDir}=gatedFixture();
    const path=noChangeset ? 'src/feature.ts' : 'docs/guide.md';
    write(staging,path,'change');
    exportBranch({source:staging,publicDir,branch:'feature',noFetch:true,noChangeset});
    expect(read(publicDir,path)).toBe('change');
  });
});
describe('init',()=>{
  it('installs the bundled skill and preserves an existing installation',()=>{
    const root=temp(); repo(root);
    const path='.agents/skills/airlock/SKILL.md';
    init(root);
    expect(read(root,path)).toContain('name: airlock');
    expect(JSON.parse(read(root,'.staging/config.json')).stagingOnly).toContain('.agents/**');
    write(root,path,'custom instructions');
    init(root);
    expect(read(root,path)).toBe('custom instructions');
  });
});
