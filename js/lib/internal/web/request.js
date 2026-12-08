"use strict";

// WHATWG `Request` (M11 WP4).

const { Headers } = require("internal/web/headers");
const { ReadableStream } = require("internal/web/streams");
const {
    extractBody,
    cloneBody,
    isBodyDisturbedOrLocked,
    installBodyMixin,
} = require("internal/web/body");
const { parseWebUrl } = require("internal/web/fetch-url");

const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const NORMALIZED_METHODS = new Set(["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"]);
const FORBIDDEN_METHODS = new Set(["CONNECT", "TRACE", "TRACK"]);

const VALID_MODES = new Set(["same-origin", "no-cors", "cors", "navigate"]);
const VALID_CREDENTIALS = new Set(["omit", "same-origin", "include"]);
const VALID_CACHE = new Set([
    "default",
    "no-store",
    "reload",
    "no-cache",
    "force-cache",
    "only-if-cached",
]);
const VALID_REDIRECT = new Set(["follow", "error", "manual"]);
const VALID_REFERRER_POLICY = new Set([
    "",
    "no-referrer",
    "no-referrer-when-downgrade",
    "same-origin",
    "origin",
    "strict-origin",
    "origin-when-cross-origin",
    "strict-origin-when-cross-origin",
    "unsafe-url",
]);

const kState = Symbol("onde.request.state");

function normalizeMethod(raw) {
    const str = `${raw}`;
    if (str.length === 0 || !TOKEN_RE.test(str)) {
        throw new TypeError(`'${str}' is not a valid HTTP method.`);
    }
    const upper = str.toUpperCase();
    if (FORBIDDEN_METHODS.has(upper)) {
        throw new TypeError(`'${str}' HTTP method is unsupported.`);
    }
    return NORMALIZED_METHODS.has(upper) ? upper : str;
}

function validateEnum(name, value, allowed) {
    const str = `${value}`;
    if (!allowed.has(str)) {
        throw new TypeError(`Invalid Request ${name}: '${str}'.`);
    }
    return str;
}

function isAbortSignal(value) {
    return (
        value !== null &&
        value !== undefined &&
        typeof value === "object" &&
        typeof value.aborted === "boolean" &&
        typeof value.addEventListener === "function"
    );
}

class Request {
    constructor(input, init = undefined) {
        if (arguments.length < 1) {
            throw new TypeError("Failed to construct 'Request': 1 argument required.");
        }
        if (init !== undefined && init !== null && typeof init !== "object") {
            throw new TypeError("Failed to construct 'Request': init must be an object.");
        }
        const opts = init === undefined || init === null ? {} : init;

        let url;
        let method = "GET";
        let headers;
        let bodyState = null;
        let destination = "";
        let referrer = "about:client";
        let referrerPolicy = "";
        let mode = "cors";
        let credentials = "same-origin";
        let cache = "default";
        let redirect = "follow";
        let integrity = "";
        let keepalive = false;
        let duplex = "half";
        let signal = null;

        if (input instanceof Request) {
            const prev = input[kState];
            url = prev.url;
            method = prev.method;
            headers = new Headers(prev.headers);
            destination = prev.destination;
            referrer = prev.referrer;
            referrerPolicy = prev.referrerPolicy;
            mode = prev.mode;
            credentials = prev.credentials;
            cache = prev.cache;
            redirect = prev.redirect;
            integrity = prev.integrity;
            keepalive = prev.keepalive;
            duplex = prev.duplex;
            signal = prev.signal;

            if (opts.body === undefined && prev.body !== null) {
                if (isBodyDisturbedOrLocked(prev.body)) {
                    throw new TypeError(
                        "Cannot construct a Request with a Request object that has already been used.",
                    );
                }
                bodyState = prev.body;
                prev.body = {
                    stream: prev.body.stream,
                    source: prev.body.source,
                    length: prev.body.length,
                    disturbed: true,
                };
            }
        } else {
            url = parseWebUrl(input).href;
            headers = new Headers();
        }

        if (opts.method !== undefined) {
            method = normalizeMethod(opts.method);
        }
        if (opts.headers !== undefined) {
            headers = new Headers(opts.headers);
        }
        if (opts.referrer !== undefined) {
            referrer = `${opts.referrer}`;
        }
        if (opts.referrerPolicy !== undefined) {
            referrerPolicy = validateEnum(
                "referrerPolicy",
                opts.referrerPolicy,
                VALID_REFERRER_POLICY,
            );
        }
        if (opts.mode !== undefined) {
            mode = validateEnum("mode", opts.mode, VALID_MODES);
        }
        if (opts.credentials !== undefined) {
            credentials = validateEnum("credentials", opts.credentials, VALID_CREDENTIALS);
        }
        if (opts.cache !== undefined) {
            cache = validateEnum("cache", opts.cache, VALID_CACHE);
        }
        if (opts.redirect !== undefined) {
            redirect = validateEnum("redirect", opts.redirect, VALID_REDIRECT);
        }
        if (opts.integrity !== undefined) {
            integrity = `${opts.integrity}`;
        }
        if (opts.keepalive !== undefined) {
            keepalive = Boolean(opts.keepalive);
        }
        if (opts.duplex !== undefined) {
            const d = `${opts.duplex}`;
            if (d !== "half") {
                throw new TypeError(`Invalid Request duplex: '${d}'. Expected 'half'.`);
            }
            duplex = d;
        }

        if (opts.signal !== undefined && opts.signal !== null) {
            if (!isAbortSignal(opts.signal)) {
                throw new TypeError(
                    "Failed to construct 'Request': signal must be an AbortSignal.",
                );
            }
            signal = opts.signal;
        } else if (opts.signal === null || signal === null) {
            signal = new AbortController().signal;
        }

        if (opts.body !== undefined && opts.body !== null) {
            if (method === "GET" || method === "HEAD") {
                throw new TypeError("Request with GET/HEAD method cannot have body.");
            }
            if (opts.body instanceof ReadableStream && opts.duplex !== "half") {
                throw new TypeError("RequestInit: duplex option is required when sending a body.");
            }
            const extracted = extractBody(opts.body, keepalive);
            bodyState = extracted.body;
            if (extracted.contentType !== null && !headers.has("content-type")) {
                headers.set("content-type", extracted.contentType);
            }
        } else if (opts.body === null) {
            bodyState = null;
        }

        if ((method === "GET" || method === "HEAD") && bodyState !== null) {
            throw new TypeError("Request with GET/HEAD method cannot have body.");
        }

        this[kState] = {
            url,
            method,
            headers,
            body: bodyState,
            destination,
            referrer,
            referrerPolicy,
            mode,
            credentials,
            cache,
            redirect,
            integrity,
            keepalive,
            duplex,
            signal,
            dispatcher: opts.dispatcher,
        };
    }

    get method() {
        return this[kState].method;
    }

    get url() {
        return this[kState].url;
    }

    get headers() {
        return this[kState].headers;
    }

    get destination() {
        return this[kState].destination;
    }

    get referrer() {
        return this[kState].referrer;
    }

    get referrerPolicy() {
        return this[kState].referrerPolicy;
    }

    get mode() {
        return this[kState].mode;
    }

    get credentials() {
        return this[kState].credentials;
    }

    get cache() {
        return this[kState].cache;
    }

    get redirect() {
        return this[kState].redirect;
    }

    get integrity() {
        return this[kState].integrity;
    }

    get keepalive() {
        return this[kState].keepalive;
    }

    get duplex() {
        return this[kState].duplex;
    }

    get signal() {
        return this[kState].signal;
    }

    clone() {
        const state = this[kState];
        const clonedBody = cloneBody(state.body);
        const copy = Object.create(Request.prototype);
        copy[kState] = {
            url: state.url,
            method: state.method,
            headers: new Headers(state.headers),
            body: clonedBody,
            destination: state.destination,
            referrer: state.referrer,
            referrerPolicy: state.referrerPolicy,
            mode: state.mode,
            credentials: state.credentials,
            cache: state.cache,
            redirect: state.redirect,
            integrity: state.integrity,
            keepalive: state.keepalive,
            duplex: state.duplex,
            signal: state.signal,
            dispatcher: state.dispatcher,
        };
        return copy;
    }

    get [Symbol.toStringTag]() {
        return "Request";
    }
}

installBodyMixin(
    Request.prototype,
    (req) => req[kState].body,
    (req) => req[kState].headers.get("content-type"),
);

function getRequestState(req) {
    return req[kState];
}

module.exports = {
    Request,
    getRequestState,
};
