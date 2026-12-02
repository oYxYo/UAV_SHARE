'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildSerialNumber,
  computeCheckDigit,
  isValidSerialNumber,
  normalizeSerialNumber,
} = require('../features/uav/uavSerial');

test('buildSerialNumber produces valid SN with separators', () => {
  const sn = buildSerialNumber({ pp: 'UA', mmmm: '6F04', yymm: '2407', nnnnnn: 1 });
  assert.equal(sn.length, 21);
  assert.match(sn, /^UA-6F04-2407-000001-[0-9A-Z]$/);
  assert.equal(isValidSerialNumber(sn), true);
});

test('normalizeSerialNumber accepts compact form', () => {
  const sn = buildSerialNumber({ pp: 'UA', mmmm: '6F04', yymm: '2407', nnnnnn: 2 });
  const compact = sn.replace(/-/g, '');
  assert.equal(normalizeSerialNumber(compact), sn);
  assert.equal(normalizeSerialNumber(sn.toLowerCase()), sn);
});

test('rejects bad month / bad check digit', () => {
  assert.equal(isValidSerialNumber('UA-6F04-2413-000001-0'), false);
  const good = buildSerialNumber({ pp: 'UA', mmmm: '6F04', yymm: '2407', nnnnnn: 3 });
  const badCheck = `${good.slice(0, -1)}${good.endsWith('0') ? '1' : '0'}`;
  assert.equal(isValidSerialNumber(badCheck), false);
});

test('computeCheckDigit is stable', () => {
  assert.equal(computeCheckDigit('UA6F042407000001'), computeCheckDigit('UA6F042407000001'));
});
