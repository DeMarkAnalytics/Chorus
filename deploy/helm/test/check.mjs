import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

async function request(base, path, { payload, cookie, method, origin } = {}) {
  const headers = {};
  if (origin) headers.Origin = origin;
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

async function createProject(base, cookie, name) {
  const { body } = await request(base, '/api/projects', {
    cookie, payload: { name: `${name} ${randomUUID()}` },
  });
  if (!/^[0-9a-f-]{36}$/i.test(body.data?.uuid)) throw new Error();
  return body.data.uuid;
}

async function checkLiveUpdate(base, peer, cookie) {
  const session = `user_session=${cookie}`;
  const project = await createProject(base, session, 'Helm live test');
  const projectPath = `/api/projects/${encodeURIComponent(project)}`;
  const events = new URL('/api/events', peer);
  events.searchParams.set('projectUuid', project);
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

async function createRecurring(base, cookie, name, assigneeUuid) {
  const project = await createProject(base, cookie, `Helm ${name}`);
  const { body: schedule } = await request(base, '/api/schedules', {
    cookie,
    origin: new URL(base).origin,
    payload: {
      projectUuid: project,
      assigneeUuid,
      name,
      cron: '* * * * *',
      timezone: 'UTC',
      // The title keeps the minute a task belongs to, however late it was created.
      template: { title: '{{datetime}}', acceptanceCriteriaItems: [{ description: 'Created every minute' }] },
    },
  });
  return { project, schedule: schedule.data.uuid };
}

async function readRecurring(base, cookie, { project, schedule }, closeTasks) {
  const { body: tasks } = await request(base, `/api/projects/${encodeURIComponent(project)}/tasks?pageSize=100`, { cookie });
  const { body: runs } = await request(base, `/api/schedules/${encodeURIComponent(schedule)}/runs`, { cookie });
  const result = {
    created: tasks.data.map(({ title }) => title),
    skipped: [],
    problems: runs.data.map(({ outcome }) => outcome).filter((outcome) => !['created', 'skipped'].includes(outcome)),
  };
  for (const { uuid, status } of tasks.data) {
    const { body: comments } = await request(base, `/api/comments?targetType=task&targetUuid=${encodeURIComponent(uuid)}&pageSize=100`, { cookie });
    result.skipped.push(...comments.data.map(({ content }) =>
      content.match(/tick at (\d{4}-\d\d-\d\d \d\d:\d\d) \(UTC\) skipped/)?.[1] ?? 'other comment'));
    if (closeTasks && status !== 'closed') {
      await request(base, `/api/tasks/${encodeURIComponent(uuid)}`, { cookie, method: 'PATCH', payload: { status: 'closed' } });
    }
  }
  return result;
}

try {
  const [action, base] = process.argv.slice(2);
  // The driver sends credentials on stdin and captures the response privately.
  const { email, password, cookie, uuid, peer, recurring } = JSON.parse(readFileSync(0, 'utf8'));
  switch (action) {
    case 'health': {
      const { response, body } = await request(base, '/api/health');
      if (response.status !== 200 || body.database !== 'connected') throw new Error();
      break;
    }
    case 'database-refused': {
      // Not request(): here the error status is the expected answer.
      const response = await fetch(new URL('/api/health', base), { signal: AbortSignal.timeout(5000) });
      const body = await response.json();
      if (response.status !== 503 || body.database !== 'disconnected') throw new Error();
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
      process.stdout.write(await createProject(base, `user_session=${cookie}`, 'Helm test'));
      break;
    }
    case 'waiting': {
      // A submitted task waits for its creator, so the next digest reports it.
      const session = `user_session=${cookie}`;
      const project = await createProject(base, session, 'Helm digest test');
      const { body: task } = await request(base, `/api/projects/${encodeURIComponent(project)}/tasks`, {
        cookie: session, payload: { title: 'Waits for the user' },
      });
      const path = `/api/tasks/${encodeURIComponent(task.data.uuid)}`;
      await request(base, `${path}/claim`, { cookie: session, payload: { assignToSelf: true } });
      for (const status of ['in_progress', 'to_verify']) {
        await request(base, path, { cookie: session, method: 'PATCH', payload: { status } });
      }
      process.stdout.write(project);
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
    case 'create-recurring': {
      const session = `user_session=${cookie}`;
      const { body: agent } = await request(base, '/api/agents', {
        cookie: session, payload: { name: `Helm test ${randomUUID()}` },
      });
      process.stdout.write(JSON.stringify({
        closed: await createRecurring(base, session, 'closed tasks', agent.data.uuid),
        open: await createRecurring(base, session, 'open task', agent.data.uuid),
      }));
      break;
    }
    case 'recurring': {
      const session = `user_session=${cookie}`;
      process.stdout.write(JSON.stringify({
        closed: await readRecurring(base, session, recurring.closed, true),
        open: await readRecurring(base, session, recurring.open, false),
      }));
      break;
    }
    case 'session': {
      const { body } = await request(base, '/api/auth/me', {
        cookie: `user_session=${cookie}`,
      });
      if (!body.data?.user?.uuid) throw new Error();
      process.stdout.write(body.data.user.uuid);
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
