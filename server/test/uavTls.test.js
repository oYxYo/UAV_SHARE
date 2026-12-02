'use strict';

const assert = require('assert/strict');
const { test } = require('node:test');
const {
  verifyUavPeerCert,
  normalizeSecureMode,
  normalizePeerSerial,
} = require('../features/uav/uavTls');

const SN = 'UA-TEST-2407-008096-M';

test('normalizeSecureMode accepts off/tls only', () => {
  assert.equal(normalizeSecureMode('tls'), 'tls');
  assert.equal(normalizeSecureMode('OFF'), 'off');
  assert.equal(normalizeSecureMode('nope', 'tls'), 'tls');
});

test('normalizePeerSerial reads CN and URN SAN', () => {
  assert.equal(
    normalizePeerSerial({
      subject: { CN: SN },
      subjectaltname: `URI:urn:uav:sn:${SN}`,
    }),
    SN,
  );
});

test('verifyUavPeerCert rejects mismatch and revoked entries', () => {
  const peer = {
    subject: { CN: SN },
    subjectaltname: `DNS:${SN}`,
    valid_to: new Date(Date.now() + 86400000).toUTCString(),
    ext_key_usage: ['serverAuth'],
    serialNumber: 'FF',
  };
  assert.equal(verifyUavPeerCert(peer, { expectedSerial: SN }).ok, true);
  assert.equal(
    verifyUavPeerCert(peer, { expectedSerial: 'UA-TEST-2407-008097-2' }).reason,
    'cert_mismatch',
  );
  assert.equal(
    verifyUavPeerCert(peer, {
      expectedSerial: SN,
      denylist: { serialNumbers: new Set([SN]), certSerials: new Set() },
    }).reason,
    'cert_revoked',
  );
});
