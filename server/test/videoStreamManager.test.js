'use strict';

const assert = require('assert/strict');
const { test } = require('node:test');
const { waitForUavMediaMtxPathReady, waitUntilUavStreamReady } = require('../features/video/videoStreamManager');

test('waitForUavMediaMtxPathReady returns disabled when MediaMTX is off', async () => {
  const prev = process.env.MEDIAMTX_ENABLED;
  process.env.MEDIAMTX_ENABLED = '0';
  try {
    const result = await waitForUavMediaMtxPathReady({ serialNumber: 'UA-6F04-2407-000001-W' });
    assert.deepEqual(result, { ok: false, reason: 'disabled' });
  } finally {
    if (prev == null) delete process.env.MEDIAMTX_ENABLED;
    else process.env.MEDIAMTX_ENABLED = prev;
  }
});

test('waitUntilUavStreamReady delegates to shared wait helper', async () => {
  const prev = process.env.MEDIAMTX_ENABLED;
  process.env.MEDIAMTX_ENABLED = '0';
  try {
    const result = await waitUntilUavStreamReady({ serialNumber: 'UA-6F04-2407-000001-W' });
    assert.deepEqual(result, { ok: false, reason: 'disabled' });
  } finally {
    if (prev == null) delete process.env.MEDIAMTX_ENABLED;
    else process.env.MEDIAMTX_ENABLED = prev;
  }
});

test('resolveStreamReadyTimeoutMs treats unset or zero env as unlimited', async () => {
  const prevEnabled = process.env.MEDIAMTX_ENABLED;
  const prevTimeout = process.env.VIDEO_STREAM_READY_TIMEOUT_MS;
  process.env.MEDIAMTX_ENABLED = '0';
  delete process.env.VIDEO_STREAM_READY_TIMEOUT_MS;
  try {
    assert.deepEqual(await waitForUavMediaMtxPathReady({ serialNumber: 'UA-6F04-2407-000001-W' }), {
      ok: false,
      reason: 'disabled',
    });
    process.env.VIDEO_STREAM_READY_TIMEOUT_MS = '0';
    assert.deepEqual(await waitForUavMediaMtxPathReady({ serialNumber: 'UA-6F04-2407-000001-W' }), {
      ok: false,
      reason: 'disabled',
    });
  } finally {
    if (prevEnabled == null) delete process.env.MEDIAMTX_ENABLED;
    else process.env.MEDIAMTX_ENABLED = prevEnabled;
    if (prevTimeout == null) delete process.env.VIDEO_STREAM_READY_TIMEOUT_MS;
    else process.env.VIDEO_STREAM_READY_TIMEOUT_MS = prevTimeout;
  }
});
