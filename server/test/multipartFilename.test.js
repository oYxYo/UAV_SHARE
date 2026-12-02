'use strict';

const assert = require('assert/strict');
const { test } = require('node:test');
const { decodeMultipartFilename } = require('../features/library/multipartFilename');

test('decodes a browser UTF-8 filename that busboy read as latin1', () => {
  const name = '园区东门_loop_2026-12-02_150034.route.json';
  const mojibake = Buffer.from(name, 'utf8').toString('latin1');
  assert.notEqual(mojibake, name);
  assert.equal(decodeMultipartFilename(mojibake), name);
});

test('leaves ASCII and already-decoded Unicode filenames unchanged', () => {
  assert.equal(decodeMultipartFilename('door_loop.route.json'), 'door_loop.route.json');
  assert.equal(decodeMultipartFilename('园区东门_loop.route.json'), '园区东门_loop.route.json');
  assert.equal(decodeMultipartFilename('café.pcd'), 'café.pcd');
});

test('leaves byte sequences that are not UTF-8 unchanged', () => {
  const raw = `loop${String.fromCharCode(0xff)}.route.json`;
  assert.equal(decodeMultipartFilename(raw), raw);
});
