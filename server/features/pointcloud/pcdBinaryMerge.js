'use strict';

function parsePcdHeaderValue(headerText, key) {
  const pattern = new RegExp(`^${key}[ \\t]+(.+)$`, 'im');
  const match = pattern.exec(headerText);
  return match ? String(match[1] || '').trim() : '';
}

function parsePcdHeaderNumberList(headerText, key, fallback = []) {
  const raw = parsePcdHeaderValue(headerText, key);
  if (!raw) return fallback;
  const list = raw
    .split(/\s+/)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value));
  return list.length > 0 ? list : fallback;
}

function parseBinaryPcdChunkBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  const text = buffer.toString('ascii');
  const dataLineMatch = /^DATA[ \t]+([a-z_]+)[ \t]*$/im.exec(text);
  if (!dataLineMatch) return null;

  const dataType = String(dataLineMatch[1] || '').toLowerCase();
  if (dataType !== 'binary') return null;

  const dataLineIdx = Number(dataLineMatch.index || 0);
  let headerEnd = buffer.indexOf(0x0a, dataLineIdx);
  if (headerEnd === -1) headerEnd = buffer.length;
  else headerEnd += 1;
  if (headerEnd >= buffer.length) return null;

  const headerText = buffer.subarray(0, headerEnd).toString('ascii');
  const fieldsRaw = parsePcdHeaderValue(headerText, 'FIELDS');
  const typeRaw = parsePcdHeaderValue(headerText, 'TYPE');
  if (!fieldsRaw || !typeRaw) return null;

  const fields = fieldsRaw.split(/\s+/).filter(Boolean);
  const types = typeRaw.split(/\s+/).filter(Boolean);
  const sizes = parsePcdHeaderNumberList(headerText, 'SIZE');
  const countsRaw = parsePcdHeaderNumberList(headerText, 'COUNT');
  if (fields.length === 0 || sizes.length === 0 || types.length === 0) return null;
  if (fields.length !== sizes.length || fields.length !== types.length) return null;

  const counts = countsRaw.length === fields.length ? countsRaw : new Array(fields.length).fill(1);
  const pointStep = sizes.reduce((acc, size, index) => acc + size * counts[index], 0);
  const pointsRaw = Number(parsePcdHeaderValue(headerText, 'POINTS'));
  const points = Number.isFinite(pointsRaw) && pointsRaw > 0 ? Math.trunc(pointsRaw) : 0;
  if (pointStep <= 0 || points <= 0) return null;

  const expectedBytes = points * pointStep;
  const dataPayload = buffer.subarray(headerEnd);
  if (dataPayload.length < expectedBytes) return null;

  return {
    schemaKey: `${fields.join(' ')}|${sizes.join(' ')}|${types.join(' ')}|${counts.join(' ')}`,
    version: parsePcdHeaderValue(headerText, 'VERSION') || '0.7',
    viewpoint: parsePcdHeaderValue(headerText, 'VIEWPOINT') || '0 0 0 1 0 0 0',
    fields,
    sizes,
    types,
    counts,
    points,
    binaryData: dataPayload.subarray(0, expectedBytes),
  };
}

function createPcdBinaryMergeState(parsedChunk) {
  return {
    schemaKey: parsedChunk.schemaKey,
    version: parsedChunk.version,
    viewpoint: parsedChunk.viewpoint,
    fields: [...parsedChunk.fields],
    sizes: [...parsedChunk.sizes],
    types: [...parsedChunk.types],
    counts: [...parsedChunk.counts],
    totalPoints: 0,
    chunks: [],
  };
}

function appendPcdBinaryChunk(state, parsedChunk) {
  const schemaReset = Boolean(state && state.schemaKey !== parsedChunk.schemaKey);
  const baseState =
    !state || schemaReset ? createPcdBinaryMergeState(parsedChunk) : state;
  return {
    schemaReset,
    state: {
      ...baseState,
      totalPoints: baseState.totalPoints + parsedChunk.points,
      chunks: [...baseState.chunks, parsedChunk.binaryData],
    },
  };
}

function buildMergedPcdBinaryBuffer(state) {
  const header = [
    '# .PCD v0.7 - Point Cloud Data file format',
    `VERSION ${state.version}`,
    `FIELDS ${state.fields.join(' ')}`,
    `SIZE ${state.sizes.join(' ')}`,
    `TYPE ${state.types.join(' ')}`,
    `COUNT ${state.counts.join(' ')}`,
    `WIDTH ${state.totalPoints}`,
    'HEIGHT 1',
    `VIEWPOINT ${state.viewpoint}`,
    `POINTS ${state.totalPoints}`,
    'DATA binary',
    '',
  ].join('\n');

  return Buffer.concat([Buffer.from(header, 'ascii'), Buffer.concat(state.chunks)]);
}

function mergePcdChunkBuffers(buffers = []) {
  let state = null;
  let rawOverride = null;
  let schemaReset = false;
  for (const buffer of buffers) {
    const parsed = parseBinaryPcdChunkBuffer(buffer);
    if (!parsed) {
      state = null;
      rawOverride = Buffer.isBuffer(buffer) ? buffer : null;
      continue;
    }
    rawOverride = null;
    const appended = appendPcdBinaryChunk(state, parsed);
    if (appended.schemaReset) schemaReset = true;
    state = appended.state;
  }
  if (Buffer.isBuffer(rawOverride)) {
    return { kind: 'raw', buffer: rawOverride, schemaReset };
  }
  if (!state || state.totalPoints <= 0) {
    return { kind: 'empty', buffer: null, schemaReset };
  }
  return { kind: 'merged', buffer: buildMergedPcdBinaryBuffer(state), schemaReset };
}

module.exports = {
  appendPcdBinaryChunk,
  buildMergedPcdBinaryBuffer,
  createPcdBinaryMergeState,
  mergePcdChunkBuffers,
  parseBinaryPcdChunkBuffer,
  parsePcdHeaderNumberList,
  parsePcdHeaderValue,
};
