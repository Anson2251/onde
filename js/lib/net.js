"use strict";

// `net` — TCP and Unix sockets over the M4 handle bridge (ADR-0006).
//
// The Rust transport owns the socket; this file owns Node's surface over it:
//
//   * `Socket` is a `stream.Duplex`, so `pause`/`resume`/`pipe`/`pipeline`/backpressure are the
//     M3 stream layer, not a reimplementation. `_read` issues exactly one `read` command at a
//     time; `pause()` sends `readStop`; every `data` event is a `push()`.
//   * `write()` backpressure is Node's: the return value is `false` once the bytes handed to the
//     host but not yet drained reach the writable high-water mark. The task's `drain` event is a
//     *queue-empty* signal; this surface emits the public `'drain'` only after a write returned
//     `false` (m4-plan §4).
//   * `'close'` is driven by the handle's `closed` event, which is always last and carries
//     `hadError`. A user `destroy(err)` is emitted locally: the error never crosses the bridge.
//   * `setTimeout` is a JS timer (ADR-0006 §5); the task has no idle timer.
//
// Gaps recorded for M4 (D40): there is no JS-visible fd, so `new net.Socket({ fd })`,
// `socket._handle` and `socket.fd` do not exist. `cluster`/`SO_REUSEPORT` are out of scope.

const internal = require("./internal/net.js");
const {
    coded: codedError,
    describeValue,
    invalidArgType,
    invalidArgValue,
    outOfRange,
} = require("./internal/errors.js");
const {
    nextId,
    command,
    setHandleId,
    handleIdOf,
    isHttpParsed,
    addressToNode,
    errorFromPayload,
    normalizeConnectArgs,
    normalizeConnectOptions,
    connectHostArgs,
    normalizeListenArgs,
    normalizeListenOptions,
    listenHostArgs,
    normalizeBoolean,
    normalizeU32,
} = internal;

let BufferCtor = null;
try {
    BufferCtor = require("buffer").Buffer;
} catch (_) {
    BufferCtor = require("./buffer.js");
}
const Buffer = BufferCtor;

let streamModule = null;
try {
    streamModule = require("stream");
} catch (_) {
    streamModule = require("./stream.js");
}
const { Duplex } = streamModule;

let EventEmitterCtor = null;
try {
    EventEmitterCtor = require("events");
} catch (_) {
    EventEmitterCtor = require("./events.js");
}
const EventEmitter = EventEmitterCtor;

const MAX_CHUNK = 64 * 1024;
const DEFAULT_HIGH_WATER_MARK = 16 * 1024;
const TIMEOUT_MAX = 2147483647;

// Internal: the host's write queue emptied. Unlike the public `'drain'`, this fires after `end()`
// too, which is what `_final` needs (see there).
const kHostFlushed = Symbol("onde.net.hostFlushed");

// `process.nextTick` exists once bootstrap has run; a checkout of this file before it is loaded
// should still work, so fall back to the microtask queue.
const scheduleTick =
    typeof process !== "undefined" && process !== null && typeof process.nextTick === "function"
        ? (fn, arg) => process.nextTick(fn, arg)
        : (fn, arg) => queueMicrotask(() => fn(arg));

// --- errors ----------------------------------------------------------------------------------

function socketClosedError(syscall) {
    return codedError(
        Error,
        "ERR_SOCKET_CLOSED",
        `Socket is closed${syscall === undefined ? "" : ` (${syscall})`}`,
    );
}

function serverNotRunningError() {
    return codedError(Error, "ERR_SERVER_NOT_RUNNING", "Server is not running.");
}

function socketAlreadyConnectedError() {
    return codedError(Error, "ERR_SOCKET_IS_CONNECTED", "Socket is already connected");
}

// --- byte helpers ----------------------------------------------------------------------------

function byteLengthOf(chunk, encoding) {
    if (typeof chunk === "string") {
        try {
            return Buffer.byteLength(chunk, encoding || "utf8");
        } catch (_) {
            return chunk.length;
        }
    }
    return chunk !== null && chunk !== undefined && typeof chunk.length === "number"
        ? chunk.length
        : 0;
}

// --- Socket ----------------------------------------------------------------------------------

class Socket extends Duplex {
    constructor(options) {
        const settings = options === undefined || options === null ? {} : options;
        if (typeof settings !== "object") throw invalidArgType("options", "object", settings);

        // `emitClose: false` because the handle's `closed` event is the only authority on when the
        // socket is gone (H2: always last, exactly once) and it carries `hadError`.
        super({
            allowHalfOpen: settings.allowHalfOpen === true,
            highWaterMark: settings.highWaterMark,
            readableHighWaterMark: settings.readableHighWaterMark,
            writableHighWaterMark: settings.writableHighWaterMark,
            emitClose: false,
            autoDestroy: settings.autoDestroy !== false,
            decodeStrings: true,
        });

        this._handleId = 0;
        this._handleActive = false;
        this._handleClosed = false;
        this._closeEmitted = false;
        this._connecting = false;
        this._connected = false;
        this._reading = false;
        this._readPaused = false;
        this._readEnded = false;
        this._writeEnded = false;
        this._pendingWriteBytes = 0;
        this._needDrain = false;
        this._hadError = false;
        this._local = null;
        this._remote = null;
        this._alpn = null;
        this._bytesRead = 0;
        this._bytesWritten = 0;
        this._timeoutMs = 0;
        this._idleTimer = null;
        this._refed = true;
        this._noDelay = null;
        this._keepAlive = null;
        this._server = null;
        // TLS (m4-plan §2.5): the normalized payload the bridge carries, plus what `connected`
        // reported. A plain socket has `_tlsOptions === null` and `encrypted === false`.
        this._tlsOptions =
            settings.tlsOptions === undefined || settings.tlsOptions === null
                ? null
                : settings.tlsOptions;
        this._encrypted = settings.encrypted === true || this._tlsOptions !== null;
        this._authorized = false;
        this._authorizationError = null;
        this._protocol = settings.protocol === undefined ? null : settings.protocol;

        // Internal constructor path: an accepted connection or a TLS-established socket. Not public
        // API; `new net.Socket()` never has a handle until `connect()`.
        if (typeof settings.handle === "number" && settings.handle > 0) {
            this._adopt(settings.handle, {
                remote: settings.remote,
                local: settings.local,
                // An accepted socket is already connected: there is no `connect` event for it, but a
                // consumer may attach at once.
                connected: true,
            });
            // An accepted TLS socket arrives with ALPN/TLS details already known (`Connection` is
            // emitted after the handshake), so a `secureConnection` listener sees a complete socket.
            if (settings.alpn !== undefined && settings.alpn !== null) this._alpn = settings.alpn;
            // A server socket is never "authorized" without a verified client certificate, which M4
            // does not support; Node reports `false` with a null error there too.
            this._authorized = false;
            this._authorizationError = null;
            if (settings.server !== undefined) this._server = settings.server;
            // Accepted connections hold their own loop ref in Node. The bridge does not take one for
            // a task-minted handle, so take it here (idempotent, H3).
            this._send("ref", []);
        }

        if (this._timeoutMs > 0) this._touchIdle();
    }

    _adopt(id, info) {
        this._handleId = id;
        this._handleActive = true;
        setHandleId(this, id);
        internal.register(id, (name, payload) => this._onHandleEvent(name, payload));
        if (info !== undefined && info !== null) {
            if (info.connected === true) this._connected = true;
            if (info.local !== undefined && info.local !== null)
                this._local = addressToNode(info.local);
            if (info.remote !== undefined && info.remote !== null) {
                this._remote = addressToNode(info.remote);
            }
        }
    }

    // One sink for the whole handle. It keeps `data`/`end`/`drain`/`error`/`closed` in this class
    // and forwards every event to observers (the HTTP surface composes here instead of replacing
    // the bootstrap's single sink per id).
    _onHandleEvent(name, payload) {
        switch (name) {
            case "connected": {
                if (this.destroyed || this._handleClosed) break;
                this._connecting = false;
                this._connected = true;
                if (payload.local !== undefined) this._local = addressToNode(payload.local);
                if (payload.remote !== undefined) this._remote = addressToNode(payload.remote);
                this._alpn = payload.alpn === undefined ? null : payload.alpn;
                this._protocol = payload.protocol === undefined ? null : payload.protocol;
                if (this._encrypted) {
                    const tls = this._tlsOptions === null ? {} : this._tlsOptions;
                    // A server socket only becomes "authorized" with a verified *client* certificate, which
                    // M4 does not support; Node reports `authorized: false` there as well.
                    const serverSide = tls.certPem !== undefined;
                    this._authorized = serverSide ? false : tls.rejectUnauthorized !== false;
                    this._authorizationError = this._authorized
                        ? null
                        : serverSide
                          ? null
                          : "UNABLE_TO_VERIFY_LEAF_SIGNATURE";
                }
                this._applyPendingOptions();
                this._touchIdle();
                this.emit("connect");
                this.emit("ready");
                // A client socket reads in the background in Node (a paused stream still buffers, and a
                // peer FIN is noticed). Arm one read after `'connect'`/`'ready'` have run, so a consumer
                // attached in those listeners has already asked; without a consumer the chunk is buffered
                // in the readable (`_read` bounds further pulls with the high-water mark).
                const readable = this._readableState;
                if (
                    !this._readPaused &&
                    !this._reading &&
                    !this._readEnded &&
                    readable !== undefined &&
                    readable.length === 0 &&
                    readable.flowing !== true &&
                    readable.readableListening !== true
                ) {
                    this._startRead();
                }
                break;
            }
            case "data": {
                this._bytesRead += payload.length;
                this._reading = false;
                this._touchIdle();
                // Node hands the surface a Buffer; the bridge payload is a Uint8Array. A view (not a
                // copy) keeps the per-read allocation at one.
                this.push(
                    Buffer.isBuffer(payload)
                        ? payload
                        : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength),
                );
                break;
            }
            case "end": {
                this._reading = false;
                this._readEnded = true;
                this.push(null);
                // `push(null)` only schedules `'end'` when a consumer is flowing or listening; Node also
                // emits it for a paused socket whose buffer is empty (the auto half-close then runs and
                // the handle can close). `read(0)` is the stream's own "re-check EOF" path and does not
                // pull more bytes once `ended` is set.
                this.read(0);
                break;
            }
            case "drain": {
                this._pendingWriteBytes = 0;
                this._touchIdle();
                // The queue emptied at the host. Reported even after `end()`, because `_final`
                // waits for it before letting the writable report `'finish'`.
                this.emit(kHostFlushed);
                if (this._needDrain && !this._writeEnded && !this.writableEnded) {
                    this._needDrain = false;
                    this.emit("drain");
                }
                break;
            }
            case "error": {
                // The payload already is the JS `Error` the op path would produce. Emit it with the
                // socket's own name; the following `closed` emits `'close'`.
                //
                // A local `destroy()` wins: Node never emits the connect/read error for a socket the
                // user already destroyed, and a `destroy(err)` already emitted its error locally.
                const destroyedLocally = this.destroyed;
                this._hadError = true;
                if (!destroyedLocally) {
                    this.destroy();
                    this.emit("error", errorFromPayload(payload));
                }
                break;
            }
            case "closed": {
                this._handleClosed = true;
                this._reading = false;
                this._readEnded = true;
                if (payload !== null && payload !== undefined && payload.hadError === true) {
                    this._hadError = true;
                }
                this._clearIdleTimer();
                if (this._handleId > 0) internal.release(this._handleId);
                // If the peer's FIN pushed `null` into a readable nobody has drained yet, Node still
                // emits `'end'` before `'close'`; destroying the stream here would make the scheduled
                // `end` tick bail out on `state.destroyed`. Wait for it when it is already pending.
                const readable = this._readableState;
                if (
                    readable !== undefined &&
                    readable.ended &&
                    !readable.endEmitted &&
                    !readable.destroyed &&
                    // Only a consuming side will emit `'end'`; with no consumer (and no `'readable'`
                    // listener) Node closes without an `'end'`, and waiting for one here would swallow
                    // `'close'` and leak the destroyed state.
                    (readable.flowing === true || readable.readableListening === true)
                ) {
                    this.once("end", () => this._finishHostClose());
                } else {
                    this._finishHostClose();
                }
                break;
            }
            default: {
                // Parsed-mode events (`request`, `response`, `body`, `messageEnd`, `upgrade`,
                // `clientError`) and anything future: expose them as socket events for the HTTP layer.
                this.emit(name, payload);
                break;
            }
        }
        internal.emitHandleEvent(this, name, payload);
    }

    _finishHostClose() {
        if (!this.destroyed) this.destroy();
        this._scheduleClose();
    }

    _scheduleClose() {
        scheduleTick(() => this._emitClose());
    }

    _emitClose() {
        if (this._closeEmitted) return;
        this._closeEmitted = true;
        this._handleActive = false;
        this._connecting = false;
        this.emit("close", this._hadError);
    }

    _send(name, args) {
        if (this._handleId <= 0 || this._handleClosed) return;
        try {
            command(this._handleId, name, args);
        } catch (_) {
            // A command to a handle the task already dropped is ignored by the bridge (H5). A
            // synchronous validation error from `host.net` is a programming error in this file, not
            // something a user write should turn into a throw; the next `error`/`closed` event tells
            // the real story.
        }
    }

    _startRead() {
        if (this._handleClosed || this.destroyed || this._readEnded) return false;
        if (!this._handleActive || this._handleId <= 0) return false;
        // Parsed mode owns the byte stream (the HTTP codec's `read` is a body resume, not a raw
        // pull); a raw read here would move bytes the parser must see.
        if (isHttpParsed(this)) return false;
        if (this._reading) return false;
        // No `_connected` guard: a `read` issued while the connect task is still resolving is queued
        // in the task's command channel and becomes the first read once it is connected. Guarding
        // here would leave the stream's `state.reading` stuck at `true` when a `'data'` listener was
        // attached before `'connect'`.
        this._reading = true;
        this._send("read", [MAX_CHUNK]);
        return true;
    }

    // -- readable -------------------------------------------------------------------------------

    _read() {
        if (this._readPaused || !this._startRead()) {
            // The stream sets `state.reading` before calling `_read`. Returning without a pending push
            // must clear it, or no later `read()`/`resume()` would ever ask again.
            if (this._readableState !== undefined) this._readableState.reading = false;
        }
    }

    read(n) {
        // An explicit `read()` is a consumer ask even while flowing is paused; `read(0)` is not.
        if (n === undefined || n === null || Number(n) > 0) this._readPaused = false;
        return super.read(n);
    }

    pause() {
        this._readPaused = true;
        const result = super.pause();
        if (!this._readEnded && !this._handleClosed) {
            this._reading = false;
            this._send("readStop", []);
        }
        return result;
    }

    resume() {
        this._readPaused = false;
        const result = super.resume();
        const state = this._readableState;
        if (
            state !== undefined &&
            state.flowing === true &&
            state.length === 0 &&
            !this._readEnded &&
            !this._reading &&
            !this._handleClosed &&
            !this.destroyed
        ) {
            // `pause()` may have cancelled a read that the stream had already asked for; without
            // re-arming, a resume after that point would stall with no outstanding read.
            this._startRead();
        }
        return result;
    }

    // -- writable -------------------------------------------------------------------------------

    write(chunk, encoding, cb) {
        const size = byteLengthOf(chunk, typeof encoding === "string" ? encoding : undefined);
        const result = super.write(chunk, encoding, cb);
        const writable = this._writableState;
        // `writeOrBuffer` marks its own `needDrain` as soon as a single chunk is larger than the
        // high-water mark, even though `_write` has already handed it to the task. The public
        // `'drain'` is the task's queue-empty signal gated on a `false` return (m4-plan §4), so this
        // class owns it: clear the stream's flag and track the bytes still with the task instead.
        if (writable !== undefined) writable.needDrain = false;
        this._pendingWriteBytes += size;
        const highWaterMark =
            writable === undefined ? DEFAULT_HIGH_WATER_MARK : writable.highWaterMark;
        if (this._pendingWriteBytes >= highWaterMark) {
            this._needDrain = true;
            return false;
        }
        return result;
    }

    get writableLength() {
        return this._pendingWriteBytes;
    }

    get writableNeedDrain() {
        return this._needDrain;
    }

    _write(chunk, encoding, cb) {
        if (this._handleClosed || this.destroyed || !this._handleActive || this._handleId <= 0) {
            // Node's `new net.Socket()` has no handle until `connect()`; a write before then is
            // ERR_SOCKET_CLOSED, not an infinite buffer.
            cb(socketClosedError("write"));
            return;
        }
        this._bytesWritten += chunk.length;
        this._touchIdle();
        try {
            command(this._handleId, "write", [chunk]);
        } catch (error) {
            cb(error);
            return;
        }
        cb();
    }

    _final(cb) {
        if (!this._handleClosed && this._handleActive && this._handleId > 0 && !this._writeEnded) {
            this._writeEnded = true;
            this._send("end", []);
            // Node keeps reading after `end()` so the peer's FIN can still be noticed (half-close).
            // The bridge only reads on demand, so arm one read here: without it a socket whose write
            // side finished but whose readable nobody consumes would never see EOF and its handle would
            // outlive the process. Any bytes read are kept in the readable; `_read` still bounds the
            // rest by the high-water mark.
            if (!this._readEnded && !this._reading && !this._handleClosed) {
                this._reading = true;
                this._send("read", [MAX_CHUNK]);
            }
        }
        // `'finish'` is what lets auto-destroy close the handle, and `destroy` discards whatever the
        // host has not written yet. A reply queued from an `'end'` handler can still be in that
        // queue, so report the writable finished only once the host reports it flushed.
        if (this._pendingWriteBytes <= 0 || this._handleClosed) {
            cb();
            return;
        }
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            this.removeListener(kHostFlushed, done);
            this.removeListener("close", done);
            cb();
        };
        this.once(kHostFlushed, done);
        this.once("close", done);
    }

    _destroy(err, cb) {
        this._clearIdleTimer();
        this._readEnded = true;
        if (err !== null && err !== undefined) this._hadError = true;
        const waitForHost = this._handleActive && !this._handleClosed && this._handleId > 0;
        if (waitForHost) this._send("destroy", []);
        cb(err === undefined ? null : err);
        if (!waitForHost) this._scheduleClose();
    }

    _applyPendingOptions() {
        if (this._noDelay !== null) this._send("setNoDelay", [this._noDelay]);
        if (this._keepAlive !== null) {
            this._send("setKeepAlive", [this._keepAlive.enable, this._keepAlive.delay]);
        }
    }

    // -- Node API -------------------------------------------------------------------------------

    connect(...args) {
        if (this._handleActive && !this._handleClosed) throw socketAlreadyConnectedError();
        const parsed = normalizeConnectArgs(args);
        const settings = normalizeConnectOptions(parsed.options);
        if (typeof parsed.callback === "function") this.once("connect", parsed.callback);

        this._connecting = true;
        this._connected = false;
        this._hadError = false;
        const id = nextId();
        this._adopt(id, null);
        try {
            command(id, "connect", connectHostArgs(settings, this._tlsOptions));
        } catch (error) {
            // Argument errors are synchronous (m4-plan §2.2); leave the socket usable for a retry.
            internal.release(id);
            this._handleActive = false;
            this._handleId = 0;
            setHandleId(this, 0);
            this._connecting = false;
            throw error;
        }
        if (!this._refed) command(id, "unref", []);
        this._touchIdle();
        return this;
    }

    ref() {
        if (!this._refed) {
            this._refed = true;
            if (this._handleActive && !this._handleClosed) this._send("ref", []);
        }
        return this;
    }

    unref() {
        if (this._refed) {
            this._refed = false;
            if (this._handleActive && !this._handleClosed) this._send("unref", []);
        }
        return this;
    }

    setTimeout(msecs, callback) {
        if (callback !== undefined) {
            if (typeof callback !== "function")
                throw invalidArgType("callback", "function", callback);
            this.once("timeout", callback);
        }
        const delay = Number(msecs);
        if (!Number.isFinite(delay) || delay <= 0) {
            this._timeoutMs = 0;
            this._clearIdleTimer();
            return this;
        }
        this._timeoutMs = Math.min(Math.trunc(delay), TIMEOUT_MAX);
        this._touchIdle();
        return this;
    }

    get timeout() {
        return this._timeoutMs;
    }

    set timeout(msecs) {
        this.setTimeout(msecs);
    }

    _touchIdle() {
        if (this._timeoutMs <= 0 || this._handleClosed || this.destroyed) {
            this._clearIdleTimer();
            return;
        }
        this._clearIdleTimer();
        const timer = setTimeout(() => {
            this._idleTimer = null;
            if (this._handleClosed || this.destroyed) return;
            this.emit("timeout");
        }, this._timeoutMs);
        // Node's stream timeouts are unref'd: the socket itself keeps the loop alive, not the timer.
        if (timer !== null && timer !== undefined && typeof timer.unref === "function")
            timer.unref();
        this._idleTimer = timer;
    }

    _clearIdleTimer() {
        if (this._idleTimer !== null) {
            clearTimeout(this._idleTimer);
            this._idleTimer = null;
        }
    }

    setNoDelay(noDelay) {
        const value = normalizeBoolean(noDelay, "noDelay", true);
        this._noDelay = value;
        if (this._connected && !this._handleClosed) this._send("setNoDelay", [value]);
        return this;
    }

    setKeepAlive(enable, initialDelay) {
        const on = enable === undefined || enable === null ? false : Boolean(enable);
        const delay = normalizeU32(initialDelay, "initialDelay", 0);
        this._keepAlive = { enable: on, delay };
        if (this._connected && !this._handleClosed) this._send("setKeepAlive", [on, delay]);
        return this;
    }

    destroySoon() {
        this.end();
        return this;
    }

    resetAndDestroy() {
        // Node arms `SO_LINGER(0)` (so the close sends RST, not FIN) and then destroys the socket.
        // The bridge has a dedicated command for exactly that: the peer observes `ECONNRESET`.
        if (this._handleActive && !this._handleClosed && this._handleId > 0) {
            this._send("reset", []);
        }
        this.destroy();
        return this;
    }

    address() {
        // Node returns `{}` when the socket has no IP address (an unconnected socket or a Unix
        // socket); `server.address()` is the one that reports a pipe path, as a string.
        if (this._local === null || this._local.family === "unix") return {};
        return this._local;
    }

    get connecting() {
        return this._connecting;
    }

    get pending() {
        return this._connecting;
    }

    get readyState() {
        if (this._handleClosed || this.destroyed) return "closed";
        if (this._connecting || !this._connected) return "opening";
        if (this._readEnded && !this._writeEnded) return "readOnly";
        if (this._writeEnded && !this._readEnded) return "writeOnly";
        return "open";
    }

    get remoteAddress() {
        return this._remote === null || this._remote.family === "unix"
            ? undefined
            : this._remote.address;
    }

    get remotePort() {
        return this._remote === null || this._remote.family === "unix"
            ? undefined
            : this._remote.port;
    }

    get remoteFamily() {
        return this._remote === null || this._remote.family === "unix"
            ? undefined
            : this._remote.family;
    }

    get localAddress() {
        return this._local === null || this._local.family === "unix"
            ? undefined
            : this._local.address;
    }

    get localPort() {
        return this._local === null || this._local.family === "unix" ? undefined : this._local.port;
    }

    get bytesRead() {
        return this._bytesRead;
    }

    get bytesWritten() {
        return this._bytesWritten;
    }

    /// True for a TLS socket. Node's `net.Socket` has no such property; it is additive here so a
    /// `net.Socket` reference can answer the same question as a `tls.TLSSocket`.
    get encrypted() {
        return this._encrypted;
    }

    /// Whether the peer certificate was verified. Always true for a handshake that used
    /// `rejectUnauthorized` (rustls aborts the connection otherwise), false when it was disabled.
    get authorized() {
        return this._encrypted ? this._authorized : false;
    }

    /// `null` when authorized, else the code Node would report for an unverified peer.
    get authorizationError() {
        return this._encrypted ? this._authorizationError : null;
    }

    /// `"http/1.1"` when negotiated, `false` for a TLS socket without ALPN (Node's shape), `null`
    /// for a plain socket.
    get alpnProtocol() {
        if (!this._encrypted) return null;
        return this._alpn === null || this._alpn === undefined ? false : this._alpn;
    }

    /// `"TLSv1.3"`/`"TLSv1.2"` for a TLS socket, `null` for a plain one.
    getProtocol() {
        return this._encrypted ? this._protocol : null;
    }

    /// No X.509 parser is linked in M4 (D41): the shape is an object, the fields are absent.
    getPeerCertificate() {
        return {};
    }

    get server() {
        return this._server;
    }

    set server(value) {
        this._server = value;
    }
}

// --- Server ----------------------------------------------------------------------------------

class Server extends EventEmitter {
    constructor(options, connectionListener) {
        super();
        let settings = options;
        // `new net.Server(connectionListener)` — Node's documented optional-listener form, and the
        // same shorthand `net.createServer` accepts.
        if (typeof settings === "function") {
            connectionListener = settings;
            settings = undefined;
        }
        settings = settings === undefined || settings === null ? {} : settings;
        if (typeof settings !== "object") throw invalidArgType("options", "object", settings);
        this.allowHalfOpen = settings.allowHalfOpen === true;
        this.pauseOnConnect = settings.pauseOnConnect === true;
        this.maxConnections =
            typeof settings.maxConnections === "number" ? settings.maxConnections : undefined;
        // Node's `blockList` server option: accepted connections from a listed peer are closed
        // before `'connection'` is emitted. Own property only when the option was given (Node's
        // shape); enforcement is below in `_onHandleEvent`.
        if (settings.blockList !== undefined) this.blockList = settings.blockList;
        this._handleId = 0;
        this._handleActive = false;
        this._handleClosed = false;
        this._closeEmitted = false;
        this._listening = false;
        this._address = null;
        this._closeRequested = false;
        this._connections = new Set();
        this._refed = true;
        this._hadError = false;
        // Set by a TLS subclass (`tls.Server`, `https.Server`) before `listen()`; plain `net.Server`
        // leaves it null. Additive: the bridge treats null as "no TLS".
        this._tlsOptions = settings.tlsOptions === undefined ? null : settings.tlsOptions;
        if (typeof connectionListener === "function") this.on("connection", connectionListener);
    }

    listen(...args) {
        if (this._handleActive && !this._handleClosed) {
            throw codedError(
                Error,
                "ERR_SERVER_ALREADY_LISTEN",
                "Listen method has been called more than once without closing.",
            );
        }
        const parsed = normalizeListenArgs(args);
        const settings = normalizeListenOptions(parsed.options);
        if (typeof parsed.callback === "function") this.once("listening", parsed.callback);

        const id = nextId();
        this._handleId = id;
        this._handleActive = true;
        this._handleClosed = false;
        this._hadError = false;
        this._closeRequested = false;
        this._closeEmitted = false;
        setHandleId(this, id);
        internal.register(id, (name, payload) => this._onHandleEvent(name, payload));
        try {
            // `allowHalfOpen` is a `Server` option, not a `listen` option, so it rides after the
            // normalized listen arguments (the host reads it at index 7). The Rust listener gives it
            // to every accepted connection: in parsed (HTTP) mode a peer FIN with a response still
            // outstanding must finish the task unless the server opted in, or an aborted client
            // leaves the loop ref held forever.
            const listenArgs = listenHostArgs(settings, this._tlsOptions);
            listenArgs.push(this.allowHalfOpen === true);
            command(id, "listen", listenArgs);
        } catch (error) {
            internal.release(id);
            this._handleActive = false;
            this._handleId = 0;
            setHandleId(this, 0);
            throw error;
        }
        if (!this._refed) command(id, "unref", []);
        return this;
    }

    _onHandleEvent(name, payload) {
        switch (name) {
            case "listening": {
                this._address = addressToNode(payload);
                this._listening = true;
                this.emit("listening");
                break;
            }
            case "connection": {
                const socket = new Socket({
                    handle: payload.handle,
                    remote: payload,
                    local: this._address,
                    allowHalfOpen: this.allowHalfOpen,
                    server: this,
                    encrypted: this._tlsOptions !== null && this._tlsOptions !== undefined,
                    tlsOptions: this._tlsOptions,
                    alpn: payload.alpn === undefined ? null : payload.alpn,
                    protocol: payload.protocol === undefined ? null : payload.protocol,
                });
                // A peer on the server's block list is dropped: the task accepted the connection,
                // so closing it is the observable behaviour, and no `'connection'` listener runs.
                const blockedBy =
                    this.blockList === undefined || this.blockList === null ? null : this.blockList;
                if (
                    blockedBy !== null &&
                    typeof socket.remoteAddress === "string" &&
                    blockedBy.check(socket.remoteAddress, socket.remoteFamily)
                ) {
                    socket.destroy();
                    break;
                }
                this._connections.add(socket);
                socket.once("close", () => this._connections.delete(socket));
                if (
                    typeof this.maxConnections === "number" &&
                    this.maxConnections > 0 &&
                    this._connections.size > this.maxConnections
                ) {
                    // Node drops the excess connection instead of emitting it (`'drop'` is advisory).
                    socket.destroy();
                    this.emit("drop", {
                        remoteAddress: socket.remoteAddress,
                        remotePort: socket.remotePort,
                        localAddress: socket.localAddress,
                        localPort: socket.localPort,
                    });
                    break;
                }
                this.emit("connection", socket);
                break;
            }
            case "error": {
                this._hadError = true;
                this.emit("error", errorFromPayload(payload));
                break;
            }
            case "closed": {
                this._handleClosed = true;
                this._handleActive = false;
                // Node emits `'close'` for a server that was listening (or whose `close()` was called),
                // not for a listen that failed before binding (an `EADDRINUSE` is only an `'error'`).
                const wasListening = this._listening;
                this._listening = false;
                this._address = null;
                if (this._handleId > 0) internal.release(this._handleId);
                if (wasListening || this._closeRequested) scheduleTick(() => this._emitClose());
                break;
            }
            default:
                break;
        }
        internal.emitHandleEvent(this, name, payload);
    }

    _emitClose() {
        if (this._closeEmitted) return;
        this._closeEmitted = true;
        this.emit("close", this._hadError);
    }

    close(callback) {
        if (callback !== undefined) {
            if (typeof callback !== "function")
                throw invalidArgType("callback", "function", callback);
            if (!this._handleActive || this._handleClosed) {
                scheduleTick(callback, serverNotRunningError());
                return this;
            }
            // Registering through `once('close')` keeps Node's listener order: a callback passed to
            // `close()` runs where that call would have registered a listener, before listeners added
            // after it.
            this.once("close", () => callback(null));
        }
        if (!this._handleActive || this._handleClosed) return this;
        this._closeRequested = true;
        this._send("destroy", []);
        return this;
    }

    _send(name, args) {
        if (this._handleId <= 0 || this._handleClosed) return;
        try {
            command(this._handleId, name, args);
        } catch (_) {
            // Unknown handle: the bridge ignores it (H5).
        }
    }

    address() {
        if (!this._listening || this._address === null) return null;
        // Node reports a Unix listener as its path string, not an address object.
        return this._address.family === "unix" ? this._address.address : this._address;
    }

    ref() {
        if (!this._refed) {
            this._refed = true;
            if (this._handleActive && !this._handleClosed) this._send("ref", []);
        }
        return this;
    }

    unref() {
        if (this._refed) {
            this._refed = false;
            if (this._handleActive && !this._handleClosed) this._send("unref", []);
        }
        return this;
    }

    get listening() {
        return this._listening;
    }

    // Deprecated in Node but still read by older code.
    get connections() {
        return this._connections.size;
    }

    getConnections(callback) {
        if (typeof callback !== "function") throw invalidArgType("callback", "function", callback);
        const count = this._connections.size;
        scheduleTick(callback, null, count);
        return this;
    }

    closeAllConnections() {
        for (const socket of Array.from(this._connections)) socket.destroy();
    }

    closeIdleConnections() {
        for (const socket of Array.from(this._connections)) {
            if (socket.readableLength === 0 && socket.writableLength === 0) socket.destroy();
        }
    }
}

// --- module functions ------------------------------------------------------------------------

function createServer(options, connectionListener) {
    if (typeof options === "function") {
        connectionListener = options;
        options = undefined;
    }
    return new Server(options, connectionListener);
}

function createConnection(...args) {
    // `net.connect({ allowHalfOpen: true })` configures the socket, not the connect command
    // (Node builds `new Socket(options)` in `createConnection`).
    const first = args[0];
    const settings =
        first !== null && typeof first === "object"
            ? { allowHalfOpen: first.allowHalfOpen === true }
            : undefined;
    const socket = new Socket(settings);
    if (args.length > 0 && typeof args[args.length - 1] === "function") {
        socket.once("connect", args.pop());
    }
    socket.connect(...args);
    return socket;
}

// Node's `net.Server` and `net.Socket` are callable without `new` (its constructors are plain
// functions with an `instanceof` guard, and Node's own tests call `net.Server()`/`net.Stream()`).
// The apply trap constructs the class, so `instanceof` and subclassing (`tls.Server`,
// `http.Server`, `TLSSocket`) keep working through the exported value.
function callConstructable(Ctor) {
    return new Proxy(Ctor, {
        apply(target, _thisArgument, argumentsList) {
            return Reflect.construct(target, argumentsList);
        },
    });
}

const SocketCallable = callConstructable(Socket);
const ServerCallable = callConstructable(Server);

// --- IP predicates ---------------------------------------------------------------------------

// Node's v4 segment: no leading zeros, range 0-255.
const IPV4_SEGMENT = "(?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])";
const IPV4_PATTERN = new RegExp(
    `^${IPV4_SEGMENT}\\.${IPV4_SEGMENT}\\.${IPV4_SEGMENT}\\.${IPV4_SEGMENT}$`,
);

function isIPv4(value) {
    return typeof value === "string" && IPV4_PATTERN.test(value);
}

function isHextet(part) {
    return part.length >= 1 && part.length <= 4 && /^[0-9a-fA-F]+$/.test(part);
}

function parseSide(side, allowIPv4) {
    if (side === "") return [];
    const parts = side.split(":");
    const groups = [];
    for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        const last = index === parts.length - 1;
        if (allowIPv4 && last && part.indexOf(".") !== -1) {
            if (!isIPv4(part)) return null;
            groups.push(2);
            continue;
        }
        if (!isHextet(part)) return null;
        groups.push(1);
    }
    return groups;
}

function isIPv6(value) {
    if (typeof value !== "string" || value.length < 2) return false;
    // A zone identifier is allowed after a non-empty `%` (Node accepts `fe80::1%lo0`).
    let text = value;
    const zone = text.indexOf("%");
    if (zone !== -1) {
        if (zone === text.length - 1 || text.indexOf("%", zone + 1) !== -1) return false;
        text = text.slice(0, zone);
    }
    if (text.length < 2 || text.indexOf(":") === -1) return false;

    const marker = text.indexOf("::");
    if (marker !== -1 && text.indexOf("::", marker + 2) !== -1) return false;

    const head = marker === -1 ? text : text.slice(0, marker);
    const tail = marker === -1 ? "" : text.slice(marker + 2);
    const hasCompression = marker !== -1;

    // Only the final position of the whole address may be an embedded dotted-quad: with `::` that
    // is the end of the tail, without it the end of the single part list.
    const headGroups = parseSide(head, !hasCompression);
    const tailGroups = parseSide(tail, hasCompression);
    if (headGroups === null || tailGroups === null) return false;
    const count =
        headGroups.reduce((sum, n) => sum + n, 0) + tailGroups.reduce((sum, n) => sum + n, 0);
    return hasCompression ? count < 8 : count === 8;
}

function isIP(value) {
    if (typeof value !== "string") return 0;
    if (isIPv4(value)) return 4;
    if (isIPv6(value)) return 6;
    return 0;
}

// --- BlockList / SocketAddress (Node 26) ------------------------------------------------------
//
// Node implements these in C++ (`src/node_sockaddr.cc`) over radix tries. The documented surface is
// a small rule list, so this is a pure-JS model of the observable behaviour:
//
//   * rules live in three insertion-ordered groups — addresses, subnets, ranges — and `rules`
//     renders each group newest-first. That is Node's list order for subnets and ranges; Node's
//     address rules come out of a hash map in no specified order (its own tests sort `rules`), so
//     newest-first is used there as a deterministic choice;
//   * an address rule is keyed by its 128-bit value with IPv4 stored as its IPv4-mapped IPv6 form
//     (`::ffff:a.b.c.d`), so adding `1.1.1.1` twice (in either notation) keeps one rule, and a v4
//     rule matches a mapped v6 query;
//   * subnet matching runs in the 128-bit space with v4 queries mapped into it, which is why a v6
//     subnet covering `::ffff:0:0/96` also matches a plain IPv4 address (the trie does the same);
//   * range matching is per-family, with the mapped-v4 alias Node's C++ adds when both endpoints of
//     a v6 range are IPv4-mapped.
//
// The address codec below follows `uv_ip4_addr`/`uv_ip6_addr` and `inet_ntop` as Node links them
// (strict dotted quads, one `::`, an optional `%zone`, mixed notation for mapped addresses).

const INSPECT_CUSTOM = Symbol.for("nodejs.util.inspect.custom");
const kSocketAddressMarker = Symbol("onde.net.SocketAddress");
const kBlockListMarker = Symbol("onde.net.BlockList");
// Instance state is symbol-keyed, so `Object.keys()` on either type is empty (Node's handles are
// symbols too) and only the documented accessors show through.
const kSaFamily = Symbol("family");
const kSaAddress = Symbol("address");
const kSaBits = Symbol("bits");
const kSaPort = Symbol("port");
const kSaFlowlabel = Symbol("flowlabel");
const kBlAddresses = Symbol("addresses");
const kBlSubnets = Symbol("subnets");
const kBlRanges = Symbol("ranges");

const IPV4_BITS = 32;
const IPV6_BITS = 128;
const IPV4_ALL_ONES = (1n << 32n) - 1n;
const IPV4_MAPPED = 0xffffn;
const UINT32_MAX = 4294967295;

// Node's internal errors render as `TypeError [ERR_...]: message`; upstream tests match the code
// through `String(error)` (`assert.throws(fn, /ERR_.../)`), so the errors this module raises carry
// the same shape.
function withErrorCode(error) {
    const code = error.code;
    if (code !== undefined) {
        Object.defineProperty(error, "toString", {
            configurable: true,
            writable: true,
            value: function toString() {
                return `${this.name} [${code}]: ${this.message}`;
            },
        });
    }
    return error;
}

function blockListArgType(name, expected, actual) {
    return withErrorCode(invalidArgType(name, expected, actual));
}

function blockListArgValue(name, value, reason) {
    return withErrorCode(invalidArgValue(name, value, reason));
}

function blockListOutOfRange(name, range, value) {
    return withErrorCode(outOfRange(name, range, value));
}

function invalidAddressError() {
    return withErrorCode(codedError(Error, "ERR_INVALID_ADDRESS", "Invalid socket address"));
}

function badPortError(name, value) {
    return withErrorCode(
        codedError(
            RangeError,
            "ERR_SOCKET_BAD_PORT",
            `${name} should be >= 0 and < 65536. Received ${describeValue(value)}.`,
        ),
    );
}

function validateStringArg(value, name) {
    if (typeof value !== "string") throw blockListArgType(name, "string", value);
    return value;
}

function validateArrayArg(value, name) {
    if (!Array.isArray(value)) throw blockListArgType(name, "an instance of Array", value);
    return value;
}

function validateInt32Arg(value, name, min, max) {
    if (typeof value !== "number") throw blockListArgType(name, "number", value);
    if (!Number.isInteger(value)) throw blockListOutOfRange(name, "an integer", value);
    if (value < min || value > max) {
        throw blockListOutOfRange(name, `>= ${min} && <= ${max}`, value);
    }
    return value;
}

function validateUint32Arg(value, name) {
    if (typeof value !== "number") throw blockListArgType(name, "number", value);
    if (!Number.isInteger(value)) throw blockListOutOfRange(name, "an integer", value);
    if (value < 0 || value > UINT32_MAX) {
        throw blockListOutOfRange(name, `>= 0 && <= ${UINT32_MAX}`, value);
    }
    return value;
}

// `validatePort`: a number or a non-empty numeric string in 0..65535; `-0` is a valid zero.
function validatePortArg(value, name) {
    const numeric = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
    if (
        (typeof value !== "number" && typeof value !== "string") ||
        (typeof value === "string" && value.trim().length === 0) ||
        numeric !== numeric >>> 0 ||
        numeric > 0xffff
    ) {
        throw badPortError(name, value);
    }
    return numeric | 0;
}

// `uv_ip4_addr` via `inet_pton(AF_INET)`: four decimal octets, no leading zeros.
function parseIPv4Text(text) {
    const parts = text.split(".");
    if (parts.length !== 4) return null;
    let value = 0n;
    for (let i = 0; i < 4; i += 1) {
        const part = parts[i];
        if (part.length === 0 || part.length > 3) return null;
        if (part.length > 1 && part[0] === "0") return null;
        let octet = 0;
        for (let j = 0; j < part.length; j += 1) {
            const code = part.charCodeAt(j);
            if (code < 48 || code > 57) return null;
            octet = octet * 10 + (code - 48);
        }
        if (octet > 255) return null;
        value = (value << 8n) | BigInt(octet);
    }
    return value;
}

function isIPv4Text(text) {
    return parseIPv4Text(text) !== null;
}

function formatIPv4Text(value) {
    const octets = [];
    for (let shift = 24; shift >= 0; shift -= 8) {
        octets.push(String(Number((value >> BigInt(shift)) & 0xffn)));
    }
    return octets.join(".");
}

// One side of a `::`-compressed address: hextets, with an embedded dotted quad allowed only in the
// final position of the whole address (two hextets).
function parseIPv6Side(side, allowIPv4) {
    if (side === "") return [];
    const parts = side.split(":");
    const groups = [];
    for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        const last = i === parts.length - 1;
        if (allowIPv4 && last && part.indexOf(".") !== -1) {
            const embedded = parseIPv4Text(part);
            if (embedded === null) return null;
            groups.push(Number((embedded >> 16n) & 0xffffn));
            groups.push(Number(embedded & 0xffffn));
            continue;
        }
        if (part.length < 1 || part.length > 4 || !/^[0-9a-fA-F]+$/.test(part)) return null;
        groups.push(parseInt(part, 16));
    }
    return groups;
}

// `uv_ip6_addr`: a `%zone` suffix is stripped (the scope id never participates in a match), then
// `inet_pton(AF_INET6)` rules apply.
function parseIPv6Text(text) {
    let body = text;
    const zone = body.indexOf("%");
    if (zone !== -1) body = body.slice(0, zone);
    if (body.length < 2 || body.indexOf(":") === -1) return null;
    const compression = body.indexOf("::");
    if (compression !== -1 && body.indexOf("::", compression + 2) !== -1) return null;
    const hasCompression = compression !== -1;
    const head = hasCompression ? body.slice(0, compression) : body;
    const tail = hasCompression ? body.slice(compression + 2) : "";
    const headGroups = parseIPv6Side(head, !hasCompression);
    const tailGroups = parseIPv6Side(tail, true);
    if (headGroups === null || tailGroups === null) return null;
    const count = headGroups.length + tailGroups.length;
    if (hasCompression ? count > 7 : count !== 8) return null;
    const groups = headGroups.slice();
    for (let i = count; i < 8; i += 1) groups.push(0);
    for (let i = 0; i < tailGroups.length; i += 1) groups.push(tailGroups[i]);
    let value = 0n;
    for (let i = 0; i < 8; i += 1) value = (value << 16n) | BigInt(groups[i]);
    return value;
}

// `inet_ntop(AF_INET6)` as Node links it: lowercase, longest zero run compressed (runs of one are
// not), and mixed dotted-quad notation for the IPv4-compatible and IPv4-mapped forms.
function formatIPv6Text(value) {
    const words = [];
    for (let i = 0; i < 8; i += 1) {
        words.push(Number((value >> BigInt(128 - (i + 1) * 16)) & 0xffffn));
    }
    let bestBase = -1;
    let bestLen = 0;
    let currentBase = -1;
    let currentLen = 0;
    for (let i = 0; i < 8; i += 1) {
        if (words[i] === 0) {
            if (currentBase === -1) {
                currentBase = i;
                currentLen = 1;
            } else {
                currentLen += 1;
            }
        } else if (currentBase !== -1) {
            if (bestBase === -1 || currentLen > bestLen) {
                bestBase = currentBase;
                bestLen = currentLen;
            }
            currentBase = -1;
        }
    }
    if (currentBase !== -1 && (bestBase === -1 || currentLen > bestLen)) {
        bestBase = currentBase;
        bestLen = currentLen;
    }
    if (bestBase !== -1 && bestLen < 2) bestBase = -1;
    if (bestBase === 0 && (bestLen === 6 || (bestLen === 5 && words[5] === 0xffff))) {
        const embedded = (BigInt(words[6]) << 16n) | BigInt(words[7]);
        return `::${bestLen === 5 ? "ffff:" : ""}${formatIPv4Text(embedded)}`;
    }
    let text = "";
    let index = 0;
    while (index < 8) {
        if (bestBase !== -1 && index === bestBase) {
            text += "::";
            index += bestLen;
            continue;
        }
        if (text !== "" && !text.endsWith(":")) text += ":";
        text += words[index].toString(16);
        index += 1;
    }
    return text;
}

function parseAddressText(text, family) {
    if (family === "ipv4") {
        const bits = parseIPv4Text(text);
        if (bits === null) return null;
        return { family, bits, text: formatIPv4Text(bits) };
    }
    const bits = parseIPv6Text(text);
    if (bits === null) return null;
    return { family, bits, text: formatIPv6Text(bits) };
}

function mappedFromIPv4(bits) {
    return (IPV4_MAPPED << 32n) | bits;
}

function isMappedIPv6(bits) {
    return bits >> 32n === IPV4_MAPPED;
}

function unmappedIPv4(bits) {
    return bits & IPV4_ALL_ONES;
}

function addressKey(family, bits) {
    return family === "ipv4" ? mappedFromIPv4(bits) : bits;
}

function prefixMatches(value, network, prefix, width) {
    if (prefix === 0) return true;
    const shift = BigInt(width - prefix);
    return value >> shift === network >> shift;
}

function subnetMatches(rule, query) {
    if (rule.family === query.family) {
        return prefixMatches(
            query.bits,
            rule.bits,
            rule.prefix,
            rule.family === "ipv4" ? IPV4_BITS : IPV6_BITS,
        );
    }
    if (query.family === "ipv4") {
        // A v4 query is the mapped v6 address when it is looked up in the 128-bit space.
        return prefixMatches(mappedFromIPv4(query.bits), rule.bits, rule.prefix, IPV6_BITS);
    }
    if (!isMappedIPv6(query.bits)) return false;
    return prefixMatches(unmappedIPv4(query.bits), rule.bits, rule.prefix, IPV4_BITS);
}

function rangeMatches(rule, query) {
    if (rule.mixed === true) return false;
    if (rule.family === query.family) {
        return query.bits >= rule.start && query.bits <= rule.end;
    }
    if (query.family === "ipv4") {
        // Node keeps a v4 alias for a v6 range whose endpoints are both IPv4-mapped.
        if (!isMappedIPv6(rule.start) || !isMappedIPv6(rule.end)) return false;
        return query.bits >= unmappedIPv4(rule.start) && query.bits <= unmappedIPv4(rule.end);
    }
    if (!isMappedIPv6(query.bits)) return false;
    const bits = unmappedIPv4(query.bits);
    return bits >= rule.start && bits <= rule.end;
}

function familyLabel(family) {
    return family === "ipv4" ? "IPv4" : "IPv6";
}

function renderValueWithInspect(value, options, inspectValue) {
    if (typeof inspectValue === "function") return inspectValue(value, options);
    try {
        const utilModule = require("util");
        if (utilModule !== null && typeof utilModule.inspect === "function") {
            return utilModule.inspect(value, options);
        }
    } catch (_) {
        // Fall through to JSON: the custom inspect is only a presentation nicety.
    }
    return JSON.stringify(value);
}

// `parseCIDR` from Node's `internal/blocklist`: split at the last slash, a strict decimal prefix,
// and the family from the address notation.
function parseCIDRText(cidr) {
    validateStringArg(cidr, "cidr");
    const slash = cidr.lastIndexOf("/");
    if (slash === -1) {
        throw blockListArgValue("cidr", cidr, 'must contain a prefix length (e.g. "10.0.0.0/8")');
    }
    const address = cidr.slice(0, slash);
    const prefixText = cidr.slice(slash + 1);
    if (!/^(0|[1-9][0-9]*)$/.test(prefixText)) {
        throw blockListArgValue("cidr", cidr, "prefix length must be a valid integer");
    }
    return {
        address,
        prefix: Number(prefixText),
        family: isIPv4Text(address) ? "ipv4" : "ipv6",
    };
}

// A string is validated and converted with the shared `family`; a `SocketAddress` is used as-is
// (its own family wins, and the family argument is not validated — Node's behaviour).
function blockListAddressArg(value, name, family) {
    if (SocketAddress.isSocketAddress(value)) return value;
    validateStringArg(value, name);
    validateStringArg(family, "family");
    return new SocketAddress({ address: value, family });
}

class SocketAddress {
    constructor(options) {
        const settings = options === undefined ? {} : options;
        if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
            throw blockListArgType("options", "object", settings);
        }
        let family = settings.family === undefined ? "ipv4" : settings.family;
        // Node computes the default address from the *raw* family value before lower-casing it, so
        // `{ family: 'IPv4' }` defaults to `::` and then fails to parse as IPv4.
        const address =
            settings.address === undefined
                ? family === "ipv4"
                    ? "127.0.0.1"
                    : "::"
                : settings.address;
        const port = settings.port === undefined ? 0 : settings.port;
        const flowlabel = settings.flowlabel === undefined ? 0 : settings.flowlabel;

        if (family !== null && family !== undefined && typeof family.toLowerCase === "function") {
            family = family.toLowerCase();
        }
        if (family !== "ipv4" && family !== "ipv6") {
            throw blockListArgValue("options.family", settings.family);
        }

        validateStringArg(address, "options.address");
        const checkedPort = validatePortArg(port, "options.port");
        const checkedFlowlabel = validateUint32Arg(flowlabel, "options.flowlabel");
        const parsed = parseAddressText(address, family);
        if (parsed === null) throw invalidAddressError();

        this[kSocketAddressMarker] = true;
        this[kSaFamily] = family;
        this[kSaAddress] = parsed.text;
        this[kSaBits] = parsed.bits;
        this[kSaPort] = checkedPort;
        // The flow label only exists on the IPv6 handle; Node reports 0 for an IPv4 address.
        this[kSaFlowlabel] = family === "ipv6" ? checkedFlowlabel : 0;
    }

    static isSocketAddress(value) {
        return value !== null && value !== undefined && value[kSocketAddressMarker] !== undefined;
    }

    get address() {
        return this[kSaAddress];
    }

    get port() {
        return this[kSaPort];
    }

    get family() {
        return this[kSaFamily];
    }

    get flowlabel() {
        return this[kSaFlowlabel];
    }

    toJSON() {
        return {
            address: this[kSaAddress],
            port: this[kSaPort],
            family: this[kSaFamily],
            flowlabel: this[kSaFlowlabel],
        };
    }

    [INSPECT_CUSTOM](depth, options, inspectValue) {
        // Node returns `this` here and lets `util.inspect` abbreviate it to `[SocketAddress]`;
        // returning the abbreviation directly is the same string and does not depend on the
        // inspector's depth heuristic.
        if (depth < 0) return "[SocketAddress]";
        const settings = {
            ...options,
            depth:
                options === undefined || options.depth === null || options.depth === undefined
                    ? null
                    : options.depth - 1,
        };
        return `SocketAddress ${renderValueWithInspect(this.toJSON(), settings, inspectValue)}`;
    }

    /// `SocketAddress.parse('host:port')` via the WHATWG URL parser, as Node does.
    static parse(input) {
        validateStringArg(input, "input");
        try {
            const { URL } = require("url");
            const parsed = new URL(`http://${input}`);
            const hostname = parsed.hostname;
            const port = parsed.port === "" ? 0 : Number(parsed.port) | 0;
            if (
                hostname.length > 1 &&
                hostname[0] === "[" &&
                hostname[hostname.length - 1] === "]"
            ) {
                return new SocketAddress({
                    address: hostname.slice(1, -1),
                    port,
                    family: "ipv6",
                });
            }
            return new SocketAddress({ address: hostname, port });
        } catch (_) {
            // An unparsable input is `undefined`, not an exception (Node's contract).
            return undefined;
        }
    }
}

class BlockList {
    constructor() {
        this[kBlockListMarker] = true;
        // Address rules are keyed by their normalized 128-bit value (a Map keeps insertion order,
        // and a duplicate add updates the value in place without moving the rule).
        this[kBlAddresses] = new Map();
        this[kBlSubnets] = [];
        this[kBlRanges] = [];
    }

    static isBlockList(value) {
        return value !== null && value !== undefined && value[kBlockListMarker] !== undefined;
    }

    addAddress(address, family = "ipv4") {
        const entry = blockListAddressArg(address, "address", family);
        const key = addressKey(entry[kSaFamily], entry[kSaBits]);
        const existing = this[kBlAddresses].get(key);
        if (existing !== undefined) {
            existing.family = entry[kSaFamily];
            existing.bits = entry[kSaBits];
            existing.text = entry[kSaAddress];
            return;
        }
        this[kBlAddresses].set(key, {
            family: entry[kSaFamily],
            bits: entry[kSaBits],
            text: entry[kSaAddress],
        });
    }

    addAddresses(addresses, family = "ipv4") {
        validateArrayArg(addresses, "addresses");
        validateStringArg(family, "family");
        // Convert every entry before adding any, so an invalid one does not half-apply the batch.
        const entries = [];
        for (let i = 0; i < addresses.length; i += 1) {
            const entry = addresses[i];
            if (SocketAddress.isSocketAddress(entry)) {
                entries.push(entry);
                continue;
            }
            validateStringArg(entry, `addresses[${i}]`);
            entries.push(new SocketAddress({ address: entry, family }));
        }
        for (let i = 0; i < entries.length; i += 1) this.addAddress(entries[i]);
    }

    addRange(start, end, family = "ipv4") {
        const from = blockListAddressArg(start, "start", family);
        const to = blockListAddressArg(end, "end", family);
        const mixed = from[kSaFamily] !== to[kSaFamily];
        if (!mixed && from[kSaBits] > to[kSaBits]) {
            throw blockListArgValue("start", from, "must come before end");
        }
        this[kBlRanges].push({
            family: from[kSaFamily],
            start: from[kSaBits],
            end: to[kSaBits],
            startText: from[kSaAddress],
            endText: to[kSaAddress],
            mixed,
        });
    }

    addSubnet(network, prefix, family = "ipv4") {
        const entry = blockListAddressArg(network, "network", family);
        const width = entry[kSaFamily] === "ipv4" ? IPV4_BITS : IPV6_BITS;
        // Coerce -0 to +0 (Node does this after validation).
        const bits = validateInt32Arg(prefix, "prefix", 0, width) + 0;
        this[kBlSubnets].push({
            family: entry[kSaFamily],
            bits: entry[kSaBits],
            prefix: bits,
            text: entry[kSaAddress],
        });
    }

    addCIDR(cidr) {
        const parsed = parseCIDRText(cidr);
        this.addSubnet(parsed.address, parsed.prefix, parsed.family);
    }

    addCIDRs(cidrs) {
        validateArrayArg(cidrs, "cidrs");
        // Parse everything first: an invalid entry mid-array must not leave the list half-modified.
        const parsed = [];
        for (let i = 0; i < cidrs.length; i += 1) {
            validateStringArg(cidrs[i], `cidrs[${i}]`);
            parsed.push(parseCIDRText(cidrs[i]));
        }
        for (let i = 0; i < parsed.length; i += 1) {
            this.addSubnet(parsed[i].address, parsed[i].prefix, parsed[i].family);
        }
    }

    removeAddress(address, family = "ipv4") {
        const entry = blockListAddressArg(address, "address", family);
        this[kBlAddresses].delete(addressKey(entry[kSaFamily], entry[kSaBits]));
    }

    removeRange(start, end, family = "ipv4") {
        const from = blockListAddressArg(start, "start", family);
        const to = blockListAddressArg(end, "end", family);
        for (let i = this[kBlRanges].length - 1; i >= 0; i -= 1) {
            const rule = this[kBlRanges][i];
            if (
                rule.family === from[kSaFamily] &&
                rule.start === from[kSaBits] &&
                rule.end === to[kSaBits]
            ) {
                this[kBlRanges].splice(i, 1);
                return;
            }
        }
    }

    removeSubnet(network, prefix, family = "ipv4") {
        const entry = blockListAddressArg(network, "network", family);
        const width = entry[kSaFamily] === "ipv4" ? IPV4_BITS : IPV6_BITS;
        const bits = validateInt32Arg(prefix, "prefix", 0, width) + 0;
        for (let i = this[kBlSubnets].length - 1; i >= 0; i -= 1) {
            const rule = this[kBlSubnets][i];
            if (
                rule.family === entry[kSaFamily] &&
                rule.bits === entry[kSaBits] &&
                rule.prefix === bits
            ) {
                this[kBlSubnets].splice(i, 1);
                return;
            }
        }
    }

    removeCIDR(cidr) {
        const parsed = parseCIDRText(cidr);
        this.removeSubnet(parsed.address, parsed.prefix, parsed.family);
    }

    check(address, family = "ipv4") {
        let query;
        if (SocketAddress.isSocketAddress(address)) {
            query = { family: address[kSaFamily], bits: address[kSaBits] };
        } else {
            validateStringArg(address, "address");
            validateStringArg(family, "family");
            // Only the documented values are meaningful; like Node, anything that is not "ipv4"
            // (case-insensitively) selects IPv6.
            const target = family.toLowerCase() === "ipv4" ? "ipv4" : "ipv6";
            const parsed = parseAddressText(address, target);
            // A string that is not an address of the requested family is simply not blocked.
            if (parsed === null) return false;
            query = parsed;
        }
        return this._matches(query);
    }

    _matches(query) {
        if (this[kBlAddresses].has(addressKey(query.family, query.bits))) return true;
        for (let i = 0; i < this[kBlSubnets].length; i += 1) {
            if (subnetMatches(this[kBlSubnets][i], query)) return true;
        }
        for (let i = 0; i < this[kBlRanges].length; i += 1) {
            if (rangeMatches(this[kBlRanges][i], query)) return true;
        }
        return false;
    }

    clear() {
        this[kBlAddresses].clear();
        this[kBlSubnets].length = 0;
        this[kBlRanges].length = 0;
    }

    get rules() {
        const out = [];
        const addresses = Array.from(this[kBlAddresses].values());
        for (let i = addresses.length - 1; i >= 0; i -= 1) {
            out.push(`Address: ${familyLabel(addresses[i].family)} ${addresses[i].text}`);
        }
        for (let i = this[kBlSubnets].length - 1; i >= 0; i -= 1) {
            const rule = this[kBlSubnets][i];
            out.push(`Subnet: ${familyLabel(rule.family)} ${rule.text}/${rule.prefix}`);
        }
        for (let i = this[kBlRanges].length - 1; i >= 0; i -= 1) {
            const rule = this[kBlRanges][i];
            out.push(`Range: ${familyLabel(rule.family)} ${rule.startText}-${rule.endText}`);
        }
        return out;
    }

    get size() {
        return this[kBlAddresses].size + this[kBlSubnets].length + this[kBlRanges].length;
    }

    toJSON() {
        return this.rules;
    }

    fromJSON(data) {
        let list = data;
        if (Array.isArray(list)) {
            for (const item of list) {
                if (typeof item !== "string") {
                    throw blockListArgType("data", ["string", "string[]"], data);
                }
            }
        } else if (typeof list !== "string") {
            throw blockListArgType("data", ["string", "string[]"], data);
        } else {
            list = JSON.parse(list);
            if (!Array.isArray(list)) {
                throw blockListArgType("data", ["string", "string[]"], data);
            }
            for (const item of list) {
                if (typeof item !== "string") {
                    throw blockListArgType("data", ["string", "string[]"], data);
                }
            }
        }
        this._parseRules(list);
    }

    // Node's `#parseIPInfo`: the documented rule strings, with anything unrecognised ignored.
    _parseRules(data) {
        for (const item of data) {
            if (item.includes("IPv4")) {
                const subnet = item.match(/Subnet: IPv4 (\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})/);
                if (subnet !== null) {
                    this.addSubnet(subnet[1], parseInt(subnet[2], 10));
                    continue;
                }
                const address = item.match(/Address: IPv4 (\d{1,3}(?:\.\d{1,3}){3})/);
                if (address !== null) {
                    this.addAddress(address[1]);
                    continue;
                }
                const range = item.match(
                    /Range: IPv4 (\d{1,3}(?:\.\d{1,3}){3})-(\d{1,3}(?:\.\d{1,3}){3})/,
                );
                if (range !== null) {
                    this.addRange(range[1], range[2]);
                    continue;
                }
            }
            if (item.includes("IPv6")) {
                const subnet = item.match(/Subnet: IPv6 ([0-9a-fA-F:.]{1,45})\/([0-9]{1,3})/i);
                if (subnet !== null) {
                    this.addSubnet(subnet[1], parseInt(subnet[2], 10), "ipv6");
                    continue;
                }
                const address = item.match(/Address: IPv6 ([0-9a-fA-F:.]{1,45})/i);
                if (address !== null) {
                    this.addAddress(address[1], "ipv6");
                    continue;
                }
                const range = item.match(
                    /Range: IPv6 ([0-9a-fA-F:.]{1,45})-([0-9a-fA-F:.]{1,45})/i,
                );
                if (range !== null) {
                    this.addRange(range[1], range[2], "ipv6");
                    continue;
                }
            }
        }
    }

    [INSPECT_CUSTOM](depth, options, inspectValue) {
        if (depth < 0) return "[BlockList]";
        const settings = {
            ...options,
            depth:
                options === undefined || options.depth === null || options.depth === undefined
                    ? null
                    : options.depth - 1,
        };
        return `BlockList ${renderValueWithInspect({ rules: this.rules }, settings, inspectValue)}`;
    }
}

BlockList.PRIVATE_RANGES = Object.freeze([
    // RFC 1918 — private IPv4
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    // Loopback
    "127.0.0.0/8",
    "::1/128",
    // Link-local
    "169.254.0.0/16",
    "fe80::/10",
    // Unique local (ULA)
    "fc00::/7",
]);

// `autoSelectFamily` defaults (Node 18+). onde's connect has no Happy Eyeballs: the options are
// accepted and ignored, and these getters describe the knob Node exposes rather than a behaviour
// onde implements (D83). Node's defaults are `true` and 500 ms; the timeout setter clamps up to
// 10 ms and rejects a non-integer or a value below 1, as Node does.
let defaultAutoSelectFamily = true;
let defaultAutoSelectFamilyAttemptTimeout = 500;

function getDefaultAutoSelectFamily() {
    return defaultAutoSelectFamily;
}

function setDefaultAutoSelectFamily(value) {
    if (typeof value !== "boolean") throw invalidArgType("value", "boolean", value);
    defaultAutoSelectFamily = value;
}

function getDefaultAutoSelectFamilyAttemptTimeout() {
    return defaultAutoSelectFamilyAttemptTimeout;
}

function setDefaultAutoSelectFamilyAttemptTimeout(value) {
    if (typeof value !== "number") {
        // Node reports `null` as a range error and every other non-number as a type error.
        if (value === null) throw outOfRange("value", ">= 1", value);
        throw invalidArgType("value", "number", value);
    }
    if (!Number.isInteger(value) || value < 1) throw outOfRange("value", ">= 1", value);
    defaultAutoSelectFamilyAttemptTimeout = Math.max(value, 10);
}

module.exports = {
    Socket: SocketCallable,
    Server: ServerCallable,
    // Node's deprecated `net.Stream` alias, still used by older code and Node's own tests.
    Stream: SocketCallable,
    connect: createConnection,
    createConnection,
    createServer,
    isIP,
    isIPv4,
    isIPv6,
    // Node 26's address types (pure JS here; Node backs them with `node_sockaddr.cc`).
    BlockList,
    SocketAddress,
    getDefaultAutoSelectFamily,
    setDefaultAutoSelectFamily,
    getDefaultAutoSelectFamilyAttemptTimeout,
    setDefaultAutoSelectFamilyAttemptTimeout,
    // Published for the HTTP surface: the numeric handle behind a `net.Socket` (additive; Node has
    // no such export).
    handleIdOf,
};
