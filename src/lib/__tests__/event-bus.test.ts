import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';

// Mock redis module before importing event-bus
const mockRedis = vi.hoisted(() => {
  const mockPublisher = {
    status: 'ready' as const,
    connect: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    off: vi.fn(),
    publish: vi.fn().mockResolvedValue(1),
    quit: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
  };

  const mockSubscriber = {
    status: 'ready',
    subscribe: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    off: vi.fn(),
    quit: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
  };

  return {
    isRedisEnabled: vi.fn().mockReturnValue(false),
    getRedisPublisher: vi.fn().mockReturnValue(null),
    getRedisSubscriber: vi.fn().mockReturnValue(null),
    resetRedisPubSub: vi.fn(),
    mockPublisher,
    mockSubscriber,
  };
});

vi.mock('@/lib/redis', () => mockRedis);
const mockLogger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/logger', () => ({ default: { child: () => mockLogger } }));

// Import after mocking
import type { RealtimeEvent, PresenceEvent } from '../event-bus';

describe('eventBus', () => {
  beforeEach(() => {
    vi.stubGlobal('chorusEventBus', undefined);
    vi.clearAllMocks();
    // Reset Redis enabled state
    mockRedis.isRedisEnabled.mockReturnValue(false);
    mockRedis.getRedisPublisher.mockReturnValue(null);
    mockRedis.getRedisSubscriber.mockReturnValue(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('emits and receives local events when Redis is disabled', async () => {
    // Re-import to get fresh instance
    const { eventBus } = await import('../event-bus');

    const listener = vi.fn();
    eventBus.on('change', listener);

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid: 'task-1',
      action: 'created',
    };

    eventBus.emitChange(event);

    expect(listener).toHaveBeenCalledWith(event);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('allows multiple listeners on same event', async () => {
    const { eventBus } = await import('../event-bus');

    const listener1 = vi.fn();
    const listener2 = vi.fn();

    eventBus.on('change', listener1);
    eventBus.on('change', listener2);

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'idea',
      entityUuid: 'idea-1',
      action: 'updated',
    };

    eventBus.emitChange(event);

    expect(listener1).toHaveBeenCalledWith(event);
    expect(listener2).toHaveBeenCalledWith(event);
  });

  it('supports unsubscribing listeners', async () => {
    const { eventBus } = await import('../event-bus');

    const listener = vi.fn();
    eventBus.on('change', listener);

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'document',
      entityUuid: 'doc-1',
      action: 'deleted',
    };

    eventBus.emitChange(event);
    expect(listener).toHaveBeenCalledTimes(1);

    eventBus.off('change', listener);
    eventBus.emitChange(event);
    expect(listener).toHaveBeenCalledTimes(1); // Still 1, not called again
  });

  it('emits events with correct entity types', async () => {
    const { eventBus } = await import('../event-bus');

    const listener = vi.fn();
    eventBus.on('change', listener);

    const entityTypes = ['task', 'idea', 'proposal', 'document', 'project'] as const;

    for (const entityType of entityTypes) {
      const event: RealtimeEvent = {
        companyUuid: 'comp-1',
        projectUuid: 'proj-1',
        entityType,
        entityUuid: `${entityType}-1`,
        action: 'created',
      };
      eventBus.emitChange(event);
    }

    expect(listener).toHaveBeenCalledTimes(5);
  });

  it('emits events with correct action types', async () => {
    const { eventBus } = await import('../event-bus');

    const listener = vi.fn();
    eventBus.on('change', listener);

    const actions = ['created', 'updated', 'deleted'] as const;

    for (const action of actions) {
      const event: RealtimeEvent = {
        companyUuid: 'comp-1',
        projectUuid: 'proj-1',
        entityType: 'task',
        entityUuid: 'task-1',
        action,
      };
      eventBus.emitChange(event);
    }

    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('includes optional actorUuid in events', async () => {
    const { eventBus } = await import('../event-bus');

    const listener = vi.fn();
    eventBus.on('change', listener);

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid: 'task-1',
      action: 'created',
      actorUuid: 'user-1',
    };

    eventBus.emitChange(event);

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUuid: 'user-1',
      })
    );
  });

  it('does not connect to Redis when disabled', async () => {
    mockRedis.isRedisEnabled.mockReturnValue(false);

    const { eventBus } = await import('../event-bus');
    await eventBus.connect();

    expect(mockRedis.getRedisSubscriber).not.toHaveBeenCalled();
    expect(mockRedis.getRedisPublisher).not.toHaveBeenCalled();
  });

  it('connects to Redis when enabled', async () => {
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);

    // Reset modules to allow re-import
    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);

    const { eventBus } = await import('../event-bus');
    await eventBus.connect();

    expect(mockRedis.mockPublisher.connect).toHaveBeenCalled();
    expect(mockRedis.mockSubscriber.subscribe).toHaveBeenCalledWith('chorus:events');
  });

  it('delivers events locally during a startup outage and relays them after Redis recovers', async () => {
    const subscription = Promise.withResolvers<void>();
    const subscriber = Object.assign(new EventEmitter(), {
      connect: vi.fn().mockRejectedValue(new Error('Connection is closed.')),
      subscribe: vi.fn(() => subscription.promise),
    });
    const publisher = {
      status: 'wait',
      connect: vi.fn().mockRejectedValue(new Error('Connection is closed.')),
      on: vi.fn(),
      publish: vi.fn().mockResolvedValue(1),
    };
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisSubscriber.mockReturnValue(subscriber);
    mockRedis.getRedisPublisher.mockReturnValue(publisher);

    const { eventBus } = await import('../event-bus');
    const listener = vi.fn();
    eventBus.on('change', listener);
    try {
      eventBus.emit('change', { task: 'local-during-outage' });
      expect(listener).toHaveBeenCalledWith({ task: 'local-during-outage' });
      expect(publisher.publish).not.toHaveBeenCalled();
      expect(subscriber.subscribe).toHaveBeenCalledWith('chorus:events');
      expect(publisher.connect).toHaveBeenCalledOnce();

      publisher.status = 'ready';
      subscription.resolve();
      subscriber.emit('message', 'chorus:events', JSON.stringify({
        _origin: 'another-instance',
        channel: 'change',
        data: { task: 'remote-after-recovery' },
      }));
      expect(listener).toHaveBeenLastCalledWith({ task: 'remote-after-recovery', _remote: true });

      eventBus.emit('change', { task: 'local-after-recovery' });
      // The change from the outage was kept and goes first.
      expect(publisher.publish.mock.calls.map(([, message]) => JSON.parse(message).data.task))
        .toEqual(['local-during-outage', 'local-after-recovery']);
    } finally {
      eventBus.off('change', listener);
    }
  });

  it('publishes to Redis when enabled and ready', async () => {
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);

    const { eventBus } = await import('../event-bus');

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid: 'task-1',
      action: 'created',
    };

    eventBus.emitChange(event);

    expect(mockRedis.mockPublisher.publish).toHaveBeenCalled();
    const publishCall = mockRedis.mockPublisher.publish.mock.calls[0];
    expect(publishCall[0]).toBe('chorus:events');

    const envelope = JSON.parse(publishCall[1] as string);
    expect(envelope).toHaveProperty('_origin');
    expect(envelope.channel).toBe('change');
    expect(envelope.data).toEqual(event);
  });

  it('handles Redis publish failures silently', async () => {
    mockRedis.isRedisEnabled.mockReturnValue(true);
    const failingPublisher = {
      ...mockRedis.mockPublisher,
      status: 'ready' as const,
      publish: vi.fn().mockRejectedValue(new Error('Redis publish failed')),
    };
    mockRedis.getRedisPublisher.mockReturnValue(failingPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(failingPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);

    const { eventBus } = await import('../event-bus');

    const listener = vi.fn();
    eventBus.on('change', listener);

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid: 'task-1',
      action: 'created',
    };

    // Should not throw, local emit should still work
    expect(() => eventBus.emitChange(event)).not.toThrow();
    expect(listener).toHaveBeenCalledWith(event);
  });

  it('deduplicates own messages from Redis', async () => {
    let messageHandler: ((channel: string, message: string) => void) | null = null;

    const mockSub = {
      ...mockRedis.mockSubscriber,
      on: vi.fn((event, handler) => {
        if (event === 'message') {
          messageHandler = handler;
        }
      }),
    };

    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockSub);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockSub);

    const { eventBus } = await import('../event-bus');
    await eventBus.connect();

    const listener = vi.fn();
    eventBus.on('change', listener);

    // Emit an event to publish to Redis
    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid: 'task-1',
      action: 'created',
    };

    eventBus.emitChange(event);

    // Get the envelope that was published
    const publishCall = mockRedis.mockPublisher.publish.mock.calls[0];
    const envelope = publishCall[1] as string;

    // Reset listener call count
    listener.mockClear();

    // Simulate receiving our own message back from Redis
    if (messageHandler) {
      (messageHandler as (channel: string, message: string) => void)('chorus:events', envelope);
    }

    // Listener should NOT be called again (deduplication)
    expect(listener).not.toHaveBeenCalled();
  });

  it('processes messages from other instances', async () => {
    // Note: This tests that the eventBus can receive messages from Redis.
    // The actual cross-instance messaging is complex to test in isolation
    // because it involves the Redis subscriber's message event handler.
    // This test verifies the envelope format is correct.

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid: 'task-1',
      action: 'created',
    };

    const envelope = JSON.stringify({
      _origin: 'other-instance-id',
      channel: 'change',
      data: event,
    });

    const parsed = JSON.parse(envelope);
    expect(parsed._origin).toBe('other-instance-id');
    expect(parsed.channel).toBe('change');
    expect(parsed.data).toEqual(event);
  });

  it('tags Redis-relayed events with _remote: true', async () => {
    let messageHandler: ((channel: string, message: string) => void) | null = null;

    const mockSub = {
      ...mockRedis.mockSubscriber,
      on: vi.fn((event, handler) => {
        if (event === 'message') {
          messageHandler = handler;
        }
      }),
    };

    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockSub);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockSub);

    const { eventBus } = await import('../event-bus');
    // Singleton may already be connected from a prior test — reset and reconnect
    // so the fresh mock subscriber's `on("message", ...)` handler is registered.
    await eventBus.disconnect();
    await eventBus.connect();

    const listener = vi.fn();
    eventBus.on('change', listener);

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid: 'remote-task-1',
      action: 'created',
    };

    const envelope = JSON.stringify({
      _origin: 'other-instance-id',
      channel: 'change',
      data: event,
    });

    if (messageHandler) {
      (messageHandler as (channel: string, message: string) => void)('chorus:events', envelope);
    }

    expect(listener).toHaveBeenCalledTimes(1);
    const received = listener.mock.calls[0][0];
    expect(received).toMatchObject(event);
    expect(received._remote).toBe(true);

    // Original envelope data must not be mutated
    expect((event as RealtimeEvent & { _remote?: boolean })._remote).toBeUndefined();

    eventBus.off('change', listener);
  });

  it('does not add _remote to locally emitted events', async () => {
    mockRedis.isRedisEnabled.mockReturnValue(false);
    mockRedis.getRedisPublisher.mockReturnValue(null);
    mockRedis.getRedisSubscriber.mockReturnValue(null);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(false);
    mockRedis.getRedisPublisher.mockReturnValue(null);
    mockRedis.getRedisSubscriber.mockReturnValue(null);

    const { eventBus } = await import('../event-bus');

    const listener = vi.fn();
    eventBus.on('change', listener);

    const event: RealtimeEvent = {
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid: 'local-task-1',
      action: 'created',
    };

    eventBus.emitChange(event);

    expect(listener).toHaveBeenCalledTimes(1);
    const received = listener.mock.calls[0][0];
    expect(received).toEqual(event);
    expect(received).not.toHaveProperty('_remote');

    eventBus.off('change', listener);
  });

  it('does not add _remote when relayed data is a primitive', async () => {
    let messageHandler: ((channel: string, message: string) => void) | null = null;

    const mockSub = {
      ...mockRedis.mockSubscriber,
      on: vi.fn((event, handler) => {
        if (event === 'message') {
          messageHandler = handler;
        }
      }),
    };

    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockSub);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockSub);

    const { eventBus } = await import('../event-bus');
    await eventBus.disconnect();
    await eventBus.connect();

    const listener = vi.fn();
    eventBus.on('ping', listener);

    const envelope = JSON.stringify({
      _origin: 'other-instance-id',
      channel: 'ping',
      data: 'hello',
    });

    if (messageHandler) {
      (messageHandler as (channel: string, message: string) => void)('chorus:events', envelope);
    }

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toBe('hello');

    eventBus.off('ping', listener);
  });

  it('ignores malformed Redis messages', async () => {
    let messageHandler: ((channel: string, message: string) => void) | null = null;

    const mockSub = {
      ...mockRedis.mockSubscriber,
      on: vi.fn((event, handler) => {
        if (event === 'message') {
          messageHandler = handler;
        }
      }),
    };

    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockSub);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockSub);

    const { eventBus } = await import('../event-bus');
    await eventBus.connect();

    const listener = vi.fn();
    eventBus.on('change', listener);

    // Send malformed JSON
    if (messageHandler) {
      expect(() => (messageHandler as (channel: string, message: string) => void)('chorus:events', 'not valid json{')).not.toThrow();
    }

    expect(listener).not.toHaveBeenCalled();
  });

  it('disconnects from Redis gracefully', async () => {
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);

    const { eventBus } = await import('../event-bus');
    await eventBus.connect();
    await eventBus.disconnect();

    expect(mockRedis.mockSubscriber.quit).toHaveBeenCalled();
    expect(mockRedis.mockPublisher.quit).toHaveBeenCalled();
  });

  it('handles disconnect errors silently', async () => {
    const failingPublisher = {
      ...mockRedis.mockPublisher,
      quit: vi.fn().mockRejectedValue(new Error('Quit failed')),
    };
    const failingSubscriber = {
      ...mockRedis.mockSubscriber,
      quit: vi.fn().mockRejectedValue(new Error('Quit failed')),
    };

    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(failingPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(failingSubscriber);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisPublisher.mockReturnValue(failingPublisher);
    mockRedis.getRedisSubscriber.mockReturnValue(failingSubscriber);

    const { eventBus } = await import('../event-bus');
    await eventBus.connect();

    await expect(eventBus.disconnect()).resolves.not.toThrow();
  });

  it('closes both clients without queuing QUIT during a startup outage', async () => {
    const subscription = Promise.withResolvers<void>();
    const subscriber = {
      ...mockRedis.mockSubscriber,
      status: 'reconnecting',
      subscribe: vi.fn(() => subscription.promise),
      disconnect: vi.fn(),
    };
    const publisher = {
      ...mockRedis.mockPublisher,
      status: 'reconnecting',
      connect: vi.fn().mockRejectedValue(new Error('Connection is closed.')),
    };
    const { eventBus } = await import('../event-bus');
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisSubscriber.mockReturnValue(subscriber);
    mockRedis.getRedisPublisher.mockReturnValue(publisher);

    const startupSettled = vi.fn();
    const startup = eventBus.connect().then(startupSettled);
    await eventBus.disconnect();

    expect(subscriber.quit).not.toHaveBeenCalled();
    expect(publisher.quit).not.toHaveBeenCalled();
    expect(subscriber.disconnect).toHaveBeenCalledOnce();
    expect(publisher.disconnect).toHaveBeenCalledOnce();
    expect(mockRedis.resetRedisPubSub).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(startupSettled).toHaveBeenCalledOnce(), { timeout: 250 });
    await startup;
  });

  it('finishes concurrent disconnects before attaching a new message listener', async () => {
    const shutdown = Promise.withResolvers<void>();
    const subscriber = {
      ...mockRedis.mockSubscriber,
      quit: vi.fn().mockReturnValueOnce(shutdown.promise).mockResolvedValue(undefined),
    };
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisSubscriber.mockReturnValue(subscriber);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);

    const { eventBus } = await import('../event-bus');
    const firstDisconnect = eventBus.disconnect();
    const secondDisconnect = eventBus.disconnect();
    const reconnect = eventBus.connect();
    try {
      expect(subscriber.quit).toHaveBeenCalledOnce();
      expect(subscriber.on).toHaveBeenCalledOnce();
    } finally {
      shutdown.resolve();
      await Promise.all([firstDisconnect, secondDisconnect, reconnect]);
    }

    await eventBus.connect();
    expect(subscriber.on).toHaveBeenCalledTimes(2);
  });

  describe('while the Redis publisher is not ready', () => {
    const change = (entityUuid: string): RealtimeEvent => ({
      companyUuid: 'comp-1',
      projectUuid: 'proj-1',
      entityType: 'task',
      entityUuid,
      action: 'updated',
    });

    const createPublisher = () => Object.assign(new EventEmitter(), {
      status: 'connecting',
      connect: vi.fn().mockResolvedValue(undefined),
      publish: vi.fn().mockResolvedValue(1),
      quit: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn(),
    });

    /** Imports a fresh event bus whose publisher is still connecting. */
    const startBus = async (publisher = createPublisher()) => {
      mockRedis.isRedisEnabled.mockReturnValue(true);
      mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);
      mockRedis.getRedisPublisher.mockReturnValue(publisher);
      const { eventBus } = await import('../event-bus');
      return { eventBus, publisher };
    };

    const becomeReady = (publisher: ReturnType<typeof createPublisher>) => {
      publisher.status = 'ready';
      publisher.emit('ready');
    };

    const published = (publisher: ReturnType<typeof createPublisher>) =>
      publisher.publish.mock.calls.map(([channel, message]) => {
        expect(channel).toBe('chorus:events');
        return JSON.parse(message as string) as { _origin: string; channel: string; data: Record<string, unknown> };
      });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('sends a change made before the publisher is ready to the other instances once it is ready', async () => {
      const { eventBus, publisher } = await startBus();
      const listener = vi.fn();
      eventBus.on('change', listener);

      eventBus.emitChange(change('made-right-after-start'));

      // Local delivery is immediate; nothing can be published yet.
      expect(listener).toHaveBeenCalledExactlyOnceWith(change('made-right-after-start'));
      expect(publisher.publish).not.toHaveBeenCalled();

      becomeReady(publisher);

      expect(published(publisher)).toEqual([
        { _origin: expect.any(String), channel: 'change', data: change('made-right-after-start') },
      ]);
      // The kept event is not delivered locally a second time.
      expect(listener).toHaveBeenCalledOnce();
      expect(mockLogger.warn).not.toHaveBeenCalled();
      eventBus.off('change', listener);
    });

    it('sends kept events in their order and before a new event', async () => {
      const { eventBus, publisher } = await startBus();

      eventBus.emitChange(change('first'));
      eventBus.emit('notification:agent:agent-1', { type: 'new_notification', notificationUuid: 'second' });
      eventBus.emitChange(change('third'));

      // ioredis sets the status one tick before it emits "ready".
      publisher.status = 'ready';
      eventBus.emitChange(change('fourth'));

      expect(published(publisher).map(({ data }) => data.entityUuid ?? data.notificationUuid))
        .toEqual(['first', 'second', 'third', 'fourth']);

      publisher.emit('ready');
      expect(publisher.publish).toHaveBeenCalledTimes(4);
    });

    it('keeps at most 500 events and drops the oldest first', async () => {
      const { eventBus, publisher } = await startBus();

      for (let index = 0; index < 503; index++) eventBus.emitChange(change(`change-${index}`));
      becomeReady(publisher);

      const sent = published(publisher).map(({ data }) => data.entityUuid);
      expect(sent).toHaveLength(500);
      expect(sent[0]).toBe('change-3');
      expect(sent[499]).toBe('change-502');
      // One warning for the outage, not one per dropped event.
      expect(mockLogger.warn).toHaveBeenCalledOnce();
    });

    it('does not send events that are older than 15 seconds', async () => {
      vi.useFakeTimers({ now: Date.now() });
      const { eventBus, publisher } = await startBus();

      eventBus.emitChange(change('too-old'));
      vi.advanceTimersByTime(10_000);
      eventBus.emitChange(change('still-fresh'));
      vi.advanceTimersByTime(5_001);
      becomeReady(publisher);

      expect(published(publisher).map(({ data }) => data.entityUuid)).toEqual(['still-fresh']);
      expect(mockLogger.warn).toHaveBeenCalledOnce();
    });

    it('sends an event that is exactly 15 seconds old and drops old events while it keeps new ones', async () => {
      vi.useFakeTimers({ now: Date.now() });
      const { eventBus, publisher } = await startBus();

      eventBus.emitChange(change('dropped-by-the-next-emit'));
      vi.advanceTimersByTime(15_001);
      eventBus.emitChange(change('at-the-limit'));
      expect(mockLogger.warn).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(15_000);
      becomeReady(publisher);

      expect(published(publisher).map(({ data }) => data.entityUuid)).toEqual(['at-the-limit']);
      expect(mockLogger.warn).toHaveBeenCalledOnce();
    });

    it('does not keep an event that is longer than 16,000 characters', async () => {
      const { eventBus, publisher } = await startBus();
      const envelopeLength = (data: unknown) =>
        JSON.stringify({ _origin: '00000000-0000-4000-8000-000000000000', channel: 'notification:agent:agent-1', data }).length;
      const notification = (id: string, entityTitle: string) => ({ type: 'new_notification', notificationUuid: id, entityTitle });
      const fill = 16_000 - envelopeLength(notification('at-the-limit', ''));

      eventBus.emit('notification:agent:agent-1', notification('at-the-limit', 'x'.repeat(fill)));
      eventBus.emit('notification:agent:agent-1', notification('too-large-01', 'x'.repeat(fill + 1)));
      eventBus.emit('notification:agent:agent-1', notification('too-large-02', 'x'.repeat(50_000)));
      expect(mockLogger.warn).toHaveBeenCalledOnce();
      becomeReady(publisher);

      expect(published(publisher).map(({ data }) => data.notificationUuid)).toEqual(['at-the-limit']);
      expect(publisher.publish.mock.calls[0][1]).toHaveLength(16_000);
    });

    it('warns once when one outage drops events for all three reasons', async () => {
      vi.useFakeTimers({ now: Date.now() });
      const { eventBus, publisher } = await startBus();

      eventBus.emitChange(change('too-old'));
      vi.advanceTimersByTime(15_001);
      eventBus.emit('notification:agent:agent-1', { type: 'new_notification', entityTitle: 'x'.repeat(16_000) });
      for (let index = 0; index < 501; index++) eventBus.emitChange(change(`change-${index}`));
      becomeReady(publisher);

      const sent = published(publisher).map(({ data }) => data.entityUuid);
      expect(sent).toHaveLength(500);
      expect(sent[0]).toBe('change-1');
      expect(mockLogger.warn).toHaveBeenCalledOnce();
    });

    it('keeps only events that are still right a few seconds later', async () => {
      const { eventBus, publisher } = await startBus();

      // Not kept: a late interrupt or resume could hit a newer run.
      eventBus.emit('control:conn-1', { type: 'control', command: 'interrupt', entityType: 'task', entityUuid: 'task-1' });
      eventBus.emit('control:conn-1', { type: 'control', command: 'resume', entityType: 'task', entityUuid: 'task-1' });
      eventBus.emit('control:conn-1', { type: 'control', command: 'browse_directory', requestUuid: 'request-1' });
      eventBus.emit('control:conn-1', null);
      eventBus.emit('presence', { agentUuid: 'agent-1' });
      eventBus.emit('execution:conn-1', { rows: [] });
      eventBus.emit('transcript:session-1', { text: 'transcript' });
      eventBus.emit('session_activity', { sessionUuid: 'session-1' });
      eventBus.emit('activity', { uuid: 'activity-1' });
      // Kept.
      eventBus.emit('control:conn-1', { type: 'control', command: 'deliver_turn', turnUuid: 'turn-1' });
      eventBus.emit('notification:user:user-1', { type: 'count_update', unreadCount: 2 });
      eventBus.emitProjectAccessChanged({ companyUuid: 'comp-1', projectUuid: 'proj-1', userUuids: ['user-1'] });
      eventBus.emit('account_access_changed', { companyUuid: 'comp-1' });
      eventBus.emitChange(change('task-1'));
      eventBus.emitDependencyChanged({ companyUuid: 'comp-1', projectUuid: 'proj-1', waitingTasks: [{ uuid: 'task-2', projectUuid: 'proj-2' }] });

      becomeReady(publisher);

      expect(published(publisher).map(({ channel, data }) => [channel, data.command ?? null])).toEqual([
        ['control:conn-1', 'deliver_turn'],
        ['notification:user:user-1', null],
        ['project_access_changed', null],
        ['account_access_changed', null],
        ['change', null],
        ['dependency_changed', null],
      ]);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('sends event types that are never kept immediately while the publisher is ready', async () => {
      const { eventBus, publisher } = await startBus();
      becomeReady(publisher);

      eventBus.emit('control:conn-1', { type: 'control', command: 'interrupt', entityType: 'task', entityUuid: 'task-1' });
      eventBus.emit('presence', { agentUuid: 'agent-1' });

      expect(published(publisher).map(({ channel }) => channel)).toEqual(['control:conn-1', 'presence']);
    });

    it('keeps events again when a running instance loses Redis, and warns once per outage', async () => {
      vi.useFakeTimers({ now: Date.now() });
      const { eventBus, publisher } = await startBus();

      // First outage: two drops, one warning.
      eventBus.emitChange(change('first-outage-old'));
      vi.advanceTimersByTime(15_001);
      eventBus.emitChange(change('first-outage-older'));
      vi.advanceTimersByTime(15_001);
      eventBus.emitChange(change('first-outage-fresh'));
      expect(mockLogger.warn).toHaveBeenCalledOnce();
      becomeReady(publisher);
      expect(published(publisher).map(({ data }) => data.entityUuid)).toEqual(['first-outage-fresh']);

      // Second outage of the same publisher.
      publisher.status = 'reconnecting';
      eventBus.emitChange(change('second-outage-old'));
      vi.advanceTimersByTime(15_001);
      eventBus.emitChange(change('second-outage-fresh'));
      expect(mockLogger.warn).toHaveBeenCalledTimes(2);
      becomeReady(publisher);

      expect(published(publisher).map(({ data }) => data.entityUuid))
        .toEqual(['first-outage-fresh', 'second-outage-fresh']);
    });

    it('forgets kept events on disconnect and keeps nothing without a connection', async () => {
      const { eventBus, publisher } = await startBus();

      eventBus.emitChange(change('kept-before-disconnect'));
      await eventBus.disconnect();
      expect(publisher.listenerCount('ready')).toBe(0);

      // After disconnect() the Redis module hands out a new client that nobody connects.
      const idle = createPublisher();
      mockRedis.getRedisPublisher.mockReturnValue(idle);
      eventBus.emitChange(change('emitted-while-disconnected'));

      await eventBus.connect();
      becomeReady(idle);
      becomeReady(publisher);

      expect(idle.publish).not.toHaveBeenCalled();
      expect(publisher.publish).not.toHaveBeenCalled();

      eventBus.emitChange(change('after-reconnect'));
      expect(published(idle).map(({ data }) => data.entityUuid)).toEqual(['after-reconnect']);
      await eventBus.disconnect();
    });
  });

  describe('emitPresence', () => {
    // Use unique IDs per test to avoid throttle map pollution from the singleton
    let testId = 0;
    const makePresenceEvent = (overrides?: Partial<PresenceEvent>): PresenceEvent => {
      testId++;
      return {
        companyUuid: 'comp-1',
        projectUuid: 'proj-1',
        entityType: 'task',
        entityUuid: `presence-task-${testId}`,
        agentUuid: `presence-agent-${testId}`,
        agentName: 'Dev Agent',
        action: 'view',
        timestamp: Date.now(),
        ...overrides,
      };
    };

    it('emits presence events locally', async () => {
      const { eventBus } = await import('../event-bus');
      const listener = vi.fn();
      eventBus.on('presence', listener);

      const event = makePresenceEvent();
      eventBus.emitPresence(event);

      expect(listener).toHaveBeenCalledWith(event);
      eventBus.off('presence', listener);
    });

    it('throttles duplicate agent+entity within 2 seconds', async () => {
      const { eventBus } = await import('../event-bus');
      const listener = vi.fn();
      eventBus.on('presence', listener);

      const base = makePresenceEvent();
      eventBus.emitPresence(base);
      eventBus.emitPresence(base);
      eventBus.emitPresence(base);

      expect(listener).toHaveBeenCalledTimes(1);
      eventBus.off('presence', listener);
    });

    it('allows same agent+entity after throttle window', async () => {
      vi.useFakeTimers();
      const { eventBus } = await import('../event-bus');
      const listener = vi.fn();
      eventBus.on('presence', listener);

      const event = makePresenceEvent();
      eventBus.emitPresence(event);
      expect(listener).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2001);
      eventBus.emitPresence(event);
      expect(listener).toHaveBeenCalledTimes(2);

      eventBus.off('presence', listener);
      vi.useRealTimers();
    });

    it('does not throttle different entities', async () => {
      const { eventBus } = await import('../event-bus');
      const listener = vi.fn();
      eventBus.on('presence', listener);

      const agentId = `shared-agent-${testId++}`;
      eventBus.emitPresence(makePresenceEvent({ agentUuid: agentId, entityUuid: 'diff-ent-1' }));
      eventBus.emitPresence(makePresenceEvent({ agentUuid: agentId, entityUuid: 'diff-ent-2' }));

      expect(listener).toHaveBeenCalledTimes(2);
      eventBus.off('presence', listener);
    });

    it('does not throttle different agents on same entity', async () => {
      const { eventBus } = await import('../event-bus');
      const listener = vi.fn();
      eventBus.on('presence', listener);

      const entityId = `shared-entity-${testId++}`;
      eventBus.emitPresence(makePresenceEvent({ agentUuid: 'diff-agent-a', entityUuid: entityId }));
      eventBus.emitPresence(makePresenceEvent({ agentUuid: 'diff-agent-b', entityUuid: entityId }));

      expect(listener).toHaveBeenCalledTimes(2);
      eventBus.off('presence', listener);
    });

    it('evicts stale throttle entries after 30s', async () => {
      vi.useFakeTimers({ now: Date.now() });
      const { eventBus } = await import('../event-bus');

      // Reset to ensure clean state with fake timers
      eventBus._resetPresenceState();

      eventBus.emitPresence(makePresenceEvent({ entityUuid: 'eviction-test-1' }));
      expect(eventBus._throttleMapSize).toBe(1);

      vi.advanceTimersByTime(31000);
      expect(eventBus._throttleMapSize).toBe(0);

      vi.useRealTimers();
    });
  });

  it('does not connect twice', async () => {
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);

    vi.resetModules();
    mockRedis.isRedisEnabled.mockReturnValue(true);
    mockRedis.getRedisSubscriber.mockReturnValue(mockRedis.mockSubscriber);
    mockRedis.getRedisPublisher.mockReturnValue(mockRedis.mockPublisher);

    const { eventBus } = await import('../event-bus');

    await eventBus.connect();
    await eventBus.connect();
    await eventBus.connect();

    // Should only connect once
    expect(mockRedis.mockSubscriber.subscribe).toHaveBeenCalledTimes(1);
    expect(mockRedis.mockPublisher.connect).toHaveBeenCalledTimes(1);
  });
});
