'use strict';

const assert = require('assert/strict');
const { test } = require('node:test');
const {
  parseNetshWlanInterfaces,
  resolveProvisionCredentials,
  getHostWifiSsid,
} = require('../features/ble/hostWifi');

test('parseNetshWlanInterfaces reads English connected SSID', () => {
  const ssid = parseNetshWlanInterfaces(`
There is 1 interface on the system:

    Name                   : Wi-Fi
    State                  : connected
    SSID                   : Factory-WiFi
    BSSID                  : aa:bb:cc:dd:ee:ff
`);
  assert.equal(ssid, 'Factory-WiFi');
});

test('parseNetshWlanInterfaces reads Chinese connected SSID', () => {
  const ssid = parseNetshWlanInterfaces(`
系统上有 1 个接口:

    名称                   : WLAN
    状态                   : 已连接
    SSID                   : 办公室网络
    BSSID                  : aa:bb:cc:dd:ee:ff
`);
  assert.equal(ssid, '办公室网络');
});

test('resolveProvisionCredentials falls back to env defaults', () => {
  assert.deepEqual(
    resolveProvisionCredentials({}, { ssid: 'EnvNet', password: 'secret' }),
    { ssid: 'EnvNet', password: 'secret' },
  );
  assert.deepEqual(
    resolveProvisionCredentials({ ssid: 'UserNet' }, { ssid: 'EnvNet', password: 'secret' }),
    { ssid: 'UserNet', password: 'secret' },
  );
  assert.deepEqual(
    resolveProvisionCredentials(
      { ssid: 'UserNet', password: 'typed' },
      { ssid: 'EnvNet', password: 'secret' },
    ),
    { ssid: 'UserNet', password: 'typed' },
  );
  assert.deepEqual(
    resolveProvisionCredentials(
      { ssid: 'OpenNet', password: '' },
      { ssid: 'EnvNet', password: 'secret' },
    ),
    { ssid: 'OpenNet', password: '' },
  );
});

test('getHostWifiSsid uses injected netsh output', async () => {
  const ssid = await getHostWifiSsid({
    force: true,
    execFileAsync: async () => ({
      stdout: 'State : connected\nSSID : Injected-SSID\n',
    }),
  });
  assert.equal(ssid, 'Injected-SSID');
});
