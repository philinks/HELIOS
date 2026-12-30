import test from 'node:test';
import assert from 'node:assert/strict';
import { withDebugPort } from '../../scripts/media/record_promo.mjs';

import fs from 'node:fs';
import path from 'node:path';
import { withTestBrowser } from './browser_session.mjs';

function reserved() {
  return new TypeError('fetch failed', { cause: new Error('bad port') });
}

test('a reserved port starts a new blank browser, never a second recording', async () => {
  const attempts = [];
  const browser = await withDebugPort(async attempt => {
    attempts.push(attempt);
    if (attempt === 0) throw reserved();
    return { ready: true };
  });
  assert.deepEqual(attempts, [0, 1]);
  assert.equal(browser.ready, true);
});

test('persistent port rejection stops after three launches', async () => {
  let calls = 0;
  const error = reserved();
  await assert.rejects(withDebugPort(() => { calls++; throw error; }), e => e === error);
  assert.equal(calls, 3);
});

test('page errors, timeouts and other network failures propagate immediately', async () => {
  for (const error of [
    new Error('bad port'), new Error('CDP timeout'),
    new TypeError('fetch failed', { cause: new Error('connection refused') })
  ]) {
    let calls = 0;
    await assert.rejects(withDebugPort(async () => { calls++; throw error; }), e => e === error);
    assert.equal(calls, 1);
  }
});

const stubServer = [
  "require('node:fs').writeFileSync(require('node:path').join(process.argv[1], 'pid'), String(process.pid))",
  "process.stdout.write('http://127.0.0.1:')",
  "setTimeout(() => console.log('60001/'), 20)",
  "setInterval(() => {}, 1000)",
].join(';\n');

function session(open) {
  let dir, pid;
  const options = {
    command: process.execPath,
    serverArgs(workspace) {
      dir = workspace;
      return ['-e', stubServer, dir];
    },
    open() {
      pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
      return open();
    },
  };
  return { options, cleaned() {
    assert.ok(dir && !fs.existsSync(dir), 'workspace must be removed');
    assert.ok(pid > 0, 'server started');
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  } };
}

test('a failed launch still stops the test server and removes its workspace', async () => {
  const expected = reserved();
  const { options, cleaned } = session(() => withDebugPort(async () => { throw expected; }));
  await assert.rejects(withTestBrowser(options, () => assert.fail('page should not open')), err => err === expected);
  cleaned();
});

test('browser shutdown cannot mask the original failure or skip server shutdown', async () => {
  const first = new Error('exercise failed'), second = new Error('close failed');
  const { options, cleaned } = session(() => ({ close: async () => { throw second; } }));
  await assert.rejects(withTestBrowser(options, (_, url) => {
    assert.equal(url, 'http://127.0.0.1:60001/');
    throw first;
  }), err => err instanceof AggregateError && err.cause === first && err.errors[1] === second);
  cleaned();
});

test('failed server startup is bounded and leaves no workspace', async () => {
  for (const reason of ['timeout', 'spawn', 'invalid URL']) {
    let dir;
    await assert.rejects(withTestBrowser({
      command: reason === 'spawn' ? path.join(process.execPath, 'no-such-program') : process.execPath,
      serverArgs(workspace) {
        dir = workspace;
        return ['-e', reason === 'timeout' ? 'setInterval(() => {}, 1000)' : "console.log('bad URL')"];
      },
      startupMs: reason === 'timeout' ? 150 : 5000,
      open: assert.fail,
    }, assert.fail), reason === 'timeout' ? /timed out/ : reason === 'spawn' ? /ENOTDIR|ENOENT/ : /loopback URL/);
    assert.ok(dir && !fs.existsSync(dir));
  }
});
