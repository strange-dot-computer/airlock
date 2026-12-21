import { existsSync, mkdirSync, writeFileSync, copyFileSync, constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, gitRoot } from './git.js';
import type { Config } from './config.js';
export const disclosureWorkflow = `name: Disclosure gate
on: [push, pull_request]
jobs:
  disclosure:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 10
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: pnpm install --frozen-lockfile && pnpm exec airlock check --target staging
`;
export function init(root = process.cwd()): void {
  root = gitRoot(root);
  const remote = git(root,['config','--get','remote.origin.url'],[0,1]).trim();
  const match = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(remote);
  const stagingRepo = match ? `${match[1]}/${match[2]}` : 'owner/project-staging';
  const publicRepo = stagingRepo.replace(/-staging$/,'');
  const config: Config = { stagingRepo,publicRepo,defaultPublicDir:`public/${publicRepo.split('/')[1]}`,stagingOnly:['.staging/**','.github/workflows/disclosure-gate.yml','AGENTS.md','.agents/**','public/**'],publicOnly:[],transforms:{},disclosure:{requiredPublicFiles:[],binaryExtensions:[],forbiddenPatterns:[],publicOnlyForbiddenPatterns:[]} };
  const entries = {'.staging/config.json':JSON.stringify(config,null,2)+'\n','.github/workflows/disclosure-gate.yml':disclosureWorkflow,'.staging/patches/.gitkeep':''};
  for (const [path,content] of Object.entries(entries)) {
    const file = join(root,path);
    if (existsSync(file)) continue;
    mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,content,{flag:'wx'});
  }
  const skill = join(root,'.agents/skills/airlock/SKILL.md');
  if (!existsSync(skill)) {
    const bundled = resolve(dirname(fileURLToPath(import.meta.url)), '../skills/airlock/SKILL.md');
    mkdirSync(dirname(skill),{recursive:true});
    copyFileSync(bundled,skill,constants.COPYFILE_EXCL);
  }
}
