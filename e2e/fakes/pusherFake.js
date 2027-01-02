// Stubbed pusher-js for duel browser tests, served in place of the real
// Vite-optimized dep via page.route. Two pages in one browser context
// share a BroadcastChannel bus, so client events relay between pages
// deterministically; membership and connection state are driven
// explicitly by the test through the __ helpers below — presence
// convergence is never simulated on timers.
//
// Addressing: the bus name comes from window.__PUSHER_FAKE_BUS__ (set by
// addInitScript per test). The latest instance is window.__pusherFake.

class Members {
	constructor() {
		this.reset();
	}
	reset() {
		this.members = {};
		this.count = 0;
		this.myID = null;
		this.me = null;
	}
	setMyID(id) {
		this.myID = id;
		this.me = this.get(id);
	}
	onSubscription(members) {
		this.members = {};
		for (const m of members) {
			this.members[m.id] = m.info;
		}
		this.count = members.length;
		this.me = this.get(this.myID);
	}
	get(id) {
		if (Object.prototype.hasOwnProperty.call(this.members, id)) {
			return { id, info: this.members[id] };
		}
		return null;
	}
	each(callback) {
		for (const id of Object.keys(this.members)) {
			callback(this.get(id));
		}
	}
	addMember(member) {
		if (this.get(member.id) === null) {
			this.count++;
		}
		this.members[member.id] = member.info;
		if (member.id === this.myID) {
			this.me = this.get(member.id);
		}
		return this.get(member.id);
	}
	removeMember(id) {
		const member = this.get(id);
		if (member) {
			delete this.members[id];
			this.count--;
			if (id === this.myID) {
				this.me = null;
			}
		}
		return member;
	}
}

class FakeChannel {
	constructor(pusher, name) {
		this.pusher = pusher;
		this.name = name;
		this.subscribed = false;
		this.subscriptionPending = false;
		this.handlers = new Map();
		this.members = name.startsWith('presence-') ? new Members() : null;
		if (this.members) {
			this.members.setMyID(pusher.userId);
			this.members.addMember({ id: pusher.userId, info: { name: pusher.userName } });
		}
	}
	bind(event, callback) {
		const list = this.handlers.get(event) ?? [];
		list.push(callback);
		this.handlers.set(event, list);
		return this;
	}
	unbind(event, callback) {
		if (!event) {
			this.handlers.clear();
			return this;
		}
		if (!callback) {
			this.handlers.delete(event);
			return this;
		}
		const list = this.handlers.get(event) ?? [];
		this.handlers.set(
			event,
			list.filter((cb) => cb !== callback)
		);
		return this;
	}
	dispatch(event, data, metadata) {
		for (const cb of this.handlers.get(event) ?? []) {
			cb(data, metadata);
		}
	}
	trigger(event, data) {
		return this.pusher.__trigger(this, event, data);
	}
}

export default class Pusher {
	constructor(key, options = {}) {
		this.key = key;
		const params = options.channelAuthorization?.params ?? {};
		this.userName = params.username ?? 'anon';
		this.userId = params.user_id ?? this.userName;
		this.channels = new Map();
		// retained after unsubscribe so tests can inject stale events
		// into a dead channel (scenario: idempotent teardown guard)
		this.__history = new Map();
		this.__latestGame = '';
		this.__triggers = [];
		this.__unsubscribed = [];
		// every presence dispatch this instance performed, for ordering asserts
		this.__memberEvents = [];
		this.__disconnected = false;
		this.__holdBus = false;
		this.__held = [];
		this.connection = {
			state: 'initialized',
			handlers: new Map(),
			bind: (event, callback) => {
				const list = this.connection.handlers.get(event) ?? [];
				list.push(callback);
				this.connection.handlers.set(event, list);
			},
		};
		const busName = window.__PUSHER_FAKE_BUS__ ?? 'pusher-fake-default';
		this.bus = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(busName) : null;
		this.bus?.addEventListener('message', (event) => {
			const msg = event.data;
			if (!msg || msg.senderId === this.userId) {
				return;
			}
			const channel = this.channels.get(msg.channel);
			// real pusher-js delivers nothing to unsubscribed channels
			if (!channel || !channel.subscribed) {
				return;
			}
			// presence channels deliver the sender's user_id as metadata
			const metadata = msg.channel.startsWith('presence-') ? { user_id: msg.senderId } : {};
			channel.dispatch(msg.event, msg.data, metadata);
		});
		// test helpers as own properties so generic dispatch can call them
		this.__holdBus = (on = true) => {
			this.__holdBusFlag = on;
		};
		this.__releaseBus = () => {
			this.__holdBusFlag = false;
			const held = this.__held.splice(0, this.__held.length);
			for (const message of held) {
				this.bus?.postMessage(message);
			}
		};
		this.__snapshot = (name, members) => {
			this.__channel(name).members?.onSubscription(members);
		};
		this.__memberAddedCount = (name, id) =>
			this.__memberEvents.filter(
				(e) => e.channel === name && e.event === 'pusher:member_added' && e.id === id
			).length;
		this.__dispatchStale = (name, event, data, metadata) => {
			const channel = this.__history.get(name);
			if (!channel) {
				throw new Error(`no historical fake channel: ${name}`);
			}
			channel.dispatch(event, data, metadata);
		};
		this.__holdBusFlag = false;
		window.__pusherFake = this;
	}

	subscribe(name) {
		let channel = this.channels.get(name);
		if (!channel) {
			channel = new FakeChannel(this, name);
			this.channels.set(name, channel);
			this.__history.set(name, channel);
			if (name.startsWith('presence-game-')) {
				this.__latestGame = name;
			}
		}
		channel.subscriptionPending = true;
		return channel;
	}

	unsubscribe(name) {
		this.__unsubscribed.push(name);
		const channel = this.channels.get(name);
		if (channel) {
			channel.subscribed = false;
			channel.subscriptionPending = false;
			// unsubscribed channels are gone, exactly like pusher-js;
			// the object survives in __history for stale-event injection
			this.channels.delete(name);
		}
	}

	disconnect() {
		this.__disconnected = true;
		const previous = this.connection.state;
		this.connection.state = 'disconnected';
		for (const channel of this.channels.values()) {
			channel.subscribed = false;
			channel.subscriptionPending = false;
			channel.members?.reset();
			if (channel.members) {
				channel.members.setMyID(this.userId);
			}
		}
		this.bus?.close();
		for (const cb of this.connection.handlers.get('state_change') ?? []) {
			cb({ previous, current: 'disconnected' });
		}
	}

	__trigger(channel, event, data) {
		const delivered = channel.subscribed && !this.__disconnected;
		this.__triggers.push({
			channel: channel.name,
			event,
			data: data === undefined ? data : JSON.parse(JSON.stringify(data)),
			delivered,
		});
		if (!delivered) {
			return false;
		}
		const message = {
			channel: channel.name,
			event,
			data,
			senderId: this.userId,
			senderName: this.userName,
		};
		if (this.__holdBusFlag) {
			this.__held.push(message);
			return true;
		}
		this.bus?.postMessage(message);
		return true;
	}

	// --- test-only controls (window.__pusherFake.__*) ---

	__channel(name) {
		const channel = this.channels.get(name);
		if (!channel) {
			throw new Error(`no such fake channel: ${name}`);
		}
		return channel;
	}

	__succeed(name) {
		const channel = this.__channel(name);
		channel.subscribed = true;
		channel.subscriptionPending = false;
		this.__memberEvents.push({ channel: name, event: 'pusher:subscription_succeeded' });
		channel.dispatch('pusher:subscription_succeeded', channel.members);
	}

	__join(name, member) {
		const channel = this.__channel(name);
		channel.members?.addMember(member);
		this.__memberEvents.push({ channel: name, event: 'pusher:member_added', id: member.id });
		channel.dispatch('pusher:member_added', { id: member.id, info: member.info });
	}

	__leave(name, userId) {
		const channel = this.__channel(name);
		const removed = channel.members?.removeMember(userId);
		channel.dispatch('pusher:member_removed', {
			id: userId,
			info: removed?.info ?? {},
		});
	}

	__fail(name, status = 403) {
		const channel = this.__channel(name);
		channel.dispatch('pusher:subscription_error', { status, type: 'AuthError', error: 'stub auth failure' });
	}

	__dispatch(name, event, data, metadata) {
		this.__channel(name).dispatch(event, data, metadata);
	}

	__setConnection(previous, current) {
		this.connection.state = current;
		if (current === 'unavailable' || current === 'failed' || current === 'disconnected') {
			// pusher-js drops subscriptions and resets presence membership
			for (const channel of this.channels.values()) {
				channel.subscribed = false;
				channel.subscriptionPending = false;
				channel.members?.reset();
				if (channel.members) {
					channel.members.setMyID(this.userId);
				}
			}
		}
		for (const cb of this.connection.handlers.get('state_change') ?? []) {
			cb({ previous, current });
		}
	}
}
