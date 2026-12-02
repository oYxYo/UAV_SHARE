'use strict';

const fs = require('fs');
const readline = require('readline');

const MAX_HEADER_BYTES = 2 * 1024 * 1024;

function headerValue(headerText, key) {
  const match = new RegExp(`^${key}[ \\t]+(.+)$`, 'im').exec(headerText);
  return match ? String(match[1] || '').trim() : '';
}

function numberList(headerText, key) {
  return headerValue(headerText, key)
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
}

async function readPcdHeader(filePath) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    let buffer = Buffer.alloc(0);
    let position = 0;
    while (buffer.length < MAX_HEADER_BYTES) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, MAX_HEADER_BYTES - buffer.length));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      if (bytesRead <= 0) break;
      position += bytesRead;
      buffer = Buffer.concat([buffer, chunk.subarray(0, bytesRead)]);
      const text = buffer.toString('ascii');
      const match = /^DATA[ \t]+([a-z_]+)[ \t]*\r?$/im.exec(text);
      if (!match) continue;
      const lineEnd = buffer.indexOf(0x0a, match.index);
      const dataOffset = lineEnd === -1 ? buffer.length : lineEnd + 1;
      return {
        headerText: buffer.subarray(0, dataOffset).toString('ascii'),
        dataOffset,
        dataMode: String(match[1] || '').toLowerCase(),
      };
    }
  } finally {
    await handle.close();
  }
  throw Object.assign(new Error('PCD DATA header not found'), { code: 'pcd_unsupported' });
}

function parseLayout(headerText) {
  const fields = headerValue(headerText, 'FIELDS').split(/\s+/).filter(Boolean);
  const sizes = numberList(headerText, 'SIZE');
  const types = headerValue(headerText, 'TYPE').split(/\s+/).filter(Boolean);
  const rawCounts = numberList(headerText, 'COUNT');
  const counts = rawCounts.length === fields.length ? rawCounts : fields.map(() => 1);
  if (
    fields.length === 0 ||
    sizes.length !== fields.length ||
    types.length !== fields.length ||
    counts.length !== fields.length
  ) {
    throw Object.assign(new Error('invalid PCD field layout'), { code: 'pcd_unsupported' });
  }

  const fieldOffsets = [];
  const fieldTokenOffsets = [];
  let pointStep = 0;
  let tokenOffset = 0;
  for (let index = 0; index < fields.length; index += 1) {
    fieldOffsets.push(pointStep);
    fieldTokenOffsets.push(tokenOffset);
    pointStep += sizes[index] * counts[index];
    tokenOffset += counts[index];
  }
  const xyzIndexes = ['x', 'y', 'z'].map((axis) => fields.indexOf(axis));
  if (xyzIndexes.some((index) => index < 0)) {
    throw Object.assign(new Error('PCD must contain x, y and z fields'), { code: 'pcd_unsupported' });
  }
  return { fields, sizes, types, counts, fieldOffsets, fieldTokenOffsets, pointStep, tokenOffset, xyzIndexes };
}

function readScalar(buffer, offset, size, type) {
  const normalized = String(type || '').toUpperCase();
  if (normalized === 'F') {
    if (size === 4) return buffer.readFloatLE(offset);
    if (size === 8) return buffer.readDoubleLE(offset);
  }
  if (normalized === 'I') {
    if (size === 1) return buffer.readInt8(offset);
    if (size === 2) return buffer.readInt16LE(offset);
    if (size === 4) return buffer.readInt32LE(offset);
    if (size === 8) return Number(buffer.readBigInt64LE(offset));
  }
  if (normalized === 'U') {
    if (size === 1) return buffer.readUInt8(offset);
    if (size === 2) return buffer.readUInt16LE(offset);
    if (size === 4) return buffer.readUInt32LE(offset);
    if (size === 8) return Number(buffer.readBigUInt64LE(offset));
  }
  throw Object.assign(new Error(`unsupported PCD scalar ${normalized}${size}`), { code: 'pcd_unsupported' });
}

function createBoundsAccumulator() {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let finitePointCount = 0;
  return {
    add(values) {
      if (!values.every(Number.isFinite)) return;
      finitePointCount += 1;
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], values[axis]);
        max[axis] = Math.max(max[axis], values[axis]);
      }
    },
    result() {
      if (finitePointCount === 0) {
        throw Object.assign(new Error('PCD contains no finite XYZ points'), { code: 'pcd_unsupported' });
      }
      return { min, max, finitePointCount };
    },
  };
}

async function computeBinaryBounds(filePath, dataOffset, layout) {
  const acc = createBoundsAccumulator();
  let carry = Buffer.alloc(0);
  const stream = fs.createReadStream(filePath, { start: dataOffset });
  for await (const chunk of stream) {
    const buffer = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
    const completeBytes = buffer.length - (buffer.length % layout.pointStep);
    for (let pointOffset = 0; pointOffset < completeBytes; pointOffset += layout.pointStep) {
      const xyz = layout.xyzIndexes.map((fieldIndex) =>
        readScalar(
          buffer,
          pointOffset + layout.fieldOffsets[fieldIndex],
          layout.sizes[fieldIndex],
          layout.types[fieldIndex],
        ),
      );
      acc.add(xyz);
    }
    carry = completeBytes < buffer.length ? buffer.subarray(completeBytes) : Buffer.alloc(0);
  }
  return acc.result();
}

async function computeAsciiBounds(filePath, dataOffset, layout) {
  const acc = createBoundsAccumulator();
  const input = fs.createReadStream(filePath, { start: dataOffset, encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    const values = String(line).trim().split(/\s+/);
    if (values.length < layout.tokenOffset) continue;
    acc.add(layout.xyzIndexes.map((index) => Number(values[layout.fieldTokenOffsets[index]])));
  }
  return acc.result();
}

async function computePcdBounds(filePath) {
  const header = await readPcdHeader(filePath);
  const layout = parseLayout(header.headerText);
  if (header.dataMode === 'binary') {
    return computeBinaryBounds(filePath, header.dataOffset, layout);
  }
  if (header.dataMode === 'ascii') {
    return computeAsciiBounds(filePath, header.dataOffset, layout);
  }
  throw Object.assign(new Error(`unsupported PCD DATA mode '${header.dataMode}'`), { code: 'pcd_unsupported' });
}

module.exports = {
  computePcdBounds,
  parseLayout,
  readPcdHeader,
};
