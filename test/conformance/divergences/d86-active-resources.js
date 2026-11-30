"use strict";
// D86: getActiveResourcesInfo() names the isolate's timers and immediates. Net handles and fs
// requests live in Rust and are not named yet, where Node lists every active handle and request.
const net = require("net");

const server = net
    .createServer(() => {})
    .listen(0, "127.0.0.1", () => {
        const timeout = setTimeout(() => {}, 1000);
        console.log(JSON.stringify(process.getActiveResourcesInfo()));
        clearTimeout(timeout);
        server.close();
    });
