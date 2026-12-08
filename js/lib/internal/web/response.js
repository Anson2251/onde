"use strict";

// WHATWG `Response` (M11 WP4).

const { Headers, createImmutableHeaders } = require("internal/web/headers");
const { extractBody, cloneBody, installBodyMixin } = require("internal/web/body");
const { parseWebUrl } = require("internal/web/fetch-url");

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const STATUS_TEXT_RE = /^[\t \x21-\x7e\x80-\xff]*$/;

const kState = Symbol("onde.response.state");

function validateStatus(raw) {
    const status = raw === undefined ? 200 : Number(raw);
    if (!Number.isFinite(status) || !Number.isInteger(status) || status < 200 || status > 599) {
        throw new RangeError(`The status provided (${raw}) is outside the range [200, 599].`);
    }
    return status;
}

function validateStatusText(raw) {
    if (raw === undefined) return "";
    const text = `${raw}`;
    if (!STATUS_TEXT_RE.test(text)) {
        throw new TypeError(`Invalid statusText: "${text}".`);
    }
    return text;
}

class Response {
    constructor(body = null, init = undefined) {
        if (init !== undefined && init !== null && typeof init !== "object") {
            throw new TypeError("Failed to construct 'Response': init must be an object.");
        }
        const opts = init === undefined || init === null ? {} : init;
        const status = validateStatus(opts.status);
        const statusText = validateStatusText(opts.statusText);
        const headers = new Headers(opts.headers);

        if (body !== null && body !== undefined && NULL_BODY_STATUSES.has(status)) {
            throw new TypeError(`Response with null body status (${status}) cannot have body.`);
        }

        let bodyState = null;
        if (body !== null && body !== undefined) {
            const extracted = extractBody(body, false);
            bodyState = extracted.body;
            if (extracted.contentType !== null && !headers.has("content-type")) {
                headers.set("content-type", extracted.contentType);
            }
        }

        this[kState] = {
            type: "default",
            url: "",
            redirected: false,
            status,
            statusText,
            headers,
            body: bodyState,
        };
    }

    static error() {
        const res = Object.create(Response.prototype);
        res[kState] = {
            type: "error",
            url: "",
            redirected: false,
            status: 0,
            statusText: "",
            headers: createImmutableHeaders(),
            body: null,
        };
        return res;
    }

    static redirect(url, status = 302) {
        if (arguments.length < 1) {
            throw new TypeError("Response.redirect: 1 argument required.");
        }
        const parsed = parseWebUrl(url);
        const code = Number(status);
        if (!REDIRECT_STATUSES.has(code)) {
            throw new RangeError(`Invalid redirect status code: ${status}.`);
        }
        const res = Object.create(Response.prototype);
        res[kState] = {
            type: "default",
            url: "",
            redirected: false,
            status: code,
            statusText: "",
            headers: createImmutableHeaders({ location: parsed.href }),
            body: null,
        };
        return res;
    }

    static json(data, init = undefined) {
        if (arguments.length < 1) {
            throw new TypeError("Response.json: 1 argument required.");
        }
        const serialized = JSON.stringify(data);
        if (serialized === undefined) {
            throw new TypeError("Value is not JSON serializable.");
        }
        const opts = init === undefined || init === null ? {} : init;
        const status = validateStatus(opts.status);
        const statusText = validateStatusText(opts.statusText);
        if (NULL_BODY_STATUSES.has(status)) {
            throw new TypeError(`Response with null body status (${status}) cannot have body.`);
        }
        const headers = new Headers(opts.headers);
        if (!headers.has("content-type")) {
            headers.set("content-type", "application/json");
        }
        const extracted = extractBody(serialized, false);
        const res = Object.create(Response.prototype);
        res[kState] = {
            type: "default",
            url: "",
            redirected: false,
            status,
            statusText,
            headers,
            body: extracted.body,
        };
        return res;
    }

    get type() {
        return this[kState].type;
    }

    get url() {
        return this[kState].url;
    }

    get redirected() {
        return this[kState].redirected;
    }

    get status() {
        return this[kState].status;
    }

    get ok() {
        const s = this[kState].status;
        return s >= 200 && s <= 299;
    }

    get statusText() {
        return this[kState].statusText;
    }

    get headers() {
        return this[kState].headers;
    }

    clone() {
        const state = this[kState];
        const clonedBody = cloneBody(state.body);
        const copy = Object.create(Response.prototype);
        copy[kState] = {
            type: state.type,
            url: state.url,
            redirected: state.redirected,
            status: state.status,
            statusText: state.statusText,
            headers:
                state.type === "error"
                    ? createImmutableHeaders(state.headers)
                    : new Headers(state.headers),
            body: clonedBody,
        };
        return copy;
    }

    get [Symbol.toStringTag]() {
        return "Response";
    }
}

installBodyMixin(
    Response.prototype,
    (res) => res[kState].body,
    (res) => res[kState].headers.get("content-type"),
);

function createInternalResponse(fields) {
    const res = Object.create(Response.prototype);
    res[kState] = fields;
    return res;
}

module.exports = {
    Response,
    createInternalResponse,
};
