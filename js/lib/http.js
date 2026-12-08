"use strict";

// `http` — Node's HTTP/1.1 surface over `internal/http` and `net`.
//
// The public shape is Node's: `createServer`, `request`/`get`, `Server`, `Agent`/`globalAgent`,
// `STATUS_CODES`, `METHODS`, `maxHeaderSize` and the two header validators. Everything framing-
// related lives in `internal/http` (headers, `writeHead`, serialization, the message objects) and
// everything byte-level lives in Rust (`ln_http` through the handle bridge); see ADR-0007.
//
// `Server` *is* a `net.Server`: it inherits `listen`/`address`/`close`/`ref`/`unref`, and adds the
// HTTP policy — codec attach on `'connection'`, request/response objects, `checkContinue`,
// upgrades, `clientError` and the JS keep-alive/headers/request timers.

const internal = require("./internal/http.js");
const { outOfRange } = require("./internal/errors.js");

const { unrefTimer } = internal;
const net = require("./net.js");
const { Server: NetServer } = net;

const {
    STATUS_CODES,
    METHODS,
    maxHeaderSize,
    DEFAULT_MAX_HEADERS,
    validateHeaderName,
    validateHeaderValue,
    attachServerSocket,
    IncomingMessage,
    OutgoingMessage,
    ServerResponse,
    ClientRequest,
    Agent,
    request: requestInternal,
} = internal;

// --- Server ----------------------------------------------------------------------------------

function validateKeepAliveTimeoutBuffer(value) {
    if (typeof value !== "number") {
        throw internal.invalidArgType("keepAliveTimeoutBuffer", "number", value);
    }
    if (!Number.isInteger(value)) {
        throw outOfRange("keepAliveTimeoutBuffer", "an integer", value);
    }
    if (value < 0 || value > Number.MAX_SAFE_INTEGER) {
        throw outOfRange("keepAliveTimeoutBuffer", `>= 0 && <= ${Number.MAX_SAFE_INTEGER}`, value);
    }
    return value;
}

class Server extends NetServer {
    constructor(options, requestListener) {
        // Node's Server is callable as `http.Server(requestListener)`; the function may arrive in
        // the options position.
        if (typeof options === "function") {
            requestListener = options;
            options = undefined;
        }
        super(options);
        const settings = options === undefined || options === null ? {} : options;
        if (typeof settings !== "object") {
            throw internal.invalidArgType("options", "object", settings);
        }
        this.keepAliveTimeout =
            settings.keepAliveTimeout === undefined ? 5000 : settings.keepAliveTimeout;
        this.keepAliveTimeoutBuffer =
            settings.keepAliveTimeoutBuffer === undefined
                ? 1000
                : validateKeepAliveTimeoutBuffer(settings.keepAliveTimeoutBuffer);
        this.headersTimeout =
            settings.headersTimeout === undefined ? 60000 : settings.headersTimeout;
        this.requestTimeout =
            settings.requestTimeout === undefined ? 300000 : settings.requestTimeout;
        this.timeout = settings.timeout === undefined ? 0 : settings.timeout;
        this.maxRequestsPerSocket =
            settings.maxRequestsPerSocket === undefined ? 0 : settings.maxRequestsPerSocket;
        this.maxHeadersCount =
            settings.maxHeadersCount === undefined ? DEFAULT_MAX_HEADERS : settings.maxHeadersCount;
        // Node's HTTP server never lets a peer that half-closed keep reading a late response: its
        // layer destroys the socket when the request ends, so an `allowHalfOpen: true` option is
        // observably ignored. Force the transport closed on FIN to match that (a post-FIN response
        // is dropped, not delivered).
        this.allowHalfOpen = false;
        this.maxHeaderSize =
            settings.maxHeaderSize === undefined ? maxHeaderSize : settings.maxHeaderSize;
        this._closing = false;
        // One timer for every connection waiting on its first head (see `_armHeadersTimer`). A timer
        // per connection was the first thing this milestone removed: at 2,000 half-open connections it
        // cost ~1.2 KB each. The sweep keeps the deadline as a number on the socket instead.
        this._headersTimer = null;
        this._headersEarliest = Infinity;
        // Sockets accepted by this server, including sessionless ones. Not `net`'s `_connections`: for
        // https the socket handed to the HTTP layer is the TLS one, which belongs to the TLS server's
        // set, and this set is also what the deadline sweep walks. It is the one membership list the
        // close helpers and the first-head bound share (m7-plan §12.6).
        this._sockets = new Set();

        if (typeof requestListener === "function") this.on("request", requestListener);

        // Runs before a user `'connection'` listener added after construction: the codec is attached
        // and the session's event observer installed before the first `read` can be issued.
        this.on("connection", (socket) => {
            if (this._closing) {
                socket.destroy();
                return;
            }
            attachServerSocket(this, socket);
        });
    }

    close(callback) {
        this._closing = true;
        // Node 19+ closes idle keep-alive sockets immediately inside `server.close()` (its
        // `httpServerPreClose`), so a server using the default keep-alive `globalAgent` does not
        // hold the loop open waiting for the peer's idle timeout. Keep the headers sweep armed for
        // any remaining in-flight or half-open sockets (D73, §12.6).
        this.closeIdleConnections();
        this._armHeadersTimer();
        return super.close(callback);
    }

    /// Arm the sweep for the earliest connection still waiting on its first request head.
    ///
    /// Node emits its headers timeout per socket; onde keeps a deadline on the socket and one sweep
    /// here, because a timer object per idle peer is exactly the per-connection cost the lazy session
    /// exists to avoid. Exactness is preserved: the timer is set for the earliest deadline and
    /// re-armed after each sweep.
    ///
    /// `deadline` is the one just taken at accept. When the armed timer already fires no later than
    /// it, nothing needs doing — which is the common case, because deadlines move forward with the
    /// clock. Without that shortcut every accept would rescan every socket, O(n²) on a 2,000-peer
    /// burst.
    _armHeadersTimer(deadline) {
        if (
            deadline !== undefined &&
            this._headersTimer !== null &&
            this._headersEarliest <= deadline
        ) {
            return;
        }
        let earliest = deadline === undefined ? Infinity : deadline;
        for (const socket of this._sockets) {
            const candidate = socket._lnHeadersDeadline;
            if (candidate !== undefined && candidate < earliest) earliest = candidate;
        }
        if (this._headersTimer !== null) {
            clearTimeout(this._headersTimer);
            this._headersTimer = null;
        }
        this._headersEarliest = Infinity;
        if (earliest === Infinity) return;
        this._headersEarliest = earliest;
        this._headersTimer = unrefTimer(
            setTimeout(() => this._sweepHeaders(), Math.max(0, earliest - Date.now())),
        );
    }

    _sweepHeaders() {
        this._headersTimer = null;
        this._headersEarliest = Infinity;
        const now = Date.now();
        const expired = [];
        for (const socket of this._sockets) {
            const deadline = socket._lnHeadersDeadline;
            if (deadline !== undefined && deadline <= now) expired.push(socket);
        }
        for (const socket of expired) {
            socket._lnHeadersDeadline = undefined;
            socket.destroy();
        }
        this._armHeadersTimer();
    }

    /// Node's Tier B convenience methods. They walk sockets rather than sessions: a session is
    /// created on the first byte (D73), so a connection that has not sent one has no session and is
    /// idle by definition.
    closeAllConnections() {
        // `Array.from`, like `net`'s own helpers: destroying a socket removes it from the set it is
        // being iterated.
        for (const socket of Array.from(this._sockets)) socket.destroy();
    }

    closeIdleConnections() {
        for (const socket of Array.from(this._sockets)) {
            const session = socket._lnSession;
            if (session === undefined) {
                socket.destroy();
            } else if (!session.upgraded && session.req === null && session.res === null) {
                if (session.flushing) {
                    session.closeAfterFlush = true;
                } else {
                    socket.destroy();
                }
            }
        }
    }

    getConnections(callback) {
        const count = this._sockets.size;
        if (typeof callback === "function") process.nextTick(callback, null, count);
        return count;
    }
}

/// Node's internal connection listener, exported for parity; `Server` attaches through
/// `attachServerSocket` directly.
function _connectionListener(socket) {
    attachServerSocket(this, socket);
}

function createServer(options, requestListener) {
    if (typeof options === "function") {
        requestListener = options;
        options = undefined;
    }
    return new Server(options, requestListener);
}

// --- client ----------------------------------------------------------------------------------

const globalAgent = new Agent();
internal.setGlobalAgent(globalAgent);

function request(...args) {
    return requestInternal(...args);
}

function get(...args) {
    const req = requestInternal(...args);
    req.end();
    return req;
}

// --- exports ---------------------------------------------------------------------------------

// Node's `http.Server` and `http.Agent` are callable without `new` (`http.Server(...)` in older
// code and in Node's own tests). Construction still goes through the class.
function callConstructable(Ctor) {
    return new Proxy(Ctor, {
        apply(target, _thisArgument, argumentsList) {
            return Reflect.construct(target, argumentsList);
        },
    });
}

const ServerCallable = callConstructable(Server);
const AgentCallable = callConstructable(Agent);

module.exports = {
    STATUS_CODES,
    METHODS,
    maxHeaderSize,
    Agent: AgentCallable,
    globalAgent,
    ClientRequest,
    Server: ServerCallable,
    ServerResponse,
    IncomingMessage,
    OutgoingMessage,
    _connectionListener,
    createServer,
    request,
    get,
    validateHeaderName,
    validateHeaderValue,
};
