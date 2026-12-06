import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

it('warns and keeps errors visible for an invalid configured level', async () => {
  vi.stubEnv('LOG_LEVEL', 'constructor');
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const logger = await import('../../src/logger.mjs');
  logger.error('failure');
  expect(warning).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-.*\[WARN\] Invalid LOG_LEVEL/), { level: 'constructor' });
  expect(error).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-.*\[ERROR\] failure/), {});
  expect(() => logger.setLevel('constructor')).toThrow('Invalid log level');
});

it('honors a valid level without suppressing errors', async () => {
  vi.stubEnv('LOG_LEVEL', 'warn');
  const info = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const logger = await import('../../src/logger.mjs');
  logger.info('hidden');
  logger.error('visible');
  expect(info).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledOnce();
});
