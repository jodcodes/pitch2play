/**
 * Structured logging for pitch2play.
 * All application logging should use this module.
 */

const LOG_LEVELS = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

const initialLevel = process.env.LOG_LEVEL || 'info';
let currentLevel = Object.prototype.hasOwnProperty.call(LOG_LEVELS, initialLevel) ? LOG_LEVELS[initialLevel] : LOG_LEVELS.info;
if (!Object.prototype.hasOwnProperty.call(LOG_LEVELS, initialLevel)) {
  console.warn(`${new Date().toISOString()} [WARN] Invalid LOG_LEVEL; using info`, { level: initialLevel });
}

/**
 * Logs an error message with optional context.
 * @param {string} message - The error message
 * @param {Object} [context={}] - Additional context data
 */
export function error(message, context = {}) {
  if (LOG_LEVELS.error <= currentLevel) {
    console.error(`${new Date().toISOString()} [ERROR] ${message}`, context);
  }
}

/**
 * Logs a warning message with optional context.
 * @param {string} message - The warning message
 * @param {Object} [context={}] - Additional context data
 */
export function warn(message, context = {}) {
  if (LOG_LEVELS.warn <= currentLevel) {
    console.warn(`${new Date().toISOString()} [WARN] ${message}`, context);
  }
}

/**
 * Logs an info message with optional context.
 * @param {string} message - The info message
 * @param {Object} [context={}] - Additional context data
 */
export function info(message, context = {}) {
  if (LOG_LEVELS.info <= currentLevel) {
    console.log(`${new Date().toISOString()} [INFO] ${message}`, context);
  }
}

/**
 * Logs a debug message with optional context.
 * @param {string} message - The debug message
 * @param {Object} [context={}] - Additional context data
 */
export function debug(message, context = {}) {
  if (LOG_LEVELS.debug <= currentLevel) {
    console.debug(`${new Date().toISOString()} [DEBUG] ${message}`, context);
  }
}

/**
 * Sets the logging level.
 * @param {string} level - One of: 'error', 'warn', 'info', 'debug'
 */
export function setLevel(level) {
  if (!Object.prototype.hasOwnProperty.call(LOG_LEVELS, level)) {
    throw new Error(`Invalid log level: ${level}`);
  }
  currentLevel = LOG_LEVELS[level];
}

export default {
  error,
  warn,
  info,
  debug,
  setLevel,
};
