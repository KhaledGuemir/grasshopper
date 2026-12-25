import test from 'node:test';
import assert from 'node:assert/strict';

import { BACKPRESSURE, NetSession } from '../lib/net/webrtc.js';
import { CHANNEL, MSG } from '../lib/net/protocol.js';

/* A data channel that only records what it is asked to send. */
function fakeChannel(bufferedAmount = 0) {
  return {
    readyState: 'open',
    bufferedAmount,
    sent: [],
    send(data) {
      this.sent.push(data);
    },
  };
}
function fakeLink(stateBuffered = 0, ctrlBuffered = 0) {
  return { pc: { close() {} }, channels: { state: fakeChannel(stateBuffered), ctrl: fakeChannel(ctrlBuffered) } };
}
const session = { room: 'ROOM01', token: 't', peerId: 'p_host', hostPeerId: 'p_host', name: 'x' };
const snap = { t: MSG.SNAP, tick: 1, players: [] };

test('a host skips snapshots for a peer whose state channel is backed up', () => {
  const net = new NetSession({ role: 'host', session });
  const fast = fakeLink(0);
  const slow = fakeLink(BACKPRESSURE.stateBytes * 6);
  net.peers.set('p_fast', { id: 'p_fast', link: fast, open: true, relay: false });
  net.peers.set('p_slow', { id: 'p_slow', link: slow, open: true, relay: false });
  assert.equal(net.stateReady('p_fast'), true);
  assert.equal(net.stateReady('p_slow'), false, 'bufferedAmount is far above a couple of snapshots');
  assert.equal(net.stateBacklog('p_slow'), BACKPRESSURE.stateBytes * 6);
  assert.equal(net.stateReady('p_nobody'), false);
  /* even if the caller does not ask first, a droppable message is not queued */
  assert.equal(net.sendTo('p_slow', CHANNEL.STATE, snap, true), false);
  assert.equal(slow.channels.state.sent.length, 0);
  assert.equal(net.droppedMessages, 1);
  assert.equal(net.sendTo('p_fast', CHANNEL.STATE, snap, true), true);
  assert.equal(fast.channels.state.sent.length, 1);
  /* the peer drains: snapshots flow again */
  slow.channels.state.bufferedAmount = 4 * 1024;
  assert.equal(net.stateReady('p_slow'), true);
  assert.equal(net.sendTo('p_slow', CHANNEL.STATE, snap, true), true);
  assert.equal(slow.channels.state.sent.length, 1);
});

test('control messages are not dropped at the snapshot threshold', () => {
  const net = new NetSession({ role: 'host', session });
  const link = fakeLink(200 * 1024, 200 * 1024);
  net.peers.set('p_a', { id: 'p_a', link, open: true, relay: false });
  /* reliable traffic (chest opened, kill, chat) still goes out */
  assert.equal(net.sendTo('p_a', CHANNEL.CTRL, { t: MSG.EV, type: 'kill' }, false), true);
  assert.equal(link.channels.ctrl.sent.length, 1);
  assert.equal(net.droppedMessages, 0);
  /* a closed peer gets nothing and is never "ready" */
  net.peers.get('p_a').open = false;
  assert.equal(net.stateReady('p_a'), false);
  assert.equal(net.sendTo('p_a', CHANNEL.STATE, snap, true), false);
});

test('the HTTP relay keeps only a few droppable requests in flight per peer', async () => {
  const realFetch = globalThis.fetch;
  const pending = [];
  globalThis.fetch = () => new Promise((resolve) => {
    pending.push(() => resolve({ ok: true, json: async () => ({ ok: true }) }));
  });
  try {
    const net = new NetSession({ role: 'host', session });
    net.peers.set('p_a', { id: 'p_a', link: null, open: true, relay: true });
    net.peers.set('p_b', { id: 'p_b', link: null, open: true, relay: true });
    const limit = BACKPRESSURE.relayRequests;
    assert.ok(limit >= 2 && limit <= 4, 'a handful: enough to keep the pipe full, too few to queue');
    for (let i = 0; i < limit; i++) {
      assert.equal(net.stateReady('p_a'), true);
      assert.equal(net.sendTo('p_a', CHANNEL.STATE, snap, true), true);
    }
    assert.equal(net.stateBacklog('p_a'), limit);
    assert.equal(net.stateReady('p_a'), false, 'earlier snapshots are still on their way');
    assert.equal(net.sendTo('p_a', CHANNEL.STATE, snap, true), false, 'the next one is skipped, not queued');
    assert.equal(net.droppedMessages, 1);
    /* one slow peer does not hold back another */
    assert.equal(net.stateReady('p_b'), true);
    assert.equal(net.sendTo('p_b', CHANNEL.STATE, snap, true), true);
    /* reliable traffic is never skipped for back-pressure, and a droppable
       control message (a damage notice) is not held to the snapshot limit */
    assert.equal(net.sendTo('p_a', CHANNEL.CTRL, { t: MSG.EV, type: 'chest' }, false), true);
    assert.equal(net.sendTo('p_a', CHANNEL.CTRL, { t: MSG.EV, type: 'damage' }, true), true);
    assert.equal(pending.length, limit + 3);
    /* a request completes: room for one more */
    pending.shift()();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(net.stateBacklog('p_a'), limit - 1);
    assert.equal(net.stateReady('p_a'), true);
    assert.equal(net.sendTo('p_a', CHANNEL.STATE, snap, true), true);
    while (pending.length) pending.shift()();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(net.stateBacklog('p_a'), 0);
    assert.equal(net.pendingRelay, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a guest drops its own stale inputs the same way', () => {
  const net = new NetSession({ role: 'client', session: { ...session, peerId: 'p_guest' } });
  net.link = fakeLink(100 * 1024);
  assert.equal(net.stateReady(), false);
  assert.equal(net.send(CHANNEL.STATE, { t: MSG.INPUT, seq: 1 }, true), false);
  assert.equal(net.droppedMessages, 1);
  net.link.channels.state.bufferedAmount = 0;
  assert.equal(net.stateReady(), true);
  assert.equal(net.send(CHANNEL.STATE, { t: MSG.INPUT, seq: 2 }, true), true);
  assert.equal(JSON.parse(net.link.channels.state.sent[0]).seq, 2);
});
