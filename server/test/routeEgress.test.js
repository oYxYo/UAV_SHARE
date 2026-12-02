'use strict';

const assert = require('assert/strict');
const { test } = require('node:test');
const {
  classifyRouteMedium,
  isSafeRouteTarget,
  lookupRouteEgress,
  parseRouteEgressStdout,
} = require('../features/scene/routeEgress');

test('classifyRouteMedium distinguishes ethernet and wifi adapters', () => {
  assert.equal(classifyRouteMedium({ mediaType: '802.3', physicalMedium: '802.3', interfaceAlias: '以太网' }), 'ethernet');
  assert.equal(
    classifyRouteMedium({ mediaType: 'Native802.11', physicalMedium: 'Native802.11', interfaceAlias: 'WLAN' }),
    'wifi',
  );
  assert.equal(classifyRouteMedium({ interfaceAlias: '以太网 2' }), 'ethernet');
  assert.equal(classifyRouteMedium({ interfaceAlias: 'Wi-Fi' }), 'wifi');
  assert.equal(classifyRouteMedium({}), 'none');
});

test('isSafeRouteTarget accepts ipv4 and rejects shell metacharacters', () => {
  assert.equal(isSafeRouteTarget('10.6.234.75'), true);
  assert.equal(isSafeRouteTarget('10.6.234.999'), false);
  assert.equal(isSafeRouteTarget('10.6.234.75; Remove-Item'), false);
});

test('parseRouteEgressStdout reads powershell json and utf-16 output', () => {
  const parsed = parseRouteEgressStdout(
    Buffer.from('{"interfaceAlias":"以太网","mediaType":"802.3","physicalMedium":"802.3"}', 'utf8'),
  );
  assert.deepEqual(parsed, { kind: 'ethernet', interfaceAlias: '以太网' });

  const utf16 = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from('{"kind":"none"}', 'utf16le'),
  ]);
  assert.deepEqual(parseRouteEgressStdout(utf16), { kind: 'none', interfaceAlias: null });
});

test('lookupRouteEgress uses injected command output', async () => {
  const egress = await lookupRouteEgress('10.6.234.75', {
    force: true,
    execFileAsync: async (_file, _args, options) => {
      assert.equal(options.env.UAV_ROUTE_IP, '10.6.234.75');
      return {
        stdout: Buffer.from(
          '{"interfaceAlias":"WLAN","mediaType":"Native802.11","physicalMedium":"Native802.11"}',
          'utf8',
        ),
      };
    },
  });
  assert.deepEqual(egress, { kind: 'wifi', interfaceAlias: 'WLAN' });
});

test('lookupRouteEgress reports unknown when the command fails', async () => {
  const egress = await lookupRouteEgress('10.6.234.75', {
    force: true,
    execFileAsync: async () => {
      throw new Error('timeout');
    },
  });
  assert.deepEqual(egress, { kind: 'unknown', interfaceAlias: null });
});
