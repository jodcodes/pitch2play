export function safeImapError(err) {
  const sources = ['timeout-auth', 'timeout', 'socket-timeout', 'socket', 'authentication', 'protocol'];
  const source = sources.includes(err?.source) ? ` (${err.source})` : '';
  return new Error(`IMAP operation failed${source}`);
}

export function imapStep(imap, start) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { imap.removeListener('error', fail); imap.removeListener('close', closed); };
    const done = (value) => { cleanup(); resolve(value); };
    const fail = (err) => { cleanup(); reject(safeImapError(err)); };
    const closed = () => { cleanup(); reject(new Error('IMAP connection closed during operation')); };
    imap.once('error', fail);
    imap.once('close', closed);
    try { start(done, fail); } catch (err) { fail(err); }
  });
}
