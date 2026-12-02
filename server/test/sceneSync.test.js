'use strict';

const assert = require('assert/strict');
const { test } = require('node:test');
const { uavNetworkDataRoot, uavNetworkSceneRoot } = require('../features/scene/sceneSync');

test('UAV network share paths use UNC uav_data root', () => {
  assert.equal(uavNetworkDataRoot('10.6.209.8'), '\\\\10.6.209.8\\uav_data');
  assert.equal(uavNetworkSceneRoot('10.6.209.8'), '\\\\10.6.209.8\\uav_data\\scenes');
});
