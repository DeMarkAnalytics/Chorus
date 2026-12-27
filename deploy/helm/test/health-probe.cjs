// Runs in a pod: calls HEALTH_URL with a new connection each time until SIGTERM.
const http = require('node:http');

const pending = new Set();
function call() {
  const started = Date.now();
  const answer = new Promise((resolve) => {
    const request = http.get(process.env.HEALTH_URL, {
      agent: false, headers: { Connection: 'close' }, signal: AbortSignal.timeout(5000),
    }, (response) => {
      response.on('error', (error) => resolve(error.code ?? 'ERROR'));
      response.on('end', () => resolve(response.statusCode));
      response.resume();
    });
    request.on('error', (error) => resolve(error.code ?? 'ERROR'));
  }).then((outcome) => {
    console.log(`${started} ${outcome}`);
    pending.delete(answer);
  });
  pending.add(answer);
}

const timer = setInterval(call, 150);
process.on('SIGTERM', async () => {
  clearInterval(timer);
  await Promise.all(pending);
  console.log('finished');
  process.exit(0);
});
