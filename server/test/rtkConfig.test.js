'use strict';

const assert = require('assert/strict');
const { test } = require('node:test');
const {
  RTK_CONFIG_TASK_PREFIX,
  assertRtkConfigPreconditions,
  newRtkConfigTaskId,
  parseRtkConfigBody,
  rtkConfigLogParams,
} = require('../features/uav/rtkConfig');

const validBody = {
  ip: '10.6.234.75',
  port: '18071',
  host: '120.253.239.161',
  servicePort: 8002,
  mountpoint: 'RTCM33_GRCEJ',
  username: 'example-account',
  password: 'example-password',
  tls: false,
};

test('parseRtkConfigBody accepts a manual RTK service and keeps the password', () => {
  const parsed = parseRtkConfigBody(validBody);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.host, '120.253.239.161');
  assert.equal(parsed.value.servicePort, 8002);
  assert.equal(parsed.value.password, 'example-password');
  assert.equal(parsed.value.tls, false);
});

test('parseRtkConfigBody defaults omitted tls to false and rejects credential placeholders', () => {
  const parsed = parseRtkConfigBody({ ...validBody, tls: undefined });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.tls, false);

  assert.equal(parseRtkConfigBody({ ...validBody, host: 'http://120.253.239.161' }).ok, false);
  assert.equal(parseRtkConfigBody({ ...validBody, host: '120.253.239.161:8002' }).ok, false);
  assert.equal(parseRtkConfigBody({ ...validBody, password: '******' }).error, 'invalid_rtk_password');
  assert.equal(parseRtkConfigBody({ ...validBody, username: '******' }).error, 'invalid_rtk_username');
  assert.equal(parseRtkConfigBody({ ...validBody, servicePort: 0 }).error, 'invalid_rtk_port');
});

test('RTK config is allowed only while disarmed and idle', () => {
  assert.deepEqual(
    assertRtkConfigPreconditions({
      hasState: true,
      flightMode: 'unready',
      missionState: 'no_mission',
      busy: false,
    }),
    { ok: true },
  );
  assert.equal(
    assertRtkConfigPreconditions({
      hasState: true,
      flightMode: 'ready',
      missionState: 'no_mission',
      busy: false,
    }).error,
    'uav_unlocked',
  );
  assert.equal(
    assertRtkConfigPreconditions({
      hasState: true,
      flightMode: 'unready',
      missionState: 'inspecting',
      busy: false,
    }).error,
    'uav_mission_active',
  );
  assert.equal(assertRtkConfigPreconditions({ hasState: false, busy: false }).error, 'uav_state_unknown');
});

test('flight log params and task ids omit credentials', () => {
  const params = rtkConfigLogParams({
    host: 'ntrip.example.com',
    servicePort: 8001,
    mountpoint: 'RTCM32_GGB',
    username: 'secret-user',
    password: 'secret-pass',
    tls: true,
  });
  assert.deepEqual(params, {
    host: 'ntrip.example.com',
    port: 8001,
    mountpoint: 'RTCM32_GGB',
    tls: true,
  });
  assert.equal(JSON.stringify(params).includes('secret'), false);

  const taskId = newRtkConfigTaskId(() => 0.123456789);
  assert.equal(taskId.startsWith(RTK_CONFIG_TASK_PREFIX), true);
  assert.notEqual(taskId, RTK_CONFIG_TASK_PREFIX);
});
