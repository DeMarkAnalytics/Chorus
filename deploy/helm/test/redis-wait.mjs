// Runs the chart's Redis startup check against made-up Redis answers.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';

const script = process.argv[2];
const PASSWORD = 'secret-example';
const READY = 'Redis is ready';

async function run(url, finished) {
  const child = spawn(process.execPath, [script], { env: { REDIS_URL: url } });
  let output = '';
  child.stdout.on('data', (data) => { output += data; if (finished(output)) child.kill(); });
  child.stderr.on('data', (data) => { output += data; });
  const timer = setTimeout(() => child.kill(), 10000);
  const [code] = await once(child, 'close');
  clearTimeout(timer);
  return { code, output };
}

async function answer(replies, expected) {
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.write(replies.map((reply) => `${reply}\r\n`).join('')));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `redis://user:${PASSWORD}@127.0.0.1:${server.address().port}`;
  const { output } = await run(url, (text) => text.includes('\n'));
  server.close();
  return output.trim() === expected && !output.includes(PASSWORD);
}

async function invalid(url) {
  const { code, output } = await run(url, () => false);
  return code === 1 && output.trim() === 'The Redis address is not valid. Expected redis:// or rediss://';
}

const checks = {
  'accepts the right password': () => answer(['+OK', '+PONG'], READY),
  'accepts a password that Redis 6 or later does not need': () => answer(
    ['-ERR AUTH <password> called without any password configured for the default user. Are you sure your configuration is correct?', '+PONG'], READY),
  'accepts a password that Redis 5 or earlier does not need': () => answer(
    ['-ERR Client sent AUTH, but no password is set', '+PONG'], READY),
  'accepts a user name that Redis 5 or earlier does not know': () => answer(
    ["-ERR wrong number of arguments for 'auth' command", '+PONG'], READY),
  'accepts a user without the right to run PING': () => answer(['+OK', "-NOPERM this user has no permissions to run the 'ping' command"], READY),
  'waits after a wrong password': () => answer(
    ['-WRONGPASS invalid username-password pair or user is disabled.', '-NOAUTH Authentication required.'], 'Waiting for Redis: Redis answered WRONGPASS'),
  'waits when an old Redis needs its password without a user name': () => answer(
    ["-ERR wrong number of arguments for 'auth' command", '-NOAUTH Authentication required.'], 'Waiting for Redis: Redis answered NOAUTH'),
  'refuses an address without redis://': () => invalid(`http://:${PASSWORD}@localhost`),
  'refuses a password that is not encoded': () => invalid(`redis://:${PASSWORD}%@localhost`),
};

for (const [label, check] of Object.entries(checks)) {
  const passed = await check();
  console.log(`${passed ? 'PASS' : 'FAIL'} Redis startup check ${label}`);
  if (!passed) process.exitCode = 1;
}
