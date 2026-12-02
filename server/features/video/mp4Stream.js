'use strict';

const fs = require('fs');
const fsp = require('fs').promises;

/**
 * Stream an MP4 with optional HTTP Range support for browser <video> seeking.
 * @returns {{ ok: true } | { ok: false, status: number, error: string }}
 */
async function streamMp4FileWithRange(req, res, filePath) {
  const stat = await fsp.stat(filePath);
  if (!stat.isFile()) {
    return { ok: false, status: 404, error: 'video_not_found' };
  }

  const totalSize = stat.size;
  const range = req.headers.range;
  if (!range) {
    res.status(200);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(totalSize));
    res.setHeader('Accept-Ranges', 'bytes');
    fs.createReadStream(filePath).pipe(res);
    return { ok: true };
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!match) {
    return { ok: false, status: 416, error: 'invalid_range' };
  }
  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Number(match[2]) : totalSize - 1;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end < start ||
    start >= totalSize ||
    end >= totalSize
  ) {
    return { ok: false, status: 416, error: 'range_not_satisfiable' };
  }

  const chunkSize = end - start + 1;
  res.status(206);
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Content-Length', String(chunkSize));
  res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
  res.setHeader('Accept-Ranges', 'bytes');
  fs.createReadStream(filePath, { start, end }).pipe(res);
  return { ok: true };
}

module.exports = { streamMp4FileWithRange };
