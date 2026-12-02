'use strict';

const path = require('path');
const fsp = require('fs').promises;
const { fileHasContent } = require('./sceneStorage');
const { sha256Cached, rememberFingerprint } = require('./sceneSyncFingerprint');

function pcdSha256RecordPath(pcdPath) {
  return `${pcdPath}.sha256.json`;
}

function isPcdFile(filePath) {
  return path.extname(String(filePath || '')).toLowerCase() === '.pcd';
}

/**
 * 读取点云旁路记录。算法必须是 SHA-256，且 size 等于当前文件字节数。
 * @returns {Promise<{ sha256: string, source: string }|null>}
 */
async function readPcdSha256Details(pcdPath, stat) {
  if (!stat || !Number(stat.size)) return null;
  let parsed;
  try {
    parsed = JSON.parse(await fsp.readFile(pcdSha256RecordPath(pcdPath), 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || String(parsed.algorithm || '').toUpperCase() !== 'SHA-256') return null;
  const sha = String(parsed.sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha)) return null;
  if (Number(parsed.size) !== stat.size) return null;
  rememberFingerprint(pcdPath, stat, sha);
  return {
    sha256: sha,
    source: parsed.source == null ? '' : String(parsed.source).trim(),
  };
}

/**
 * @returns {Promise<string|null>} 小写十六进制；记录缺失或对不上文件时返回 null
 */
async function readPcdSha256Record(pcdPath, stat) {
  const details = await readPcdSha256Details(pcdPath, stat);
  return details ? details.sha256 : null;
}

/** 无人机上带回传标记、且校验对得上当前文件的场景点云。 */
async function isRefinedScenePcd(pcdPath) {
  const stat = await readFileStatSafe(pcdPath);
  if (!stat) return false;
  const details = await readPcdSha256Details(pcdPath, stat);
  return Boolean(details && details.source === 'refined');
}

/** 只改目标旁路文件，给备份到无人机的优化点云加上 source。 */
async function writeRefinedBackupSha256Record(pcdPath) {
  const stat = await readFileStat(pcdPath);
  if (!stat) throw new Error('invalid_source');
  const details = await readPcdSha256Details(pcdPath, stat);
  const sha256 = details ? details.sha256 : await sha256Cached(pcdPath, stat);
  const record = {
    algorithm: 'SHA-256',
    fileName: path.basename(pcdPath),
    size: stat.size,
    sha256,
    source: 'refined',
  };
  await fsp.writeFile(pcdSha256RecordPath(pcdPath), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  rememberFingerprint(pcdPath, stat, sha256);
  return sha256;
}

async function copyPcdSha256Record(srcPcd, destPcd, copyFile) {
  const srcStat = await readFileStat(srcPcd);
  const sha = await readPcdSha256Record(srcPcd, srcStat);
  if (!sha) return null;
  await copyFileAtomic(copyFile, pcdSha256RecordPath(srcPcd), pcdSha256RecordPath(destPcd));
  return sha;
}

const SCENE_SYNC_CONCURRENCY = 2;
const FILE_SYNC_CONCURRENCY = 4;
const VIDEO_EXT = new Set(['.mp4', '.mov', '.avi', '.mkv']);
/** 巡检相册按整夹勾选/列出，不展开到单张 PNG */
const INSPECT_ALBUM_DIR = '相册';

async function readFileStat(filePath) {
  const st = await fsp.stat(filePath);
  if (!st.isFile() || st.size <= 0) return null;
  return { size: st.size, mtimeMs: st.mtimeMs };
}

async function readFileStatSafe(filePath) {
  try {
    return await readFileStat(filePath);
  } catch {
    return null;
  }
}

function isVideoFile(filePath) {
  return VIDEO_EXT.has(path.extname(String(filePath || '')).toLowerCase());
}

function normalizeInspectRel(relPath) {
  return String(relPath || '').replace(/\\/g, '/');
}

function isInspectAlbumRel(relPath) {
  const p = normalizeInspectRel(relPath);
  return p === INSPECT_ALBUM_DIR || p.startsWith(`${INSPECT_ALBUM_DIR}/`);
}

/** 勾选精确文件，或勾选目录（如 相册）时匹配其下全部文件 */
function inspectRelPathAllowed(relPath, allowRel) {
  if (!(allowRel instanceof Set)) return true;
  const p = normalizeInspectRel(relPath);
  if (allowRel.has(p)) return true;
  for (const allowed of allowRel) {
    const a = normalizeInspectRel(allowed);
    if (!a) continue;
    if (p === a || p.startsWith(`${a}/`)) return true;
  }
  return false;
}

function collapseInspectAlbumChanges(toCopy) {
  const albumFiles = [];
  const others = [];
  for (const file of toCopy) {
    if (isInspectAlbumRel(file.relPath)) albumFiles.push(file);
    else others.push(file);
  }
  if (!albumFiles.length) return others;
  others.push({
    relPath: INSPECT_ALBUM_DIR,
    action: albumFiles.some((f) => f.action === 'updated') ? 'updated' : 'added',
    size: albumFiles.reduce((sum, f) => sum + (Number(f.size) || 0), 0),
  });
  return others;
}

/**
 * 在 limit 内并发执行 async 任务。
 */
async function mapLimit(items, limit, worker) {
  if (!items.length) return [];
  const results = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

async function copyFileAtomic(copyFile, src, dest) {
  await copyFile(src, dest);
}

/**
 * 对比单个文件是否需要复制（不写盘）。
 * @returns {{ action: 'added'|'updated'|'skipped', size: number }}
 */
async function compareFileIfChanged(src, dest) {
  const srcStat = await readFileStat(src);
  if (!srcStat) throw new Error('invalid_source');

  const destStat = await readFileStatSafe(dest);
  if (!destStat) {
    return { action: 'added', size: srcStat.size };
  }

  if (srcStat.size !== destStat.size) {
    return { action: 'updated', size: srcStat.size };
  }

  if (isVideoFile(src)) {
    return { action: 'skipped', size: srcStat.size };
  }

  if (isPcdFile(src)) {
    const srcRecord = await readPcdSha256Record(src, srcStat);
    const destRecord = await readPcdSha256Record(dest, destStat);
    if (srcRecord && destRecord) {
      if (srcRecord === destRecord) return { action: 'skipped', size: srcStat.size };
      return { action: 'updated', size: srcStat.size };
    }
  }

  const [srcHash, destHash] = await Promise.all([
    sha256Cached(src, srcStat),
    sha256Cached(dest, destStat),
  ]);
  if (srcHash === destHash) return { action: 'skipped', size: srcStat.size };
  return { action: 'updated', size: srcStat.size };
}

/**
 * 同步单个文件：先比 size，视频同 size 跳过；其余同 size 再并行哈希比对。
 * @returns {'copied'|'skipped'}
 */
async function syncFileIfChanged(src, dest, copyFile) {
  const cmp = await compareFileIfChanged(src, dest);
  if (cmp.action === 'skipped') return 'skipped';
  await copyFileAtomic(copyFile, src, dest);
  if (isPcdFile(src)) await copyPcdSha256Record(src, dest, copyFile);
  return 'copied';
}

/**
 * 任务点云对比（不写盘）。
 * @returns {{ action: 'added'|'updated'|'skipped', pcdSha256: string|null, pcdSize: number }}
 */
async function compareMissionPcdFromSource({ srcPcd, destPcd, prev }) {
  const srcStat = await readFileStat(srcPcd);
  if (!srcStat) throw new Error('invalid_source_pcd');

  const prevHash = prev?.mission?.pcdSha256 || null;
  const prevSize = prev?.mission?.pcdSize || null;
  const hadMission = Boolean(prev?.mission?.available);
  const srcRecord = await readPcdSha256Record(srcPcd, srcStat);
  const destStat = await readFileStatSafe(destPcd);

  if (!destStat) {
    return { action: 'added', pcdSha256: srcRecord, pcdSize: srcStat.size };
  }

  if (destStat.size !== srcStat.size) {
    return {
      action: hadMission ? 'updated' : 'added',
      pcdSha256: srcRecord,
      pcdSize: srcStat.size,
    };
  }

  const destRecord = await readPcdSha256Record(destPcd, destStat);
  if (srcRecord && destRecord) {
    if (srcRecord === destRecord) {
      return { action: 'skipped', pcdSha256: srcRecord, pcdSize: srcStat.size };
    }
    return {
      action: hadMission ? 'updated' : 'added',
      pcdSha256: srcRecord,
      pcdSize: srcStat.size,
    };
  }

  if (prevHash && prevSize === srcStat.size && (await fileHasContent(destPcd))) {
    const srcHash = await sha256Cached(srcPcd, srcStat);
    if (srcHash === prevHash) {
      return {
        action: hadMission ? 'skipped' : 'added',
        pcdSha256: srcHash,
        pcdSize: srcStat.size,
      };
    }
    return { action: hadMission ? 'updated' : 'added', pcdSha256: srcHash, pcdSize: srcStat.size };
  }

  if (await fileHasContent(destPcd)) {
    const destStat = await readFileStatSafe(destPcd);
    if (destStat && destStat.size === srcStat.size) {
      const [srcHash, destHash] = await Promise.all([
        sha256Cached(srcPcd, srcStat),
        sha256Cached(destPcd, destStat),
      ]);
      if (srcHash === destHash) {
        return {
          action: hadMission ? 'skipped' : 'added',
          pcdSha256: srcHash,
          pcdSize: srcStat.size,
        };
      }
      return { action: hadMission ? 'updated' : 'added', pcdSha256: srcHash, pcdSize: srcStat.size };
    }
  }

  const srcHash = await sha256Cached(srcPcd, srcStat);
  return { action: hadMission ? 'updated' : 'added', pcdSha256: srcHash, pcdSize: srcStat.size };
}

/**
 * 任务点云：先哈希/元数据比对，再决定是否复制（避免无谓的网络 copy）。
 * @returns {{ action: 'added'|'updated'|'skipped', pcdSha256: string, pcdSize: number }}
 */
async function syncMissionPcdFromSource({ srcPcd, destPcd, prev, copyFile }) {
  const cmp = await compareMissionPcdFromSource({ srcPcd, destPcd, prev });
  if (cmp.action === 'skipped') {
    return { action: 'skipped', pcdSha256: cmp.pcdSha256, pcdSize: cmp.pcdSize };
  }
  await copyFileAtomic(copyFile, srcPcd, destPcd);
  const copiedRecord = await copyPcdSha256Record(srcPcd, destPcd, copyFile);
  const pcdSha256 = copiedRecord || cmp.pcdSha256 || (await sha256Cached(srcPcd));
  return { action: cmp.action, pcdSha256, pcdSize: cmp.pcdSize };
}

async function collectSyncFileJobs(srcDir, destDir, rel = '') {
  const jobs = [];
  let names = [];
  try {
    names = await fsp.readdir(srcDir);
  } catch {
    return jobs;
  }

  for (const name of names) {
    const relPath = rel ? path.join(rel, name) : name;
    const srcPath = path.join(srcDir, name);
    let st;
    try {
      st = await fsp.stat(srcPath);
    } catch {
      jobs.push({ error: true, relPath });
      continue;
    }

    if (st.isDirectory()) {
      const nested = await collectSyncFileJobs(srcPath, path.join(destDir, name), relPath);
      jobs.push(...nested);
      continue;
    }

    if (!st.isFile() || st.size <= 0) continue;
    jobs.push({
      error: false,
      relPath,
      srcPath,
      destPath: path.join(destDir, name),
    });
  }

  return jobs;
}

const INSPECT_SYNC_IGNORED_FILES = new Set(['视频.mp4']);

function isIgnoredInspectSyncFile(relPath) {
  const base = path.basename(String(relPath || '').replace(/\\/g, '/'));
  return INSPECT_SYNC_IGNORED_FILES.has(base);
}

/** 巡检点云旁路哈希，不单独列出；勾选对应 .pcd 时一并拷贝 */
function isInspectPcdSha256Record(relPath) {
  return path.basename(normalizeInspectRel(relPath)).toLowerCase().endsWith('.pcd.sha256.json');
}

function omitInspectPcdSha256Records(toCopy) {
  return toCopy.filter((file) => !isInspectPcdSha256Record(file.relPath));
}

function withPcdSha256Sidecars(allowRel) {
  if (!(allowRel instanceof Set)) return allowRel;
  const next = new Set();
  for (const raw of allowRel) {
    const rel = normalizeInspectRel(raw);
    if (!rel) continue;
    next.add(rel);
    if (rel.toLowerCase().endsWith('.pcd')) next.add(`${rel}.sha256.json`);
  }
  return next;
}

async function syncInspectTaskDirectory(srcTaskDir, destTaskDir, copyFile, options = {}) {
  const stats = { copied: 0, skipped: 0, failed: 0 };
  await fsp.mkdir(destTaskDir, { recursive: true });

  const allowRel = withPcdSha256Sidecars(
    options.allowRelPaths instanceof Set ? options.allowRelPaths : null,
  );
  let jobs = await collectSyncFileJobs(srcTaskDir, destTaskDir);
  jobs = jobs.filter((job) => job.error || !isIgnoredInspectSyncFile(job.relPath));
  if (allowRel) {
    jobs = jobs.filter((job) => job.error || inspectRelPathAllowed(job.relPath, allowRel));
  }
  if (!jobs.length) return stats;

  const outcomes = await mapLimit(jobs, FILE_SYNC_CONCURRENCY, async (job) => {
    if (job.error) return 'failed';
    await fsp.mkdir(path.dirname(job.destPath), { recursive: true });
    try {
      return await syncFileIfChanged(job.srcPath, job.destPath, copyFile);
    } catch {
      return 'failed';
    }
  });

  for (const outcome of outcomes) {
    if (outcome === 'copied') stats.copied += 1;
    else if (outcome === 'skipped') stats.skipped += 1;
    else stats.failed += 1;
  }

  return stats;
}

/**
 * 对比巡检任务目录中需复制的文件（不写盘）。
 * 相册目录折叠为一项 `相册`，不列出其中的单张 PNG。
 * 点云旁路 `*.pcd.sha256.json` 不单独列出，同步时跟随对应点云拷贝。
 * @returns {{ toCopy: Array<{ relPath: string, action: 'added'|'updated', size: number }>, skipped: number, failed: number }}
 */
async function compareInspectTaskDirectory(srcTaskDir, destTaskDir) {
  const result = { toCopy: [], skipped: 0, failed: 0 };
  const jobs = (await collectSyncFileJobs(srcTaskDir, destTaskDir)).filter(
    (job) => job.error || !isIgnoredInspectSyncFile(job.relPath),
  );
  if (!jobs.length) return result;

  const outcomes = await mapLimit(jobs, FILE_SYNC_CONCURRENCY, async (job) => {
    if (job.error) return { status: 'failed' };
    try {
      const cmp = await compareFileIfChanged(job.srcPath, job.destPath);
      return {
        status: cmp.action === 'skipped' ? 'skipped' : 'copy',
        relPath: normalizeInspectRel(job.relPath),
        action: cmp.action,
        size: cmp.size,
      };
    } catch {
      return { status: 'failed' };
    }
  });

  const toCopy = [];
  for (const outcome of outcomes) {
    if (outcome.status === 'copy') {
      toCopy.push({ relPath: outcome.relPath, action: outcome.action, size: outcome.size });
    } else if (outcome.status === 'skipped') result.skipped += 1;
    else result.failed += 1;
  }
  result.toCopy = omitInspectPcdSha256Records(collapseInspectAlbumChanges(toCopy));

  return result;
}

module.exports = {
  SCENE_SYNC_CONCURRENCY,
  FILE_SYNC_CONCURRENCY,
  INSPECT_ALBUM_DIR,
  mapLimit,
  compareFileIfChanged,
  syncFileIfChanged,
  compareMissionPcdFromSource,
  syncMissionPcdFromSource,
  readPcdSha256Record,
  readPcdSha256Details,
  isRefinedScenePcd,
  writeRefinedBackupSha256Record,
  pcdSha256RecordPath,
  syncInspectTaskDirectory,
  compareInspectTaskDirectory,
  isInspectPcdSha256Record,
  inspectRelPathAllowed,
  isVideoFile,
};
