// Own both processes for the entire test, including failures before the first page.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function bounded(work, ms, label) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' timed out')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function waitForURL(proc) {
  return new Promise((resolve, reject) => {
    let line = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      if (line.includes('\n')) return;
      line += chunk;
      if (!line.includes('\n')) return;
      const url = line.split('\n', 1)[0].trim();
      if (/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url)) resolve(url);
      else reject(new Error('Expected a loopback URL on the first line of the test server output'));
    });
    proc.stderr.on('data', chunk => process.stderr.write(chunk));
    proc.on('error', reject);
    proc.once('exit', code => reject(new Error('Test server exited before startup (' + code + ')')));
  });
}

// A function for serverArgs requests a fresh, disposable workspace. No caller-supplied directory is removed.
export async function withTestBrowser({
  command = process.env.PYTHON_BIN || 'python', serverArgs, cwd, open, startupMs = 15000,
}, exercise) {
  const errors = [];
  const temp = fs.realpathSync(os.tmpdir());
  let workspace, proc, closed, browser;
  try {
    if (typeof serverArgs === 'function') workspace = fs.mkdtempSync(path.join(temp, 'helios-test-'));
    proc = spawn(command, workspace ? serverArgs(workspace) : serverArgs, {
      cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    closed = new Promise(resolve => proc.once('close', resolve));
    const url = await bounded(waitForURL(proc), startupMs, 'Test server startup');
    browser = await open();
    await exercise(browser, url);
  } catch (error) {
    errors.push(error);
  } finally {
    if (browser) {
      try { await bounded(browser.close(), 15000, 'Test browser shutdown'); }
      catch (error) { errors.push(error); }
    }
    if (proc) {
      try {
        if (proc.pid && proc.exitCode === null && proc.signalCode === null) proc.kill();
        await bounded(closed, 5000, 'Test server shutdown');
      } catch (error) { errors.push(error); }
    }
    if (workspace) {
      try {
        if (path.dirname(workspace) !== temp || fs.realpathSync(workspace) !== workspace) {
          throw new Error('Test workspace moved during the run');
        }
        fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
      catch (error) { errors.push(error); }
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Browser session failed', { cause: errors[0] });
}
