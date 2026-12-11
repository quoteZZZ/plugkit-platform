#!/usr/bin/env node
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const apps = join(root, 'apps');
const destRoot = resolve(process.env.PLUGKIT_DIST_ROOT ?? join(root, '..'));
const preserved = new Set(['.git', '.gitignore']);
const args = process.argv.slice(2);

function git(dest, ...args) {
  return execFileSync('git', args, { cwd: dest, encoding: 'utf8' }).trim();
}

async function syncDist(output, dest) {
  if (!existsSync(join(dest, '.git'))) throw new Error(`目标目录不是独立的 Git 工作树：${dest}`);
  const actualDest = await realpath(dest);
  const repoRoot = await realpath(git(dest, 'rev-parse', '--show-toplevel'));
  if (actualDest !== repoRoot || dirname(actualDest) !== await realpath(destRoot)) {
    throw new Error(`目标路径不在产物目录内：${dest}`);
  }
  const localFiles = git(dest, 'status', '--porcelain', '--untracked-files=all', '--ignored')
    .split(/\r?\n/).filter((entry) => entry && !/^!! _metadata\/generated_indexed_rulesets\/_ruleset\d+$/.test(entry));
  if (localFiles.length) {
    throw new Error(`目标有本地文件或未提交改动：${dest}`);
  }
  git(dest, 'symbolic-ref', '--quiet', 'HEAD');
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  const worker = manifest.background?.service_worker;
  if (manifest.manifest_version !== 3 || !worker || dirname(worker) !== '.' ||
      !(await stat(join(output, worker))).size) {
    throw new Error(`Chromium MV3 构建产物不完整：${output}`);
  }

  const stage = await mkdtemp(join(destRoot, '.plugkit-sync-'));
  const prepared = join(stage, 'prepared');
  const backup = join(stage, 'backup');
  const saved = [];
  const installed = [];
  let stageRetained = false;
  try {
    await cp(output, prepared, {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: (path) => path !== join(output, '_metadata'),
    });
    await mkdir(backup);
    for (const entry of await readdir(dest)) {
      if (preserved.has(entry)) continue;
      await rename(join(dest, entry), join(backup, entry));
      saved.push(entry);
    }
    for (const entry of await readdir(prepared)) {
      if (preserved.has(entry)) continue;
      await rename(join(prepared, entry), join(dest, entry));
      installed.push(entry);
    }

    git(dest, 'add', '-A');
    const diff = spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: dest, stdio: 'inherit' });
    if (diff.error) throw diff.error;
    if (diff.status === 0) return false;
    if (diff.status !== 1) throw new Error('无法检查产物改动');
    git(dest, 'commit', '-m', `构建产物同步 ${new Date().toISOString().slice(0, 10)}`);
    return true;
  } catch (error) {
    try {
      for (const entry of installed) await rename(join(dest, entry), join(prepared, entry));
      for (const entry of saved) await rename(join(backup, entry), join(dest, entry));
      git(dest, 'reset', '--mixed', 'HEAD');
    } catch (rollbackError) {
      stageRetained = true;
      throw new AggregateError([error, rollbackError], `同步与恢复失败，备份保留于 ${stage}`);
    }
    throw error;
  } finally {
    if (!stageRetained) await rm(stage, { recursive: true, force: true });
  }
}

try {
  if (args.length && (args.length !== 2 || args[0] !== '--app' || !/^[a-z][a-z0-9-]*$/.test(args[1]))) {
    throw new Error('用法: pnpm sync-dist [--app <插件名>]');
  }
  const targets = args.length
    ? [`plugkit-${args[1]}`]
    : (await readdir(apps, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && existsSync(join(apps, entry.name, 'package.json')))
        .map((entry) => entry.name);
  let synced = 0;
  for (const app of targets) {
    const output = join(apps, app, '.output', 'chrome-mv3');
    const dest = join(destRoot, app);
    if (!args.length && (!existsSync(output) || !existsSync(dest))) continue;
    const committed = await syncDist(output, dest);
    console.log(committed ? `已同步并提交 ${app}` : `${app} 已是最新产物`);
    synced += 1;
  }
  if (synced === 0) throw new Error('没有可同步的 Chromium 产物，请先运行 pnpm exec wxt build');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
