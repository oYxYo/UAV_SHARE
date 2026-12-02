'use strict';

const { getHostWifiSsid, resolveProvisionCredentials } = require('./hostWifi');

function sendBleApiError(res, error) {
  const reason =
    error && (error.reason || error.code || error.message)
      ? String(error.reason || error.code || error.message)
      : 'ble_operation_failed';
  const status =
    reason === 'missing_address' || reason === 'missing_ssid'
      ? 400
      : reason === 'scan_timeout' || reason === 'provision_timeout' || reason === 'timeout'
        ? 504
        : reason === 'sidecar_not_ready' || reason === 'sidecar_not_found'
          ? 503
          : 502;
  return res.status(status).json({ ok: false, error: reason });
}

function mountBleRoutes(app, { bleProvisionManager }) {
  app.get('/uav/ble/status', (_req, res) => {
    res.json({ ok: true, data: bleProvisionManager.getStatus() });
  });

  app.get('/uav/ble/wifi-suggest', async (_req, res) => {
    const hostSsid = await getHostWifiSsid();
    res.json({
      ok: true,
      data: {
        hostSsid: hostSsid || null,
        defaultSsid: bleProvisionManager.wifiSsid || null,
        hasDefaultPassword: Boolean(bleProvisionManager.wifiPassword),
      },
    });
  });

  app.post('/uav/ble/scan', async (_req, res) => {
    try {
      const result = await bleProvisionManager.scan();
      res.json({
        ok: true,
        data: {
          ...result,
          devices: bleProvisionManager.getStatus().devices,
        },
      });
    } catch (error) {
      sendBleApiError(res, error);
    }
  });

  app.post('/uav/ble/provision', async (req, res) => {
    const body = req.body || {};
    try {
      const { ssid, password } = resolveProvisionCredentials(body, {
        ssid: bleProvisionManager.wifiSsid,
        password: bleProvisionManager.wifiPassword,
      });
      const result = await bleProvisionManager.provision({
        address: body.address,
        ssid,
        password,
        security: body.security,
      });
      res.json({ ok: true, data: result });
    } catch (error) {
      sendBleApiError(res, error);
    }
  });
}

module.exports = {
  mountBleRoutes,
  sendBleApiError,
};
