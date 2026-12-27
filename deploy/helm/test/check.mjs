import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

async function request(base, path, { payload, cookie, method } = {}) {
  const headers = {};
  if (payload) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(new URL(path, base), {
    method: method ?? (payload ? 'POST' : 'GET'),
    headers,
    body: payload ? JSON.stringify(payload) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Unexpected HTTP status');
  return { response, body: await response.json() };
}

async function checkLiveUpdate(base, peer, cookie) {
  const session = `user_session=${cookie}`;
  const { body: project } = await request(base, '/api/projects', {
    cookie: session,
    payload: { name: `Helm live test ${randomUUID()}` },
  });
  if (!project.data?.uuid) throw new Error();
  const projectPath = `/api/projects/${encodeURIComponent(project.data.uuid)}`;
  const events = new URL('/api/events', peer);
  events.searchParams.set('projectUuid', project.data.uuid);
  const stream = await fetch(events, {
    headers: { Cookie: session },
    signal: AbortSignal.timeout(20000),
  });
  if (!stream.ok || !stream.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error();
  }
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    let buffer = '';
    let idea;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error();
      buffer += value;
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (frame === ': connected' && !idea) {
          const { body } = await request(base, `${projectPath}/ideas`, {
            cookie: session,
            payload: { title: `Helm live update ${randomUUID()}` },
          });
          idea = body.data?.uuid;
          if (!idea) throw new Error();
        } else if (idea && frame.startsWith('data: ')) {
          const event = JSON.parse(frame.slice(6));
          if (event.entityType === 'idea' && event.action === 'created'
              && event.entityUuid === idea) return;
        }
      }
    }
  } finally {
    await reader.cancel();
  }
}

try {
  const [action, base] = process.argv.slice(2);
  // The driver sends credentials on stdin and captures the response privately.
  const { email, password, cookie, uuid, peer } = JSON.parse(readFileSync(0, 'utf8'));
  switch (action) {
    case 'health': {
      const { response, body } = await request(base, '/api/health');
      if (response.status !== 200 || body.database !== 'connected') throw new Error();
      break;
    }
    case 'login': {
      const { response, body } = await request(base, '/api/auth/default-login', {
        payload: { email, password },
      });
      const session = response.headers.getSetCookie()
        .find((header) => header.startsWith('user_session='));
      if (!body.success || !session || /;\s*Secure\s*(?:;|$)/i.test(session)) throw new Error();
      const value = session.split(';', 1)[0].slice('user_session='.length);
      if (!value) throw new Error();
      process.stdout.write(value);
      break;
    }
    case 'create': {
      const { body } = await request(base, '/api/projects', {
        cookie: `user_session=${cookie}`,
        payload: { name: `Helm test ${randomUUID()}` },
      });
      if (!/^[0-9a-f-]{36}$/i.test(body.data?.uuid)) throw new Error();
      process.stdout.write(body.data.uuid);
      break;
    }
    case 'waiting': {
      // A submitted task waits for its creator, so the next digest reports it.
      const session = `user_session=${cookie}`;
      const { body: project } = await request(base, '/api/projects', {
        cookie: session, payload: { name: `Helm digest test ${randomUUID()}` },
      });
      const { body: task } = await request(base, `/api/projects/${encodeURIComponent(project.data.uuid)}/tasks`, {
        cookie: session, payload: { title: 'Waits for the user' },
      });
      const path = `/api/tasks/${encodeURIComponent(task.data.uuid)}`;
      await request(base, `${path}/claim`, { cookie: session, payload: { assignToSelf: true } });
      for (const status of ['in_progress', 'to_verify']) {
        await request(base, path, { cookie: session, method: 'PATCH', payload: { status } });
      }
      process.stdout.write(project.data.uuid);
      break;
    }
    case 'digests': {
      const { body } = await request(base, `/api/notifications?limit=100&projectUuid=${encodeURIComponent(uuid)}`, {
        cookie: `user_session=${cookie}`,
      });
      process.stdout.write(String(body.data.notifications
        .filter(({ action }) => action === 'pending_digest').length));
      break;
    }
    case 'live':
      await checkLiveUpdate(base, peer, cookie);
      break;
    case 'session': {
      const { body } = await request(base, '/api/auth/me', {
        cookie: `user_session=${cookie}`,
      });
      if (!body.data?.user?.uuid) throw new Error();
      break;
    }
    case 'find': {
      const { body } = await request(base, `/api/projects/${encodeURIComponent(uuid)}`, {
        cookie: `user_session=${cookie}`,
      });
      if (body.data?.uuid !== uuid) throw new Error();
      break;
    }
    default:
      throw new Error();
  }
} catch {
  // Exception text or a response body can contain credentials.
  process.exitCode = 1;
}
