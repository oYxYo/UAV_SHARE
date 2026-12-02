const assert = require('assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const { shouldRemoveAtomicTmp, cleanupStaleAtomicTmpFiles } = require('../infrastructure/atomicTmpCleanup');

test('shouldRemoveAtomicTmp removes other-pid orphans immediately', () => {
  const now = Date.now();
  assert.equal(
    shouldRemoveAtomicTmp('.index.json.tmp-99999-1000', { minAgeMs: 5000, now, currentPid: process.pid }),
    true,
  );
  assert.equal(
    shouldRemoveAtomicTmp('.index.json.tmp-99999-1000-0ex885a8lr25', {
      minAgeMs: 5000,
      now,
      currentPid: process.pid,
    }),
    true,
  );
});

test('shouldRemoveAtomicTmp keeps fresh same-pid tmp files', () => {
  const now = Date.now();
  assert.equal(
    shouldRemoveAtomicTmp(`scene.meta.json.tmp-${process.pid}-${now}`, { minAgeMs: 5000, now, currentPid: process.pid }),
    false,
  );
});

test('cleanupStaleAtomicTmpFiles removes stale files under runtime roots', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-tmp-cleanup-'));
  const previewDir = path.join(root, 'scene', 'demo', 'preview');
  await fsp.mkdir(previewDir, { recursive: true });

  const stale = path.join(previewDir, '.index.json.tmp-4242-1000-randomsuffix');
  const fresh = path.join(previewDir, `.manifest.json.tmp-${process.pid}-${Date.now()}`);
  await fsp.writeFile(stale, '{}');
  await fsp.writeFile(fresh, '{}');

  const { removed } = await cleanupStaleAtomicTmpFiles([root], { minAgeMs: 5000 });
  assert.equal(removed, 1);
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(fresh), true);

  await fsp.rm(root, { recursive: true, force: true });
});
