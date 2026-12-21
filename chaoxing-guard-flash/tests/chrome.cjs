'use strict';
const { spawn } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

const [binary, profile, extension] = process.argv.slice(2);
const browser = spawn(binary, [
  '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-sync',
  '--enable-unsafe-extension-debugging', '--remote-debugging-pipe', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank'
], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

function send(id, method, params = {}) {
  browser.stdio[3].write(JSON.stringify({ id, method, params }) + '\0');
}

let queue = '';
const deadline = setTimeout(() => fail('Chrome did not respond over the debugging pipe'), 15_000);
function fail(reason) {
  clearTimeout(deadline);
  console.log(JSON.stringify({ error: String(reason) }));
  browser.kill();
}

browser.on('error', fail);
browser.stdio[3].on('error', fail);
browser.stdio[4].on('data', data => {
  queue += data.toString('utf8');
  let end;
  while ((end = queue.indexOf('\0')) !== -1) {
    const message = JSON.parse(queue.slice(0, end));
    queue = queue.slice(end + 1);
    if (message.id !== 1) continue;
    if (message.error) {
      fail(message.error.message);
      return;
    }
    const marker = join(profile, 'DevToolsActivePort');
    const wait = setInterval(() => {
      if (!existsSync(marker)) return;
      const [port, path] = readFileSync(marker, 'utf8').split(/\r?\n/);
      if (!port || !path) return;
      clearInterval(wait);
      clearTimeout(deadline);
      console.log(JSON.stringify({ endpoint: 'ws://127.0.0.1:' + port + path, id: message.result.id }));
    }, 50);
    browser.once('exit', () => clearInterval(wait));
  }
});
browser.once('exit', () => { clearTimeout(deadline); process.stdin.pause(); });
process.stdin.resume();
process.stdin.once('end', () => { if (browser.exitCode === null) { send(2, 'Browser.close'); } });
send(1, 'Extensions.loadUnpacked', { path: extension });
