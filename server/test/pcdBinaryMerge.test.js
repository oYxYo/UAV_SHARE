const assert = require('assert/strict');
const { test } = require('node:test');
const {
  appendPcdBinaryChunk,
  buildMergedPcdBinaryBuffer,
  createPcdBinaryMergeState,
  mergePcdChunkBuffers,
  parseBinaryPcdChunkBuffer,
  parsePcdHeaderNumberList,
  parsePcdHeaderValue,
} = require('../features/pointcloud/pcdBinaryMerge');

function makeBinaryPcd({
  fields = ['x', 'y', 'z'],
  sizes = [4, 4, 4],
  types = ['F', 'F', 'F'],
  counts,
  points = 1,
  payload,
  dataType = 'binary',
  includeData = true,
  includeFields = true,
} = {}) {
  const effectiveCounts = counts || new Array(fields.length).fill(1);
  const pointStep = sizes.reduce((sum, size, index) => sum + size * effectiveCounts[index], 0);
  const body = payload || Buffer.alloc(pointStep * points, 0x2a);
  const lines = [
    'VERSION .7',
    includeFields ? `FIELDS ${fields.join(' ')}` : null,
    `SIZE ${sizes.join(' ')}`,
    `TYPE ${types.join(' ')}`,
    counts ? `COUNT ${counts.join(' ')}` : null,
    `WIDTH ${points}`,
    'HEIGHT 1',
    `POINTS ${points}`,
    includeData ? `DATA ${dataType}` : null,
  ].filter(Boolean);
  return Buffer.concat([Buffer.from(`${lines.join('\n')}\n`, 'ascii'), body]);
}

function splitPcd(buffer) {
  const dataLineIndex = buffer.indexOf(Buffer.from('DATA binary\n', 'ascii'));
  const payloadOffset = dataLineIndex + Buffer.byteLength('DATA binary\n');
  return {
    header: buffer.subarray(0, payloadOffset).toString('ascii'),
    payload: buffer.subarray(payloadOffset),
  };
}

test('header helpers parse values, number lists, and fallbacks', () => {
  const header = 'VERSION .7\nSIZE 4 4 nope 8\n';
  assert.equal(parsePcdHeaderValue(header, 'version'), '.7');
  assert.equal(parsePcdHeaderValue(header, 'FIELDS'), '');
  assert.deepEqual(parsePcdHeaderNumberList(header, 'SIZE'), [4, 4, 8]);
  assert.deepEqual(parsePcdHeaderNumberList(header, 'COUNT', [1]), [1]);
});

test('parseBinaryPcdChunkBuffer parses a valid binary chunk', () => {
  const payload = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const parsed = parseBinaryPcdChunkBuffer(
    makeBinaryPcd({
      fields: ['x', 'intensity'],
      sizes: [4, 2],
      types: ['F', 'U'],
      counts: [1, 2],
      points: 1,
      payload: Buffer.concat([payload, Buffer.from([99])]),
    }),
  );

  assert.ok(parsed);
  assert.equal(parsed.schemaKey, 'x intensity|4 2|F U|1 2');
  assert.equal(parsed.version, '.7');
  assert.equal(parsed.viewpoint, '0 0 0 1 0 0 0');
  assert.equal(parsed.points, 1);
  assert.deepEqual(parsed.binaryData, payload);
});

test('parseBinaryPcdChunkBuffer rejects non-binary and malformed chunks', async (t) => {
  const valid = makeBinaryPcd();
  const cases = [
    ['non-buffer', 'not a buffer'],
    ['empty', Buffer.alloc(0)],
    ['ascii data', makeBinaryPcd({ dataType: 'ascii' })],
    ['missing DATA', makeBinaryPcd({ includeData: false })],
    ['missing FIELDS', makeBinaryPcd({ includeFields: false })],
    [
      'truncated payload',
      valid.subarray(0, valid.length - 1),
    ],
    [
      'field-size mismatch',
      makeBinaryPcd({ fields: ['x', 'y'], sizes: [4], types: ['F', 'F'] }),
    ],
    [
      'field-type mismatch',
      makeBinaryPcd({ fields: ['x', 'y'], sizes: [4, 4], types: ['F'] }),
    ],
  ];

  for (const [name, input] of cases) {
    await t.test(name, () => {
      assert.equal(parseBinaryPcdChunkBuffer(input), null);
    });
  }
});

test('append and build merge two binary chunks without mutating prior state', () => {
  const firstPayload = Buffer.alloc(12, 0x11);
  const secondPayload = Buffer.alloc(24, 0x22);
  const first = parseBinaryPcdChunkBuffer(makeBinaryPcd({ payload: firstPayload }));
  const second = parseBinaryPcdChunkBuffer(
    makeBinaryPcd({ points: 2, payload: secondPayload }),
  );
  const empty = createPcdBinaryMergeState(first);
  const afterFirst = appendPcdBinaryChunk(empty, first);
  const afterSecond = appendPcdBinaryChunk(afterFirst.state, second);

  assert.equal(empty.totalPoints, 0);
  assert.deepEqual(empty.chunks, []);
  assert.equal(afterFirst.schemaReset, false);
  assert.equal(afterFirst.state.totalPoints, 1);
  assert.equal(afterSecond.schemaReset, false);
  assert.equal(afterSecond.state.totalPoints, 3);
  assert.equal(afterFirst.state.totalPoints, 1);

  const merged = splitPcd(buildMergedPcdBinaryBuffer(afterSecond.state));
  assert.match(merged.header, /^WIDTH 3$/m);
  assert.match(merged.header, /^POINTS 3$/m);
  assert.deepEqual(merged.payload, Buffer.concat([firstPayload, secondPayload]));
});

test('mergePcdChunkBuffers concatenates binary chunks and resets on schema change', () => {
  const firstPayload = Buffer.alloc(12, 0x11);
  const secondPayload = Buffer.alloc(24, 0x22);
  const first = makeBinaryPcd({ payload: firstPayload });
  const second = makeBinaryPcd({ points: 2, payload: secondPayload });
  const merged = mergePcdChunkBuffers([first, second]);
  assert.equal(merged.kind, 'merged');
  assert.equal(merged.schemaReset, false);
  const split = splitPcd(merged.buffer);
  assert.match(split.header, /^POINTS 3$/m);
  assert.deepEqual(split.payload, Buffer.concat([firstPayload, secondPayload]));

  const intensity = makeBinaryPcd({
    fields: ['x', 'y', 'z', 'intensity'],
    sizes: [4, 4, 4, 4],
    types: ['F', 'F', 'F', 'F'],
    payload: Buffer.alloc(16, 0x33),
  });
  const reset = mergePcdChunkBuffers([first, intensity]);
  assert.equal(reset.kind, 'merged');
  assert.equal(reset.schemaReset, true);
  assert.match(splitPcd(reset.buffer).header, /^POINTS 1$/m);
});

test('mergePcdChunkBuffers uses the latest raw fallback after unparsed chunks', () => {
  const raw = Buffer.from('not-pcd');
  const binary = makeBinaryPcd({ payload: Buffer.alloc(12, 0x44) });
  assert.deepEqual(mergePcdChunkBuffers([binary, raw]), {
    kind: 'raw',
    buffer: raw,
    schemaReset: false,
  });
  const afterRaw = mergePcdChunkBuffers([raw, binary]);
  assert.equal(afterRaw.kind, 'merged');
  assert.match(splitPcd(afterRaw.buffer).header, /^POINTS 1$/m);
  assert.equal(mergePcdChunkBuffers([]).kind, 'empty');
});

test('append resets accumulated chunks when the schema changes', () => {
  const xyz = parseBinaryPcdChunkBuffer(makeBinaryPcd());
  const xyziPayload = Buffer.alloc(16, 0x33);
  const xyzi = parseBinaryPcdChunkBuffer(
    makeBinaryPcd({
      fields: ['x', 'y', 'z', 'intensity'],
      sizes: [4, 4, 4, 4],
      types: ['F', 'F', 'F', 'F'],
      payload: xyziPayload,
    }),
  );
  const initial = appendPcdBinaryChunk(undefined, xyz);
  const reset = appendPcdBinaryChunk(initial.state, xyzi);

  assert.equal(reset.schemaReset, true);
  assert.equal(reset.state.totalPoints, 1);
  assert.equal(reset.state.chunks.length, 1);
  assert.deepEqual(splitPcd(buildMergedPcdBinaryBuffer(reset.state)).payload, xyziPayload);
});
