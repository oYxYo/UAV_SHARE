'use strict';

const fs = require('fs');
const fsp = fs.promises;

async function readFilePrefix(filePath, bytes = 8192) {
  const fd = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(bytes);
    const { bytesRead: read } = await fd.read(buf, 0, bytes, 0);
    return buf.slice(0, read);
  } finally {
    await fd.close();
  }
}

async function hasValidPcdStructure(filePath) {
  const text = (await readFilePrefix(filePath, 8192)).toString('utf8');
  return (
    /^VERSION[ \t]+\S+/m.test(text) &&
    /^FIELDS[ \t]+.+/m.test(text) &&
    /^POINTS[ \t]+\d+/m.test(text) &&
    /^DATA[ \t]+(ascii|binary|binary_compressed)/mi.test(text)
  );
}

const PCD_MIMES = new Set(['', 'application/octet-stream', 'application/pcd', 'model/x.pcd', 'text/plain']);

function isAllowedPcdMime(mimeRaw) {
  return PCD_MIMES.has(String(mimeRaw || '').toLowerCase());
}

module.exports = { hasValidPcdStructure, isAllowedPcdMime };
