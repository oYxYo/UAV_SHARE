'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const express = require('express');
const request = require('supertest');
const { mountBleRoutes } = require('../features/ble/bleRoutes');
const { createAuthMiddleware } = require('../core/httpMiddleware');
const { mountLocalStorageRoutes } = require('../features/local-storage/localStorageRoutes');
const { requestValidationMiddleware } = require('../core/requestValidation');

test('request validation exposes parsed Express 5 query values', async () => {
  const app = express();
  app.use(requestValidationMiddleware);
  app.get('/uav/mapping/check-name', (req, res) => {
    res.json({ mapName: req.query.mapName });
  });

  const response = await request(app)
    .get('/uav/mapping/check-name')
    .query({ mapName: '  测试地图  ' });

  assert.equal(response.status, 200);
  assert.equal(response.body.mapName, '测试地图');
});

test('request validation accepts mapping snapshot taskId', async () => {
  const app = express();
  app.use(requestValidationMiddleware);
  app.get('/uav/mapping/:taskId/snapshot', (req, res) => {
    res.json({ taskId: req.params.taskId });
  });

  const ok = await request(app).get('/uav/mapping/TASK_MAPPING_SNAP1/snapshot');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.taskId, 'TASK_MAPPING_SNAP1');

  const bad = await request(app).get('/uav/mapping/not%20valid/snapshot');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_request');
});

test('auth middleware guards UAV POST routes', async () => {
  const app = express();
  app.use(createAuthMiddleware('secret-token'));
  app.post('/uav/action', (_req, res) => res.json({ ok: true }));

  const unauthorized = await request(app).post('/uav/action');
  assert.equal(unauthorized.status, 401);

  const authorized = await request(app)
    .post('/uav/action')
    .set('Authorization', 'Bearer secret-token');
  assert.equal(authorized.status, 200);
  assert.equal(authorized.body.ok, true);
});

test('auth middleware guards UAV GET detail when token configured', async () => {
  const app = express();
  app.use(createAuthMiddleware('secret-token'));
  app.get('/uav/detail', (_req, res) => res.json({ ok: true }));
  app.get('/health', (_req, res) => res.json({ ok: true }));

  const blocked = await request(app).get('/uav/detail');
  assert.equal(blocked.status, 401);

  const health = await request(app).get('/health');
  assert.equal(health.status, 200);

  const allowed = await request(app)
    .get('/uav/detail')
    .set('Authorization', 'Bearer secret-token');
  assert.equal(allowed.status, 200);
});

test('local storage routes list directories and stream PCD files', async () => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'local-storage-routes-'));
  const pcdPath = path.join(root, 'sample.pcd');
  await fs.promises.writeFile(pcdPath, 'PCD DATA', 'utf8');

  try {
    const app = express();
    mountLocalStorageRoutes(app);

    const list = await request(app).get('/local/storage/list').query({ dir: root });
    assert.equal(list.status, 200);
    assert.equal(list.body.data.currentPath, root);
    assert.ok(list.body.data.entries.some((entry) => entry.name === 'sample.pcd'));

    const pcd = await request(app).get('/local/storage/pcd').query({ path: pcdPath });
    assert.equal(pcd.status, 200);
    assert.match(pcd.headers['content-type'], /application\/octet-stream/);
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});

test('BLE routes delegate to the provision manager', async () => {
  const calls = [];
  const bleProvisionManager = {
    wifiSsid: 'default-ssid',
    wifiPassword: 'default-password',
    getStatus() {
      return { enabled: true, devices: [{ address: 'device-1' }] };
    },
    async scan() {
      calls.push({ type: 'scan' });
      return { type: 'scan_complete', count: 1 };
    },
    async provision(options) {
      calls.push({ type: 'provision', options });
      return { type: 'provision_result', ok: true };
    },
  };
  const app = express();
  app.use(express.json());
  mountBleRoutes(app, { bleProvisionManager });

  const scan = await request(app).post('/uav/ble/scan').send({});
  assert.equal(scan.status, 200);
  assert.equal(scan.body.data.count, 1);
  assert.equal(scan.body.data.devices.length, 1);

  const provision = await request(app)
    .post('/uav/ble/provision')
    .send({ address: 'device-1' });
  assert.equal(provision.status, 200);
  assert.deepEqual(calls[1], {
    type: 'provision',
    options: {
      address: 'device-1',
      ssid: 'default-ssid',
      password: 'default-password',
      security: undefined,
    },
  });

  const suggest = await request(app).get('/uav/ble/wifi-suggest');
  assert.equal(suggest.status, 200);
  assert.equal(suggest.body.data.defaultSsid, 'default-ssid');
  assert.equal(suggest.body.data.hasDefaultPassword, true);
  assert.equal(Object.prototype.hasOwnProperty.call(suggest.body.data, 'hostSsid'), true);
});
