#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { gitRoot } from './git.js';
import { loadConfig, type Target } from './config.js';
import { assertDisclosure } from './disclosure.js';
import { init, sync, exportBranch, snapshot, parity, refreshPatches, track } from './index.js';

const usage = 'Usage: airlock <init|check|sync|export|snapshot|parity|patch refresh|track exported|track merged> [options]';
const exportUsage = 'Usage: airlock export --branch NAME [--message TEXT] [--source PATH] [--public-dir PATH] [--no-fetch] [--reset-branch] [--force-stale-base] [--no-changeset] [--public-pr URL] [--staging-pr NUMBER]';
function main(): void {
  const [command,...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === 'help') { console.log(usage + '\n' + exportUsage); return; }
  if (command === 'export' && args.includes('--help')) { console.log(exportUsage); return; }
  const strings = (names: string[]) => Object.fromEntries(names.map(name => [name,{type:'string' as const}]));
  const flags = (names: string[]) => Object.fromEntries(names.map(name => [name,{type:'boolean' as const}]));
  const definitions: Record<string,{strings:string[];flags:string[];positionals:number}> = {
    init:{strings:[],flags:[],positionals:0},
    check:{strings:['root','target','config'],flags:['skip-git'],positionals:0},
    sync:{strings:['public-dir','staging-root'],flags:['no-fetch','no-commit','allow-non-main','check'],positionals:0},
    export:{strings:['branch','message','source','public-dir','public-pr','staging-pr'],flags:['no-fetch','reset-branch','force-stale-base','no-changeset'],positionals:0},
    snapshot:{strings:['source'],flags:[],positionals:1},
    parity:{strings:['staging-root','public-dir'],flags:[],positionals:0},
    patch:{strings:['staging-root','public-dir'],flags:[],positionals:1},
    track:{strings:['public-pr','staging-pr','source'],flags:['no-close'],positionals:1},
  };
  const definition = definitions[command];
  if (!definition) throw new Error(usage);
  const {values,positionals} = parseArgs({args,options:{...strings(definition.strings),...flags(definition.flags)},allowPositionals:true});
  if (positionals.length !== definition.positionals) throw new Error(usage);
  const str = (name: string) => values[name] as string | undefined;
  const required = (name: string) => { const value = str(name); if (!value) throw new Error(`--${name} is required`); return value; };
  const flag = (name: string) => values[name] === true;
  const roots = {stagingRoot:str('staging-root'),publicDir:str('public-dir')};
  const tracking = {publicPr:str('public-pr'),stagingPr:str('staging-pr') === undefined ? undefined : Number(str('staging-pr')),source:str('source')};
  switch (command) {
    case 'init': init(); break;
    case 'check': {
      const root = flag('skip-git') ? resolve(str('root') ?? '.') : gitRoot(resolve(str('root') ?? '.'));
      const target = str('target') ?? 'staging';
      if (target !== 'staging' && target !== 'public') throw new Error('Target must be staging or public');
      assertDisclosure({root,config:loadConfig(root,str('config')),target,skipGit:flag('skip-git')}); break;
    }
    case 'sync': sync({...roots,noFetch:flag('no-fetch'),noCommit:flag('no-commit'),allowNonMain:flag('allow-non-main'),check:flag('check')}); break;
    case 'export': exportBranch({...tracking,branch:required('branch'),message:str('message'),publicDir:roots.publicDir,noFetch:flag('no-fetch'),resetBranch:flag('reset-branch'),forceStaleBase:flag('force-stale-base'),noChangeset:flag('no-changeset')}); break;
    case 'snapshot': snapshot(positionals[0]!,str('source')); break;
    case 'parity': { const diff = parity(roots); if (diff.length) throw new Error(`Parity differences:\n${diff.join('\n')}`); break; }
    case 'patch': if (positionals[0] !== 'refresh') throw new Error(usage); refreshPatches(roots); break;
    case 'track': { const state = positionals[0]; if (state !== 'exported' && state !== 'merged') throw new Error(usage); track(state,{...tracking,publicPr:required('public-pr'),noClose:flag('no-close')}); break; }
  }
  console.log(`Airlock ${command}: OK`);
}
try { main(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
