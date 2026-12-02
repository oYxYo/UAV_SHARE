'use strict';

const path = require('path');

const serverSourceDir = __dirname;
const runtimeDir = process.env.APP_RUNTIME_DIR
  ? path.resolve(process.env.APP_RUNTIME_DIR)
  : process.pkg
    ? path.dirname(process.execPath)
    : serverSourceDir;
const repoDir = process.pkg ? runtimeDir : path.resolve(serverSourceDir, '..');

module.exports = {
  runtimeDir,
  serverSourceDir,
  repoDir,
};
