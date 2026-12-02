"use strict";

// `diagnostics_channel` — Node's publish/subscribe and tracing-channel API.
//
// The channels, the registry and `TracingChannel` are the vendored dc-browser build (MIT); this
// adapter supplies the Node-shaped edges a browser polyfill does not need:
//
//   * `channel()`, `Channel#subscribe` and `tracingChannel()` throw Node's
//     `ERR_INVALID_ARG_TYPE`, not a bare `TypeError`;
//   * `Channel#publish` reports a throwing subscriber as an uncaught exception on the next tick,
//     which is what Node does, instead of the browser's
//     `window.dispatchEvent(new ErrorEvent(...))` path;
//   * the module exports Node's six names. dc-browser also exports `TracingChannel` and a
//     default object; Node exports neither.
//
// Node 26's `BoundedChannel`/`boundedChannel` and `Channel#withStoreScope` are not implemented
// (compat D94). `bindStore`/`runStores` work with `node:async_hooks`' `AsyncLocalStorage`.

const base = require("vendor/dc-browser");
const { invalidArgType } = require("internal/errors");

const Channel = base.Channel;

// `publish` below reads this field. A re-vendor that renames it would otherwise break only the
// subscriber-error path, at the first failing subscriber; fail loudly at load instead.
if (!Array.isArray(new Channel("__onde_probe")._subscribers)) {
    throw new Error("dc-browser: Channel no longer exposes _subscribers; re-apply the adapter");
}

// Node validates the subscription and reports the failure synchronously; the polyfill throws a
// bare TypeError, which loses the code callers switch on.
const subscribeBase = Channel.prototype.subscribe;
const subscribeChannel = function (subscription) {
    if (typeof subscription !== "function") {
        throw invalidArgType("subscription", "function", subscription);
    }
    return subscribeBase.call(this, subscription);
};
// The override keeps Node's method name (`Channel.prototype.subscribe.name`).
Object.defineProperty(subscribeChannel, "name", { value: "subscribe" });
Channel.prototype.subscribe = subscribeChannel;

// Node keeps publishing after a subscriber throws and rethrows the error as an uncaught exception
// on the next tick. Subscribing does not interrupt the publish (the vendor's arrays are
// copy-on-write), so the captured list is the stable snapshot Node promises.
Channel.prototype.publish = function publish(message) {
    const subscribers = this._subscribers;
    for (let index = 0; index < subscribers.length; index += 1) {
        try {
            const onMessage = subscribers[index];
            onMessage(message, this.name);
        } catch (error) {
            process.nextTick(() => {
                throw error;
            });
        }
    }
};

function channel(name) {
    if (typeof name !== "string" && typeof name !== "symbol") {
        throw invalidArgType("channel", "one of type string or symbol", name);
    }
    return base.channel(name);
}

function hasSubscribers(name) {
    return base.hasSubscribers(name);
}

function subscribe(name, subscription) {
    channel(name).subscribe(subscription);
}

function unsubscribe(name, subscription) {
    return channel(name).unsubscribe(subscription);
}

function tracingChannel(nameOrChannels) {
    if (typeof nameOrChannels === "string") return base.tracingChannel(nameOrChannels);
    if (nameOrChannels === null) {
        // Node dereferences `.start` on null and throws its plain TypeError; let the build agree.
        return base.tracingChannel(nameOrChannels);
    }
    if (typeof nameOrChannels !== "object") {
        throw invalidArgType(
            "nameOrChannels",
            "of type string or an instance of TracingChannel or Object",
            nameOrChannels,
        );
    }
    // Node converts the five channel slots and throws when one is absent; the build would return a
    // half-wired tracing object instead.
    for (const key of ["start", "end", "asyncStart", "asyncEnd", "error"]) {
        if (nameOrChannels[key] === undefined || nameOrChannels[key] === null) {
            throw new TypeError("Cannot convert undefined or null to object");
        }
    }
    return base.tracingChannel(nameOrChannels);
}

module.exports = {
    Channel,
    channel,
    hasSubscribers,
    subscribe,
    unsubscribe,
    tracingChannel,
};
