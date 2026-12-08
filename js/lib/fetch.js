"use strict";

// WHATWG `fetch()` over onde's `http` / `https` transport and streaming `ln-zlib` (M11 WP5).
//
// Uses dedicated internal HTTP and HTTPS agents isolated from `http.globalAgent` /
// `https.globalAgent`. Transport/protocol errors reject with `TypeError("fetch failed", { cause })`
// matching Node/undici; abort signals reject directly with `signal.reason`.

const http = require("http");
const { ReadableStream } = require("internal/web/streams");
const { Headers } = require("internal/web/headers");
const { Request, getRequestState } = require("internal/web/request");
const { Response, createInternalResponse } = require("internal/web/response");
const { isBodyDisturbedOrLocked, streamFromBytes } = require("internal/web/body");
const { parseWebUrl, stripFragment, isHttpScheme } = require("internal/web/fetch-url");
const { coded: codedError } = require("internal/errors");

const hostFeatures = (() => {
    const host = globalThis.__ln_host;
    return host && host.features ? host.features : {};
})();

const HAS_TLS = Boolean(hostFeatures.tls);
const HAS_ZLIB = Boolean(hostFeatures.zlib);
const HAS_CRYPTO = Boolean(hostFeatures.crypto);

let httpsModule = null;
function loadHttps() {
    if (httpsModule === null) httpsModule = require("https");
    return httpsModule;
}

let zlibStreamModule = null;
function loadZlibStream() {
    if (zlibStreamModule === null) zlibStreamModule = require("internal/zlib-stream");
    return zlibStreamModule;
}

let cryptoModule = null;
function loadCrypto() {
    if (cryptoModule === null) cryptoModule = require("crypto");
    return cryptoModule;
}

let httpAgent = null;
let httpsAgent = null;

function getHttpAgent() {
    if (httpAgent === null) {
        httpAgent = new http.Agent({
            keepAlive: true,
            maxSockets: 128,
            keepAliveTimeout: 4000,
            scheduling: "lifo",
        });
    }
    return httpAgent;
}

function getHttpsAgent() {
    if (httpsAgent === null) {
        const https = loadHttps();
        httpsAgent = new https.Agent({
            keepAlive: true,
            maxSockets: 128,
            keepAliveTimeout: 4000,
            scheduling: "lifo",
        });
    }
    return httpsAgent;
}

const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const MAX_INTEGRITY_BYTES = 256 * 1024 * 1024;
const STREAM_CHUNK_SIZE = 64 * 1024;
const ZLIB_PER_PUSH_LIMIT = 4 * 1024 * 1024;

const STRIP_ON_METHOD_DROP = [
    "content-length",
    "content-type",
    "content-encoding",
    "content-language",
    "content-location",
];

const CROSS_ORIGIN_STRIP = ["authorization", "cookie", "proxy-authorization"];

const SRI_STRENGTH = {
    sha256: 1,
    sha384: 2,
    sha512: 3,
};

function fetchFailed(cause) {
    return new TypeError("fetch failed", { cause });
}

function getAbortReason(signal) {
    if (signal && "reason" in signal && signal.reason !== undefined) {
        return signal.reason;
    }
    return new DOMException("This operation was aborted", "AbortError");
}

function buildWireHeaders(reqHeaders, bodyLength, hasBody) {
    const out = Object.create(null);
    const seen = new Set();

    for (const [name, value] of reqHeaders.entries()) {
        const key = name.toLowerCase();
        seen.add(key);
        if (key === "set-cookie") {
            if (Array.isArray(out[key])) out[key].push(value);
            else if (out[key] !== undefined) out[key] = [out[key], value];
            else out[key] = [value];
        } else {
            out[key] = value;
        }
    }

    if (!seen.has("connection")) out.connection = "keep-alive";
    if (!seen.has("accept")) out.accept = "*/*";
    if (!seen.has("accept-language")) out["accept-language"] = "*";
    if (!seen.has("sec-fetch-mode")) out["sec-fetch-mode"] = "cors";
    if (!seen.has("user-agent")) out["user-agent"] = "node";
    if (!seen.has("accept-encoding")) {
        out["accept-encoding"] = HAS_ZLIB ? "gzip, deflate" : "identity";
    }
    if (
        hasBody &&
        bodyLength !== null &&
        !seen.has("content-length") &&
        !seen.has("transfer-encoding")
    ) {
        out["content-length"] = String(bodyLength);
    }
    return out;
}

function headersFromIncoming(rawHeaders) {
    const headers = new Headers();
    if (!Array.isArray(rawHeaders)) return headers;
    for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
        try {
            headers.append(String(rawHeaders[i]), String(rawHeaders[i + 1]));
        } catch {
            // Skip malformed wire headers rather than crashing response construction.
        }
    }
    return headers;
}

function parseContentEncodings(headerValue) {
    if (!HAS_ZLIB || !headerValue) return [];
    const tokens = headerValue
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t !== "identity");
    if (tokens.length === 0) return [];

    // If any coding is unsupported (e.g. `br` or `zstd` sent unadvertised), pass raw bytes
    // through untouched so the caller can inspect `content-encoding` (m11-plan §14 W8).
    const formats = [];
    for (let i = tokens.length - 1; i >= 0; i -= 1) {
        const token = tokens[i];
        if (token === "gzip" || token === "x-gzip") formats.push("gzip");
        else if (token === "deflate") formats.push("zlib");
        else return [];
    }
    return formats;
}

function createResponseStream(incomingMsg, clientReq, signal, decodeFormats) {
    const inflaters = [];
    if (decodeFormats.length > 0) {
        const { createInflater } = loadZlibStream();
        for (let i = 0; i < decodeFormats.length; i += 1) {
            inflaters.push(createInflater(decodeFormats[i], ZLIB_PER_PUSH_LIMIT));
        }
    }

    let closed = false;
    let ctrl = null;

    const closeInflaters = () => {
        for (let i = 0; i < inflaters.length; i += 1) {
            inflaters[i].close();
        }
        inflaters.length = 0;
    };

    const cleanup = () => {
        incomingMsg.removeListener("data", onData);
        incomingMsg.removeListener("end", onEnd);
        incomingMsg.removeListener("error", onError);
        incomingMsg.removeListener("aborted", onAborted);
        if (signal && typeof signal.removeEventListener === "function") {
            signal.removeEventListener("abort", onAbort);
        }
        closeInflaters();
    };

    const failStream = (error) => {
        if (closed) return;
        closed = true;
        cleanup();
        if (ctrl !== null) ctrl.error(error);
    };

    const enqueueBytes = (bytes) => {
        if (bytes.byteLength === 0 || closed || ctrl === null) return;
        let offset = 0;
        while (offset < bytes.byteLength) {
            const byob = ctrl.byobRequest;
            if (byob && byob.view) {
                const view = byob.view;
                const take = Math.min(view.byteLength, bytes.byteLength - offset);
                const target = new Uint8Array(view.buffer, view.byteOffset, take);
                target.set(bytes.subarray(offset, offset + take));
                offset += take;
                byob.respond(take);
            } else {
                const rest = offset === 0 ? bytes : bytes.subarray(offset);
                const copy = new Uint8Array(rest.byteLength);
                copy.set(rest);
                ctrl.enqueue(copy);
                offset = bytes.byteLength;
            }
        }
        if (ctrl.desiredSize !== null && ctrl.desiredSize <= 0) {
            incomingMsg.pause();
        }
    };

    const onData = (chunk) => {
        if (closed) return;
        let bytes =
            chunk instanceof Uint8Array
                ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                : new Uint8Array(Buffer.from(chunk));
        if (inflaters.length > 0) {
            try {
                for (let i = 0; i < inflaters.length; i += 1) {
                    if (bytes.byteLength === 0) break;
                    bytes = inflaters[i].push(bytes);
                }
            } catch (error) {
                incomingMsg.destroy();
                const wrapped = new TypeError(
                    error && error.message ? error.message : "decompression failed",
                    {
                        cause: error,
                    },
                );
                if (error && error.code) wrapped.code = error.code;
                failStream(wrapped);
                return;
            }
        }
        enqueueBytes(bytes);
    };

    const onEnd = () => {
        if (closed) return;
        if (inflaters.length > 0) {
            try {
                let pending = new Uint8Array(0);
                for (let i = 0; i < inflaters.length; i += 1) {
                    if (pending.byteLength > 0) {
                        const pushed = inflaters[i].push(pending);
                        const finished = inflaters[i].finish();
                        const combined = new Uint8Array(pushed.byteLength + finished.byteLength);
                        combined.set(pushed, 0);
                        combined.set(finished, pushed.byteLength);
                        pending = combined;
                    } else {
                        pending = inflaters[i].finish();
                    }
                }
                if (pending.byteLength > 0) enqueueBytes(pending);
            } catch (error) {
                const wrapped = new TypeError(
                    error && error.message ? error.message : "decompression failed",
                    {
                        cause: error,
                    },
                );
                if (error && error.code) wrapped.code = error.code;
                failStream(wrapped);
                return;
            }
        }
        closed = true;
        cleanup();
        if (ctrl !== null) {
            ctrl.close();
            if (ctrl.byobRequest) ctrl.byobRequest.respond(0);
        }
    };

    const onError = (error) => {
        failStream(fetchFailed(error));
    };

    const onAborted = () => {
        failStream(fetchFailed(new Error("aborted")));
    };

    const onAbort = () => {
        const reason = getAbortReason(signal);
        clientReq.destroy();
        incomingMsg.destroy();
        failStream(reason);
    };

    return new ReadableStream({
        type: "bytes",
        autoAllocateChunkSize: STREAM_CHUNK_SIZE,
        start(controller) {
            ctrl = controller;
            incomingMsg.pause();
            incomingMsg.on("data", onData);
            incomingMsg.once("end", onEnd);
            incomingMsg.once("error", onError);
            incomingMsg.once("aborted", onAborted);
            if (signal) {
                if (signal.aborted) {
                    onAbort();
                } else if (typeof signal.addEventListener === "function") {
                    signal.addEventListener("abort", onAbort, { once: true });
                }
            }
        },
        pull() {
            if (!closed) incomingMsg.resume();
        },
        cancel() {
            if (closed) return;
            closed = true;
            cleanup();
            incomingMsg.destroy();
            clientReq.destroy();
        },
    });
}

function parseIntegrityMetadata(integrity) {
    const tokens = integrity.trim().split(/\s+/);
    const parsed = [];
    for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i];
        const dash = token.indexOf("-");
        if (dash === -1) continue;
        const alg = token.slice(0, dash).toLowerCase();
        if (SRI_STRENGTH[alg] === undefined) continue;
        // Strip optional `?options` suffix per SRI spec.
        const rest = token.slice(dash + 1);
        const q = rest.indexOf("?");
        const digest = q === -1 ? rest : rest.slice(0, q);
        if (digest.length > 0) parsed.push({ alg, digest, strength: SRI_STRENGTH[alg] });
    }
    if (parsed.length === 0) return [];
    let maxStrength = 0;
    for (let i = 0; i < parsed.length; i += 1) {
        if (parsed[i].strength > maxStrength) maxStrength = parsed[i].strength;
    }
    return parsed.filter((entry) => entry.strength === maxStrength);
}

async function readStreamWithLimit(stream, limit) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const bytes =
                value instanceof Uint8Array
                    ? value
                    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
            if (total + bytes.byteLength > limit) {
                await reader.cancel();
                throw codedError(
                    TypeError,
                    "ERR_BUFFER_TOO_LARGE",
                    `Response body exceeds integrity buffer cap (${limit})`,
                );
            }
            chunks.push(bytes);
            total += bytes.byteLength;
        }
    } finally {
        reader.releaseLock();
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i += 1) {
        out.set(chunks[i], offset);
        offset += chunks[i].byteLength;
    }
    return out;
}

async function verifyIntegrity(stream, integrity) {
    const candidates = parseIntegrityMetadata(integrity);
    if (candidates.length === 0) return stream;
    if (!HAS_CRYPTO) {
        throw fetchFailed(
            codedError(
                Error,
                "ERR_CRYPTO_UNAVAILABLE",
                "Subresource integrity requires `node-crypto`",
            ),
        );
    }

    const bytes = await readStreamWithLimit(stream, MAX_INTEGRITY_BYTES);
    const crypto = loadCrypto();
    const digestsByAlg = Object.create(null);

    for (let i = 0; i < candidates.length; i += 1) {
        const { alg, digest } = candidates[i];
        if (digestsByAlg[alg] === undefined) {
            digestsByAlg[alg] = crypto.createHash(alg).update(bytes).digest("base64");
        }
        if (digestsByAlg[alg] === digest) {
            return streamFromBytes(bytes);
        }
    }

    throw fetchFailed(new Error("integrity mismatch"));
}

function sendSingleHop(url, method, headers, bodySource, bodyStream, signal) {
    return new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
            reject(getAbortReason(signal));
            return;
        }

        const isHttps = url.protocol === "https:";
        if (isHttps && !HAS_TLS) {
            reject(
                fetchFailed(
                    codedError(
                        Error,
                        "ERR_TLS_UNAVAILABLE",
                        "HTTPS fetch requires the `node-tls` feature",
                    ),
                ),
            );
            return;
        }

        const transport = isHttps ? loadHttps() : http;
        const agent = isHttps ? getHttpsAgent() : getHttpAgent();
        const port = url.port === "" ? (isHttps ? 443 : 80) : Number(url.port);
        const path = `${url.pathname}${url.search}` || "/";

        let settled = false;
        let reader = null;
        let clientReq = null;

        const finishReject = (error) => {
            if (settled) return;
            settled = true;
            if (signal && typeof signal.removeEventListener === "function") {
                signal.removeEventListener("abort", onAbort);
            }
            if (reader !== null) {
                reader.cancel(error).catch(() => {});
                reader = null;
            }
            reject(error);
        };

        const onAbort = () => {
            const reason = getAbortReason(signal);
            if (clientReq !== null) clientReq.destroy();
            finishReject(reason);
        };

        if (signal && typeof signal.addEventListener === "function") {
            signal.addEventListener("abort", onAbort, { once: true });
        }

        try {
            clientReq = transport.request({
                hostname: url.hostname,
                port,
                path,
                method,
                headers,
                agent,
            });
        } catch (error) {
            finishReject(fetchFailed(error));
            return;
        }

        clientReq.on("error", (error) => {
            finishReject(fetchFailed(error));
        });

        clientReq.on("response", (incomingMsg) => {
            if (settled) {
                incomingMsg.destroy();
                return;
            }
            settled = true;
            if (signal && typeof signal.removeEventListener === "function") {
                signal.removeEventListener("abort", onAbort);
            }
            resolve({ incomingMsg, clientReq });
        });

        if (bodySource !== null) {
            clientReq.end(
                Buffer.from(bodySource.buffer, bodySource.byteOffset, bodySource.byteLength),
            );
        } else if (bodyStream !== null) {
            reader = bodyStream.getReader();
            const pump = () => {
                if (settled) return;
                reader.read().then(
                    ({ value, done }) => {
                        if (settled) return;
                        if (done) {
                            reader.releaseLock();
                            reader = null;
                            clientReq.end();
                            return;
                        }
                        let chunk;
                        if (value instanceof Uint8Array) {
                            chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                        } else if (ArrayBuffer.isView(value)) {
                            chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                        } else if (value instanceof ArrayBuffer) {
                            chunk = Buffer.from(value);
                        } else {
                            const err = new TypeError("ReadableStream chunk is not a Uint8Array");
                            clientReq.destroy();
                            finishReject(fetchFailed(err));
                            return;
                        }
                        if (chunk.byteLength === 0) {
                            pump();
                            return;
                        }
                        const ok = clientReq.write(chunk);
                        if (ok) {
                            pump();
                        } else {
                            clientReq.once("drain", pump);
                        }
                    },
                    (error) => {
                        clientReq.destroy();
                        finishReject(fetchFailed(error));
                    },
                );
            };
            pump();
        } else {
            clientReq.end();
        }
    });
}

async function fetchAsync(input, init = undefined) {
    if (
        init !== undefined &&
        init !== null &&
        typeof init === "object" &&
        init.dispatcher !== undefined
    ) {
        throw new TypeError("fetch: custom dispatcher is not supported (D87).");
    }

    const req = new Request(input, init);
    const state = getRequestState(req);
    if (state.dispatcher !== undefined) {
        throw new TypeError("fetch: custom dispatcher is not supported (D87).");
    }

    const signal = state.signal;
    if (signal && signal.aborted) {
        throw getAbortReason(signal);
    }

    let currentUrl;
    try {
        currentUrl = parseWebUrl(state.url);
    } catch (error) {
        throw fetchFailed(error);
    }
    if (!isHttpScheme(currentUrl)) {
        throw fetchFailed(new TypeError(`Unsupported protocol: ${currentUrl.protocol}`));
    }

    const originalHash = currentUrl.hash;
    let method = state.method;
    const headers = new Headers(state.headers);

    let bodySource = null;
    let bodyStream = null;
    let bodyLength = null;
    let streamStarted = false;

    if (state.body !== null) {
        if (isBodyDisturbedOrLocked(state.body)) {
            throw new TypeError("Body is unusable: Body has already been read");
        }
        state.body.disturbed = true;
        if (state.body.source !== null) {
            bodySource = state.body.source;
            bodyLength = state.body.length;
        } else {
            bodyStream = state.body.stream;
            bodyLength = null;
        }
    }

    let redirectCount = 0;

    for (;;) {
        const wireUrl = stripFragment(currentUrl);
        const hasBody = bodySource !== null || bodyStream !== null;
        const wireHeaders = buildWireHeaders(headers, bodyLength, hasBody);

        if (bodyStream !== null) streamStarted = true;

        const { incomingMsg, clientReq } = await sendSingleHop(
            wireUrl,
            method,
            wireHeaders,
            bodySource,
            bodyStream,
            signal,
        );

        const status = incomingMsg.statusCode;
        const statusText = incomingMsg.statusMessage || "";
        const resHeaders = headersFromIncoming(incomingMsg.rawHeaders);

        // Redirect handling (§7.2)
        const location = resHeaders.get("location");
        if (REDIRECT_STATUSES.has(status) && location !== null) {
            if (state.redirect === "error") {
                incomingMsg.destroy();
                throw fetchFailed(new TypeError("unexpected redirect"));
            }
            if (state.redirect === "follow") {
                // Drain/discard redirect response so the keep-alive socket can be reused or closed.
                incomingMsg.resume();
                redirectCount += 1;
                if (redirectCount > MAX_REDIRECTS) {
                    throw fetchFailed(new TypeError("redirect count exceeded"));
                }

                let nextUrl;
                try {
                    nextUrl = new URL(location, currentUrl.href);
                } catch (error) {
                    throw fetchFailed(error);
                }
                if (!isHttpScheme(nextUrl)) {
                    throw fetchFailed(
                        new TypeError(`Unsupported redirect protocol: ${nextUrl.protocol}`),
                    );
                }
                if (nextUrl.hash === "" && (currentUrl.hash !== "" || originalHash !== "")) {
                    nextUrl.hash = currentUrl.hash || originalHash;
                }

                // Strip credentials on cross-origin redirect.
                if (nextUrl.origin !== currentUrl.origin) {
                    for (let i = 0; i < CROSS_ORIGIN_STRIP.length; i += 1) {
                        headers.delete(CROSS_ORIGIN_STRIP[i]);
                    }
                }

                if (
                    ((status === 301 || status === 302) && method === "POST") ||
                    (status === 303 && method !== "GET" && method !== "HEAD")
                ) {
                    method = "GET";
                    bodySource = null;
                    bodyStream = null;
                    bodyLength = null;
                    for (let i = 0; i < STRIP_ON_METHOD_DROP.length; i += 1) {
                        headers.delete(STRIP_ON_METHOD_DROP[i]);
                    }
                } else if (bodyStream !== null && streamStarted) {
                    throw fetchFailed(
                        new TypeError("Cannot replay a streaming request body on redirect"),
                    );
                }

                currentUrl = nextUrl;
                continue;
            }
        }

        // Build final Response
        let resBodyState = null;
        if (NULL_BODY_STATUSES.has(status) || method === "HEAD") {
            incomingMsg.resume();
        } else {
            const decodeFormats = parseContentEncodings(resHeaders.get("content-encoding"));
            let resStream = createResponseStream(incomingMsg, clientReq, signal, decodeFormats);
            if (state.integrity !== "") {
                resStream = await verifyIntegrity(resStream, state.integrity);
            }
            resBodyState = {
                stream: resStream,
                source: null,
                length: null,
                disturbed: false,
            };
        }

        return createInternalResponse({
            type: "basic",
            url: stripFragment(currentUrl).href,
            redirected: redirectCount > 0,
            status,
            statusText,
            headers: resHeaders,
            body: resBodyState,
        });
    }
}

// WebIDL requires `fetch` to be a regular function returning a Promise, not an AsyncFunction
// (`Object.getPrototypeOf(fetch) === Function.prototype`).
function fetch(input, init = undefined) {
    return fetchAsync(input, init);
}

module.exports = {
    fetch,
    Headers,
    Request,
    Response,
};
