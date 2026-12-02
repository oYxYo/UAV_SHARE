function createFallbackLogger() {
  const levelOrder = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
  const minLevel = process.env.LOG_LEVEL || 'info';
  const minIndex = Math.max(levelOrder.indexOf(minLevel), 0);

  function shouldLog(level) {
    const currentIndex = levelOrder.indexOf(level);
    return currentIndex >= minIndex;
  }

  function write(level, args) {
    if (!shouldLog(level)) return;
    const line = [`[${level.toUpperCase()}]`, ...args];
    if (level === 'error' || level === 'fatal') {
      console.error(...line);
      return;
    }
    if (level === 'warn') {
      console.warn(...line);
      return;
    }
    console.log(...line);
  }

  return {
    trace: (...args) => write('trace', args),
    debug: (...args) => write('debug', args),
    info: (...args) => write('info', args),
    warn: (...args) => write('warn', args),
    error: (...args) => write('error', args),
    fatal: (...args) => write('fatal', args),
    child: () => createFallbackLogger(),
  };
}

function createLogger() {
  try {
    const pino = require('pino');
    return pino({
      level: process.env.LOG_LEVEL || 'info',
    });
  } catch (error) {
    console.warn(
      '[LOGGER] pino initialization failed, fallback logger enabled:',
      error && error.message ? error.message : error
    );
    return createFallbackLogger();
  }
}

const logger = createLogger();

function baseLogFields(extra = {}) {
  return {
    requestId: null,
    uavKey: null,
    taskId: null,
    route: null,
    status: null,
    error: null,
    ...extra,
  };
}

module.exports = {
  logger,
  baseLogFields,
};
