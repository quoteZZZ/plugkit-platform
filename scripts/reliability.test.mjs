import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/shared/stats.ts') && specifier === './types') {
      return next('./types.ts', context);
    }
    return next(specifier, context);
  },
});

const { matchesPcdn, normalizeDomains } = await import('../apps/plugkit-bilibili/src/shared/rules.ts');
const { mergeStats } = await import('../apps/plugkit-bilibili/src/shared/stats.ts');
const { DEFAULT_STATS, todayStr } = await import('../apps/plugkit-bilibili/src/shared/types.ts');
const { isTrustedManager } = await import('../packages/plugkit-core/src/messaging/access.ts');

test('PCDN 档位、子域、遥测和例外域只匹配请求主机', () => {
  assert.deepEqual(normalizeDomains([' MCDN.BILIVIDEO.CN. ', 'mcdn.bilivideo.cn', 'https://example.com', '-a.cn', '..']), ['mcdn.bilivideo.cn']);
  assert.equal(matchesPcdn('https://node.mcdn.bilivideo.cn/a', false, []), true);
  assert.equal(matchesPcdn('https://mcdn.bilivideo.cn/a', false, ['bilivideo.cn']), false);
  assert.equal(matchesPcdn('https://mcdn.bilivideo.cn/a', false, ['other.mcdn.bilivideo.cn']), true);
  assert.equal(matchesPcdn('https://mcdn.bilivideo.cn.example/a', true, []), false);
  assert.equal(matchesPcdn('https://example.com/mcdn.bilivideo.cn?q=szbdyd.com', true, []), false);
  assert.equal(matchesPcdn('https://normal.bilivideo.cn/a', false, []), false);
  assert.equal(matchesPcdn('https://normal.bilivideo.cn/a', true, []), true);
  assert.equal(matchesPcdn('https://data.bilibili.com/report', false, []), true);
});

test('统计按事件时间归档，清零前的增量不会回涨', () => {
  const now = Date.now();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const initial = { ...DEFAULT_STATS, today: todayStr(), lastResetAt: Number(yesterday) - 1 };
  const stats = mergeStats(initial, [
    { at: Number(yesterday) - 2, pcdn: 50 },
    { at: Number(yesterday), pcdn: 2 },
    { at: now, adRemoved: 3, p2pCalls: 1, p2pBytes: 10 },
  ]);
  assert.equal(stats.todayPcdn, 0);
  assert.equal(stats.totalPcdn, 2);
  assert.equal(stats.daily.find((day) => day.date === todayStr(yesterday))?.pcdn, 2);
  assert.equal(stats.daily.at(-1)?.adRemoved, 3);
  assert.equal(stats.lastP2pBlock, now);
  assert.equal(initial.daily.length, 0);
});

test('仅授权 ID 和扩展页面来源可访问日志', () => {
  const sender = { id: 'example-manager', url: 'chrome-extension://example-manager/options.html' };
  assert.equal(isTrustedManager(sender, sender.id), true);
  assert.equal(isTrustedManager({ ...sender, url: 'moz-extension://local-uuid/options.html' }, sender.id), true);
  assert.equal(isTrustedManager(sender, 'another-manager'), false);
  assert.equal(isTrustedManager(sender, undefined), false);
  assert.equal(isTrustedManager({ ...sender, url: 'https://example.com' }, sender.id), false);
});

test('生成器完整保留引号、反斜杠、换行和替换标记', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'plugkit-create-'));
  try {
    await mkdir(join(fixture, 'scripts'));
    await mkdir(join(fixture, 'apps'));
    const script = join(fixture, 'scripts/create-plugkit.mjs');
    await cp(join(root, 'scripts/create-plugkit.mjs'), script);
    await cp(join(root, 'apps/plugkit-starter'), join(fixture, 'apps/plugkit-starter'), {
      recursive: true,
      filter: (path) => !['node_modules', '.wxt', '.output'].some((item) => path.endsWith(item)),
    });
    const displayName = "引号'\"$&" + String.fromCharCode(92, 10) + '第二行';
    const category = "分类'$'\"";
    execFileSync(process.execPath, [script, 'example', '--display-name', displayName, '--category', category]);
    const config = await readFile(join(fixture, 'apps/plugkit-example/wxt.config.ts'), 'utf8');
    const background = await readFile(join(fixture, 'apps/plugkit-example/src/entrypoints/background.ts'), 'utf8');
    assert.ok(config.includes(`name: ${JSON.stringify('PlugKit ' + displayName)}`));
    assert.ok(config.includes(`category: ${JSON.stringify(category)}`));
    assert.ok(background.includes('pluginId: "example"'));
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('产物同步拒绝脏目录，并在提交失败后恢复原产物和暂存区', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'plugkit-sync-test-'));
  try {
    const source = join(fixture, 'source');
    const scripts = join(source, 'scripts');
    const output = join(source, 'apps/plugkit-example/.output/chrome-mv3');
    const dest = join(fixture, 'plugkit-example');
    for (const path of [scripts, output, dest]) await mkdir(path, { recursive: true });
    const script = join(scripts, 'sync-dist.mjs');
    await cp(join(root, 'scripts/sync-dist.mjs'), script);
    await writeFile(join(output, 'manifest.json'), '{"manifest_version":3,"background":{"service_worker":"background.js"}}');
    await writeFile(join(output, 'background.js'), 'new background');
    await writeFile(join(dest, 'background.js'), 'old background');
    await writeFile(join(dest, '.gitignore'), '_metadata/\n');
    const git = (...args) => execFileSync('git', args, { cwd: dest, encoding: 'utf8' }).trim();
    git('init', '-b', 'test-sync');
    git('config', 'user.name', 'PlugKit Test');
    git('config', 'user.email', 'test@example.invalid');
    git('add', '.');
    git('commit', '-m', 'initial');
    const initial = git('rev-parse', 'HEAD');
    const sync = () => spawnSync(process.execPath, [script, '--app', 'example'], {
      env: { ...process.env, PLUGKIT_DIST_ROOT: fixture }, encoding: 'utf8',
    });
    await writeFile(join(dest, 'background.js'), 'local edit');
    assert.match(sync().stderr, /未提交改动/);
    assert.equal(await readFile(join(dest, 'background.js'), 'utf8'), 'local edit');
    git('restore', 'background.js');
    const hooks = join(dest, '.git/hooks');
    git('config', 'core.hooksPath', hooks);
    await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    assert.equal(sync().status, 1);
    assert.equal(git('rev-parse', 'HEAD'), initial);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(await readFile(join(dest, 'background.js'), 'utf8'), 'old background');
    git('config', 'core.hooksPath', join(dest, '.git/no-hooks'));
    const successful = sync();
    assert.equal(successful.status, 0, successful.stderr);
    assert.match(successful.stdout, /已同步并提交/);
    assert.equal(await readFile(join(dest, 'background.js'), 'utf8'), 'new background');
    for (const directory of [output, dest]) {
      const metadata = join(directory, '_metadata/generated_indexed_rulesets');
      await mkdir(metadata, { recursive: true });
      await writeFile(join(metadata, '_ruleset1'), 'Chromium runtime cache');
    }
    assert.match(sync().stdout, /已是最新产物/);
    await assert.rejects(readFile(join(dest, '_metadata/generated_indexed_rulesets/_ruleset1')), { code: 'ENOENT' });
    assert.equal(git('status', '--porcelain', '--ignored'), '');
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
