'use strict';

const fsp = require('fs').promises;
const path = require('path');
const { logger, baseLogFields } = require('../core/logger');

/**
 * Matches atomic-write orphans with an optional uniqueness suffix:
 * `.index.json.tmp-21832-1782381561844-0ex885a8lr25`, `scene.meta.json.tmp-21832-1782381561844`.
 */
const ATOMIC_TMP_SUFFIX_RE = /\.tmp-(\d+)-(\d+)(?:-[a-z0-9]+)?$/i;

function shouldRemoveAtomicTmp(name, { minAgeMs, now, currentPid }) {
  const m = String(name || '').match(ATOMIC_TMP_SUFFIX_RE);
  if (!m) return false;
  const pid = Number(m[1]);
  const ts = Number(m[2]);
  if (!Number.isFinite(pid) || !Number.isFinite(ts)) return false;
  if (pid !== currentPid) return true;
  return now - ts >= minAgeMs;
}

async function collectStaleAtomicTmpFiles(dir, options, out) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e && e.code === 'ENOENT') return;
    throw e;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectStaleAtomicTmpFiles(full, options, out);
      continue;
    }
    if (entry.isFile() && shouldRemoveAtomicTmp(entry.name, options)) {
      out.push(full);
    }
  }
}

/**
 * Remove orphaned atomic-write temp files under the given roots.
 * Files from other PIDs are always removed; same-PID files need minAgeMs elapsed.
 */
async function cleanupStaleAtomicTmpFiles(roots, options = {}) {
  const minAgeMs = options.minAgeMs != null ? options.minAgeMs : 5000;
  const now = Date.now();
  const scanOptions = { minAgeMs, now, currentPid: process.pid };
  const targets = [];

  for (const root of roots) {
    if (!root) continue;
    await collectStaleAtomicTmpFiles(path.resolve(root), scanOptions, targets);
  }

  let removed = 0;
  for (const filePath of targets) {
    try {
      await fsp.unlink(filePath);
      removed += 1;
    } catch (e) {
      if (e && e.code !== 'ENOENT') {
        logger.warn(
          baseLogFields({
            route: 'ATOMIC_TMP_CLEANUP',
            error: e && e.message ? e.message : 'unlink_failed',
            path: filePath,
          }),
          'Failed to remove stale atomic tmp file',
        );
      }
    }
  }

  if (removed > 0) {
    logger.info(
      baseLogFields({ route: 'ATOMIC_TMP_CLEANUP', status: 200, count: removed }),
      'Removed stale atomic tmp files',
    );
  }

  return { removed, candidates: targets.length };
}

module.exports = {
  ATOMIC_TMP_SUFFIX_RE,
  shouldRemoveAtomicTmp,
  cleanupStaleAtomicTmpFiles,
};
