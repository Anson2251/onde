"use strict";

// URL normalization shared by `Request`, `Response.redirect`, `fetch`, and `WebSocket` (M11).

function parseWebUrl(input) {
    if (input instanceof URL) return new URL(input.href);
    const str = `${input}`;
    return new URL(str);
}

function stripFragment(url) {
    const copy = new URL(url.href);
    copy.hash = "";
    return copy;
}

function isHttpScheme(url) {
    return url.protocol === "http:" || url.protocol === "https:";
}

function hasCredentials(url) {
    return url.username !== "" || url.password !== "";
}

function effectivePort(url) {
    if (url.port !== "") return Number(url.port);
    if (url.protocol === "https:" || url.protocol === "wss:") return 443;
    return 80;
}

module.exports = {
    parseWebUrl,
    stripFragment,
    isHttpScheme,
    hasCredentials,
    effectivePort,
};
