"use strict";

// Self-check for `js/lib/net.js`: the `net` surface over the M4 handle bridge.
//
//   ./target/debug/onde test/js/lib/net.test.js
//
// Plain Node skips it: the TCP tasks only exist under onde. Nothing here prints a port or a
// timing, so the output is stable run to run.

if (typeof globalThis.__ln_host !== "object") {
    console.log("skip: onde host unavailable");
    process.exit(0);
}

let net;
try {
    net = require("net");
} catch (_) {
    net = require("../../../js/lib/net.js");
}
let stream;
try {
    stream = require("stream");
} catch (_) {
    stream = require("../../../js/lib/stream.js");
}

let passed = 0;
let failed = 0;
const failures = [];

function record(condition, detail) {
    if (condition) passed += 1;
    else {
        failed += 1;
        failures.push(detail);
    }
}

function ok(value, message) {
    record(Boolean(value), `${message} (expected truthy, got ${String(value)})`);
}

function eq(actual, expected, message) {
    record(actual === expected, `${message} (expected ${String(expected)}, got ${String(actual)})`);
}

function throwsCode(fn, code, message) {
    try {
        fn();
        record(false, `${message} (expected a throw)`);
    } catch (error) {
        record(
            error !== null && typeof error === "object" && error.code === code,
            `${message} (code was ${error && error.code})`,
        );
    }
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function listen(server) {
    return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function closeServer(server) {
    return new Promise((resolve) => server.close(resolve));
}

// --- surface ---------------------------------------------------------------------------------

eq(typeof net.Socket, "function", "Socket is a class");
eq(typeof net.Server, "function", "Server is a class");
eq(typeof net.connect, "function", "connect is a function");
eq(typeof net.createConnection, "function", "createConnection is a function");
eq(typeof net.createServer, "function", "createServer is a function");
eq(typeof net.isIP, "function", "isIP is a function");
eq(typeof net.isIPv4, "function", "isIPv4 is a function");
eq(typeof net.isIPv6, "function", "isIPv6 is a function");
eq(typeof net.handleIdOf, "function", "handleIdOf is exported for http");
ok(new net.Socket() instanceof stream.Duplex, "Socket extends stream.Duplex");
ok(new net.Server() instanceof require("events").EventEmitter, "Server is an EventEmitter");

eq(net.isIP("127.0.0.1"), 4, "isIP recognises IPv4");
eq(net.isIP("::1"), 6, "isIP recognises IPv6");
eq(net.isIP("fe80::1%lo0"), 6, "isIP accepts a zone id");
eq(net.isIP("01.2.3.4"), 0, "isIP rejects IPv4 leading zeros");
eq(net.isIP("1::2::3"), 0, "isIP rejects a double ::");
eq(net.isIP("not-an-ip"), 0, "isIP rejects a hostname");
eq(net.isIP(4), 0, "isIP rejects a non-string");
ok(net.isIPv4("10.0.0.1"), "isIPv4 true for IPv4");
ok(!net.isIPv6("10.0.0.1"), "isIPv6 false for IPv4");

throwsCode(() => net.connect(), "ERR_MISSING_ARGS", "connect() needs options/port/path");
throwsCode(
    () => net.connect({ port: 70000 }),
    "ERR_SOCKET_BAD_PORT",
    "connect rejects an out-of-range port",
);
throwsCode(
    () => net.connect({ port: 80, family: 5 }),
    "ERR_INVALID_ARG_VALUE",
    "connect rejects a bad family",
);
throwsCode(
    () => net.createServer().listen({}),
    "ERR_INVALID_ARG_VALUE",
    "listen({}) needs port or path",
);
throwsCode(
    () => net.createServer().listen({ port: 0, backlog: "x" }),
    "ERR_INVALID_ARG_TYPE",
    "listen rejects a non-integer backlog",
);

// --- BlockList / SocketAddress (Node 26 surface) ----------------------------------------------

eq(typeof net.BlockList, "function", "BlockList is a class");
eq(typeof net.SocketAddress, "function", "SocketAddress is a class");
ok(net.BlockList.isBlockList(new net.BlockList()), "isBlockList recognises a list");
ok(!net.BlockList.isBlockList({}), "isBlockList rejects a plain object");

function blockListTest() {
    const blockList = new net.BlockList();
    eq(blockList.size, 0, "a new BlockList has size 0");
    eq(blockList.rules.length, 0, "a new BlockList has no rules");
    eq(JSON.stringify(blockList), "[]", "an empty BlockList serializes to []");

    // IPv4 and IPv6 addresses, including the IPv4-mapped IPv6 alias.
    blockList.addAddress("1.1.1.1");
    blockList.addAddress("::ffff:1.1.1.2", "ipv6");
    blockList.addAddress("8592:757c:efae:4e45:fb5d:d62a:0d00:8e17", "ipv6");
    ok(blockList.check("1.1.1.1"), "a v4 address rule matches its v4 query");
    ok(blockList.check("::ffff:1.1.1.1", "ipv6"), "a v4 rule matches the mapped v6 query");
    ok(blockList.check("1.1.1.2"), "a mapped v6 rule matches the v4 query");
    ok(blockList.check("::ffff:1.1.1.2", "ipv6"), "a mapped v6 rule matches itself");
    ok(!blockList.check("1.1.1.1", "ipv6"), "a plain v4 string is not a v6 address");
    ok(blockList.check("8592:757c:efae:4e45:fb5d:d62a:0d00:8e17", "ipv6"), "a v6 rule matches");
    ok(!blockList.check("8592:757c:efae:4e45:fb5d:d62a:0d00:8e17"), "a v6 address is not v4");
    ok(!blockList.check("1.2.3.4"), "an unlisted address is not blocked");
    ok(!blockList.check("::1", "ipv6"), "an unlisted v6 address is not blocked");
    ok(!blockList.check("not-an-ip"), "an unparseable query is simply not blocked");
    eq(blockList.size, 3, "size counts every rule");
    eq(blockList.rules.length, 3, "rules length matches size");

    // A duplicate is one rule, whichever notation was used, and the newest notation wins.
    const deduped = new net.BlockList();
    deduped.addAddress("10.0.0.1");
    deduped.addAddress("::ffff:10.0.0.1", "ipv6");
    eq(deduped.size, 1, "a mapped duplicate replaces the v4 rule");
    eq(deduped.rules[0], "Address: IPv6 ::ffff:10.0.0.1", "the newest notation is kept");

    // Ranges, including the mapped-v4 alias.
    const ranges = new net.BlockList();
    ranges.addRange("10.0.0.1", "10.0.0.10");
    ranges.addRange("2001:db8::1", "2001:db8::ff", "ipv6");
    ok(ranges.check("10.0.0.1"), "a range includes its first address");
    ok(ranges.check("10.0.0.10"), "a range includes its last address");
    ok(!ranges.check("10.0.0.0"), "a range excludes the address before it");
    ok(!ranges.check("10.0.0.11"), "a range excludes the address after it");
    ok(ranges.check("2001:db8::80", "ipv6"), "a v6 range matches inside");
    ok(!ranges.check("2001:db8::100", "ipv6"), "a v6 range excludes outside");
    ok(ranges.check("::ffff:10.0.0.5", "ipv6"), "a v4 range matches the mapped v6 query");
    ok(!ranges.check("::ffff:10.0.0.11", "ipv6"), "a v4 range rejects the mapped outside");
    eq(ranges.rules.length, 2, "both ranges are listed");

    // Subnets, including cross-family matches.
    const subnets = new net.BlockList();
    subnets.addSubnet("10.0.0.0", 8);
    subnets.addSubnet("2001:db8::", 32, "ipv6");
    ok(subnets.check("10.1.2.3"), "a v4 subnet matches inside");
    ok(!subnets.check("11.0.0.1"), "a v4 subnet rejects outside");
    ok(subnets.check("2001:db8:ffff::1", "ipv6"), "a v6 subnet matches inside");
    ok(!subnets.check("2001:db9::1", "ipv6"), "a v6 subnet rejects outside");
    ok(subnets.check("::ffff:10.0.0.1", "ipv6"), "a v4 subnet matches the mapped query");
    eq(subnets.rules.length, 2, "both subnets are listed");

    // A non-aligned prefix and the /32 boundary.
    const boundaries = new net.BlockList();
    boundaries.addSubnet("10.0.0.0", 27);
    boundaries.addSubnet("192.168.1.1", 32);
    ok(boundaries.check("10.0.0.31"), "a /27 covers its last address");
    ok(!boundaries.check("10.0.0.32"), "a /27 stops after its last address");
    ok(boundaries.check("192.168.1.1"), "a /32 matches its only address");
    ok(!boundaries.check("192.168.1.2"), "a /32 rejects the next address");
    boundaries.clear();
    eq(boundaries.size, 0, "clear() removes every rule");
    ok(!boundaries.check("10.0.0.1"), "a cleared list blocks nothing");

    // A v6 subnet written in mapped notation matches both notations of the query.
    const mappedSubnet = new net.BlockList();
    mappedSubnet.addSubnet("::ffff:10.0.0.0", 120, "ipv6");
    ok(mappedSubnet.check("::ffff:10.0.0.5", "ipv6"), "a mapped v6 subnet matches inside");
    ok(mappedSubnet.check("10.0.0.5"), "a mapped v6 subnet matches the v4 query");
    ok(!mappedSubnet.check("10.0.1.0"), "a mapped v6 subnet rejects outside");

    // CIDR helpers.
    const cidrs = new net.BlockList();
    cidrs.addCIDR("10.0.0.0/8");
    cidrs.addCIDR("2001:db8::/32");
    ok(cidrs.check("10.1.2.3"), "addCIDR parses a v4 CIDR");
    ok(cidrs.check("2001:db8::1", "ipv6"), "addCIDR auto-detects IPv6");
    cidrs.addCIDRs(["192.168.0.0/16", "172.16.0.0/12"]);
    eq(cidrs.size, 4, "addCIDRs adds every entry");
    cidrs.removeCIDR("10.0.0.0/8");
    ok(!cidrs.check("10.1.2.3"), "removeCIDR removes the subnet");

    // Rule text, and the JSON round-trip (Node's own tests sort `rules`).
    const json = new net.BlockList();
    json.addAddress("10.0.0.5");
    json.addAddress("::", "ipv6");
    json.addSubnet("192.168.1.0", 24);
    json.addRange("10.0.0.1", "10.0.0.10");
    eq(
        JSON.stringify(json.rules.slice().sort()),
        JSON.stringify([
            "Address: IPv4 10.0.0.5",
            "Address: IPv6 ::",
            "Range: IPv4 10.0.0.1-10.0.0.10",
            "Subnet: IPv4 192.168.1.0/24",
        ]),
        "rules render Node's text form",
    );
    const restored = new net.BlockList();
    restored.fromJSON(JSON.stringify(json));
    eq(
        JSON.stringify(restored.rules.slice().sort()),
        JSON.stringify(json.rules.slice().sort()),
        "toJSON/fromJSON round-trips",
    );
    ok(restored.check("10.0.0.5"), "a restored list keeps its addresses");
    ok(restored.check("192.168.1.42"), "a restored list keeps its subnets");
    ok(restored.check("10.0.0.7"), "a restored list keeps its ranges");
    eq(restored.size, 4, "a restored list has the same size");

    // removeAddress / removeRange / removeSubnet, and the mapped alias.
    const removals = new net.BlockList();
    removals.addAddress("1.1.1.1");
    removals.addRange("10.0.0.1", "10.0.0.10");
    removals.addSubnet("192.168.0.0", 16);
    removals.removeAddress("1.1.1.1");
    removals.removeRange("10.0.0.1", "10.0.0.10");
    removals.removeSubnet("192.168.0.0", 16);
    eq(removals.size, 0, "removeAddress/removeRange/removeSubnet empty the list");

    // PRIVATE_RANGES.
    ok(Object.isFrozen(net.BlockList.PRIVATE_RANGES), "PRIVATE_RANGES is frozen");
    const privateList = new net.BlockList();
    privateList.addCIDRs(net.BlockList.PRIVATE_RANGES);
    ok(privateList.check("192.168.1.1"), "PRIVATE_RANGES covers RFC 1918");
    ok(privateList.check("fe80::1", "ipv6"), "PRIVATE_RANGES covers link-local IPv6");
    ok(!privateList.check("8.8.8.8"), "PRIVATE_RANGES excludes a public address");

    // Validation.
    throwsCode(() => blockList.addAddress(1), "ERR_INVALID_ARG_TYPE", "addAddress needs a string");
    throwsCode(
        () => blockList.addAddress("1.1.1.1", "foo"),
        "ERR_INVALID_ARG_VALUE",
        "addAddress validates the family",
    );
    throwsCode(
        () => blockList.addAddress("not-an-ip"),
        "ERR_INVALID_ADDRESS",
        "addAddress validates the address",
    );
    throwsCode(
        () => blockList.addRange("1.1.1.2", "1.1.1.1"),
        "ERR_INVALID_ARG_VALUE",
        "addRange requires start <= end",
    );
    throwsCode(
        () => blockList.addSubnet("1.1.1.1", 33),
        "ERR_OUT_OF_RANGE",
        "addSubnet bounds a v4 prefix",
    );
    throwsCode(
        () => blockList.addSubnet("::", 129, "ipv6"),
        "ERR_OUT_OF_RANGE",
        "addSubnet bounds a v6 prefix",
    );
    throwsCode(
        () => blockList.addSubnet("1.1.1.1", "8"),
        "ERR_INVALID_ARG_TYPE",
        "addSubnet needs a numeric prefix",
    );
    throwsCode(
        () => blockList.addAddresses("x"),
        "ERR_INVALID_ARG_TYPE",
        "addAddresses needs an array",
    );
    throwsCode(
        () => blockList.addCIDR("10.0.0.0"),
        "ERR_INVALID_ARG_VALUE",
        "addCIDR needs a prefix length",
    );
    throwsCode(() => blockList.check(1), "ERR_INVALID_ARG_TYPE", "check needs a string");
    throwsCode(
        () => blockList.fromJSON({}),
        "ERR_INVALID_ARG_TYPE",
        "fromJSON needs a string or string[]",
    );

    // SocketAddress.
    const address = new net.SocketAddress({ address: "1.2.3.4", port: 80 });
    eq(address.address, "1.2.3.4", "SocketAddress.address");
    eq(address.port, 80, "SocketAddress.port");
    eq(address.family, "ipv4", "SocketAddress.family");
    eq(address.flowlabel, 0, "an IPv4 SocketAddress has flowlabel 0");
    eq(
        JSON.stringify(address.toJSON()),
        '{"address":"1.2.3.4","port":80,"family":"ipv4","flowlabel":0}',
        "SocketAddress.toJSON",
    );
    const v6Address = new net.SocketAddress({ family: "ipv6", flowlabel: 7 });
    eq(v6Address.address, "::", "an IPv6 SocketAddress defaults to ::");
    eq(v6Address.flowlabel, 7, "an IPv6 SocketAddress keeps its flowlabel");
    ok(net.SocketAddress.isSocketAddress(v6Address), "SocketAddress.isSocketAddress");
    eq(
        new net.SocketAddress({ address: "::FFFF:1.2.3.4", family: "ipv6" }).address,
        "::ffff:1.2.3.4",
        "a mapped address keeps mixed notation",
    );
    ok(
        blockList.check(new net.SocketAddress({ address: "1.1.1.1" })),
        "check accepts a SocketAddress",
    );
    throwsCode(
        () => new net.SocketAddress(1),
        "ERR_INVALID_ARG_TYPE",
        "SocketAddress needs an options object",
    );
    throwsCode(
        () => new net.SocketAddress({ family: "x" }),
        "ERR_INVALID_ARG_VALUE",
        "SocketAddress validates the family",
    );
    throwsCode(
        () => new net.SocketAddress({ address: "not-an-ip" }),
        "ERR_INVALID_ADDRESS",
        "SocketAddress validates the address",
    );
    throwsCode(
        () => new net.SocketAddress({ port: -1 }),
        "ERR_SOCKET_BAD_PORT",
        "SocketAddress validates the port",
    );
    throwsCode(
        () => new net.SocketAddress({ flowlabel: -1 }),
        "ERR_OUT_OF_RANGE",
        "SocketAddress validates the flowlabel",
    );

    // inspect: Node abbreviates at the depth bound and shows the rules otherwise.
    eq(
        require("util").inspect(blockList, { depth: -1 }),
        "[BlockList]",
        "inspect abbreviates a BlockList",
    );
    ok(
        require("util").inspect(blockList, { depth: null }).includes("rules: ["),
        "inspect shows the rules",
    );
}

// --- echo server / client, and the event order -----------------------------------------------

async function echoTest() {
    const clientEvents = [];
    const serverEvents = [];
    let resolveServerSocketClose;
    const serverSocketClosed = new Promise((resolve) => {
        resolveServerSocketClose = resolve;
    });
    const server = net.createServer((socket) => {
        serverEvents.push("connection");
        ok(socket instanceof net.Socket, "connection carries a net.Socket");
        eq(socket.remoteAddress, "127.0.0.1", "accepted socket has remoteAddress");
        eq(typeof socket.remotePort, "number", "accepted socket has a remotePort");
        eq(socket.remoteFamily, "IPv4", "accepted socket has remoteFamily");
        ok(typeof net.handleIdOf(socket) === "number", "accepted socket has a numeric handle id");
        ok(socket.readableFlowing !== true, "an accepted socket does not read until asked");
        eq(
            socket.address().port,
            server.address().port,
            "accepted socket.address() is the server side",
        );
        socket.on("data", (chunk) => {
            serverEvents.push("data");
            ok(Buffer.isBuffer(chunk), "socket data is a Buffer");
            socket.write(chunk);
        });
        socket.on("end", () => {
            serverEvents.push("end");
            socket.end();
        });
        socket.on("close", () => {
            serverEvents.push("close");
            resolveServerSocketClose();
        });
    });

    await listen(server);
    const address = server.address();
    eq(address.address, "127.0.0.1", "server.address().address");
    eq(address.family, "IPv4", "server.address().family");
    eq(typeof address.port, "number", "server.address().port is a number");
    ok(server.listening, "server.listening is true");

    await new Promise((resolve, reject) => {
        let received = "";
        const client = net.connect(address.port, "127.0.0.1", () => {
            clientEvents.push("connect");
            eq(client.readyState, "open", "readyState is open after connect");
            eq(client.remoteAddress, "127.0.0.1", "client.remoteAddress");
            eq(client.remoteFamily, "IPv4", "client.remoteFamily");
            eq(client.address().family, "IPv4", "client.address().family");
            ok(typeof client.address().port === "number", "client.address().port");
            ok(typeof net.handleIdOf(client) === "number", "client socket has a numeric handle id");
            eq(client.setNoDelay(true), client, "setNoDelay is chainable");
            eq(client.setKeepAlive(true, 1000), client, "setKeepAlive is chainable");
            eq(client.unref(), client, "unref is chainable");
            eq(client.ref(), client, "ref is chainable");
            client.end("ping");
        });
        client.on("data", (chunk) => {
            clientEvents.push("data");
            received += chunk.toString("utf8");
        });
        client.on("end", () => clientEvents.push("end"));
        client.on("error", reject);
        client.on("close", () => {
            clientEvents.push("close");
            eq(received, "ping", "the echo came back");
            eq(client.bytesRead, 4, "bytesRead counts the received bytes");
            ok(client.bytesWritten >= 4, "bytesWritten counts the written bytes");
            eq(client.readyState, "closed", "readyState is closed after close");
            resolve();
        });
    });

    // Server-side order for its own socket: connection, data, end, close.
    await serverSocketClosed;
    const serverSocketOrder = serverEvents;
    ok(serverSocketOrder.indexOf("connection") === 0, "connection precedes data");
    ok(serverSocketOrder.indexOf("data") !== -1, "the accepted socket received data");
    ok(
        serverSocketOrder.indexOf("data") < serverSocketOrder.indexOf("end"),
        "data precedes end on the accepted socket",
    );
    ok(
        serverSocketOrder.indexOf("end") < serverSocketOrder.indexOf("close"),
        "end precedes close on the accepted socket",
    );
    eq(
        clientEvents.join(","),
        "connect,data,end,close",
        "client order is connect, data, end, close",
    );

    await closeServer(server);
    eq(server.address(), null, "server.address() is null after close");
}

// --- half-close: the peer can still answer after `end()` -------------------------------------

async function halfCloseTest() {
    const server = net.createServer((socket) => {
        let data = "";
        socket.on("data", (chunk) => {
            data += chunk.toString("utf8");
            // Answer while the peer is half-closed: its `end()` sent FIN, but its read side is still
            // open, so this write and FIN are delivered.
            socket.end("late:" + data);
        });
    });
    await listen(server);
    const late = await new Promise((resolve, reject) => {
        const client = net.connect(server.address().port, "127.0.0.1", () => {
            // Send FIN immediately; the read side stays open for the answer (half-close).
            client.end("hi");
        });
        let got = "";
        client.on("data", (chunk) => {
            got += chunk.toString("utf8");
        });
        client.on("error", reject);
        client.on("end", () => resolve(got));
    });
    eq(late, "late:hi", "a half-closed client still reads the response");
    await delay(10);
    await closeServer(server);
}

// --- allowHalfOpen: true leaves the writable side open ---------------------------------------

async function allowHalfOpenTest() {
    const server = net.createServer({ allowHalfOpen: true }, (socket) => {
        let data = "";
        socket.on("data", (chunk) => {
            data += chunk.toString("utf8");
        });
        socket.on("end", () => {
            ok(socket.writable, "allowHalfOpen:true keeps writable open after end");
            setTimeout(() => socket.end("after:" + data), 5);
        });
    });
    await listen(server);
    const answer = await new Promise((resolve, reject) => {
        const client = net.connect(server.address().port, "127.0.0.1", () => client.end("x"));
        let got = "";
        client.on("data", (chunk) => {
            got += chunk.toString("utf8");
        });
        client.on("error", reject);
        client.on("end", () => resolve(got));
    });
    eq(answer, "after:x", "allowHalfOpen server can write after the peer FIN");
    await delay(10);
    await closeServer(server);
}

// --- pause / resume --------------------------------------------------------------------------

async function pauseResumeTest() {
    const server = net.createServer((socket) => {
        socket.write("one");
        setTimeout(() => socket.write("two"), 20);
        setTimeout(() => {
            socket.write("three");
            socket.end();
        }, 40);
    });
    await listen(server);

    const got = await new Promise((resolve, reject) => {
        const client = net.connect(server.address().port, "127.0.0.1");
        let text = "";
        let paused = false;
        client.on("data", (chunk) => {
            text += chunk.toString("utf8");
            if (!paused) {
                paused = true;
                client.pause();
                ok(client.isPaused(), "pause() is observable");
                eq(client.readableFlowing, false, "pause() stops flowing");
                setTimeout(() => {
                    client.resume();
                    eq(client.readableFlowing, true, "resume() restarts flowing");
                }, 50);
            }
        });
        client.on("error", reject);
        client.on("end", () => resolve(text));
    });
    eq(got, "onetwothree", "pause/resume loses no byte");
    await closeServer(server);
}

// --- backpressure: write() false and one 'drain' ---------------------------------------------

async function drainTest() {
    const size = 64 * 1024;
    const chunks = 16;
    const server = net.createServer((socket) => {
        let total = 0;
        socket.on("data", (chunk) => {
            total += chunk.length;
            if (total === size * chunks) socket.end("done");
        });
    });
    await listen(server);

    const result = await new Promise((resolve, reject) => {
        const client = net.connect(server.address().port, "127.0.0.1");
        const chunk = Buffer.alloc(size, 97);
        let drains = 0;
        let sawFalse = false;
        let answer = "";
        client.on("connect", () => {
            client.on("drain", () => {
                drains += 1;
            });
            for (let index = 0; index < chunks; index += 1) {
                if (client.write(chunk) === false) sawFalse = true;
            }
            ok(client.writableLength > 0, "writableLength reports bytes still with the task");
            ok(sawFalse, "a large write returns false");
        });
        client.on("data", (data) => {
            answer += data.toString("utf8");
        });
        client.on("error", reject);
        client.on("end", () => resolve({ drains, answer, sawFalse }));
    });

    ok(result.sawFalse, "write() returned false past the high-water mark");
    ok(result.drains >= 1, "'drain' is emitted after a false write");
    eq(result.answer, "done", "the server received the whole 1 MiB");
    await closeServer(server);
}

// --- setTimeout ------------------------------------------------------------------------------

async function timeoutTest() {
    const server = net.createServer((socket) => socket.resume());
    await listen(server);
    let fired = false;
    await new Promise((resolve, reject) => {
        const client = net.connect(server.address().port, "127.0.0.1");
        client.setTimeout(30, () => {
            fired = true;
            client.destroy();
        });
        client.on("error", reject);
        client.on("close", resolve);
    });
    ok(fired, "setTimeout emitted 'timeout'");
    await closeServer(server);
}

// --- destroy(err) emits locally, and double destroy is a no-op -------------------------------

async function destroyTest() {
    const server = net.createServer((socket) => socket.resume());
    await listen(server);
    const marker = new Error("local");
    marker.code = "ELOCAL";
    let errors = 0;
    let closes = 0;
    let client = null;
    await new Promise((resolve) => {
        client = net.connect(server.address().port, "127.0.0.1");
        client.on("error", (error) => {
            errors += 1;
            eq(error, marker, "destroy(err) emits the exact error object");
        });
        client.on("close", () => {
            closes += 1;
        });
        client.on("connect", () => {
            client.destroy(marker);
            client.destroy();
            setTimeout(resolve, 30);
        });
    });
    eq(errors, 1, "destroy(err) emits one error");
    eq(closes, 1, "double destroy emits one close");
    ok(client.destroyed, "a destroyed socket reports destroyed");
    await closeServer(server);
}

// --- a late consumer still gets bytes (no read before a consumer asks) -----------------------

async function lateConsumerTest() {
    const server = net.createServer((socket) => {
        socket.write("early");
        socket.end();
    });
    await listen(server);
    const client = net.connect(server.address().port, "127.0.0.1");
    await delay(25);
    eq(client.readableFlowing, null, "a socket with no consumer is not flowing");
    const text = await new Promise((resolve, reject) => {
        let got = "";
        client.on("data", (chunk) => {
            got += chunk.toString("utf8");
        });
        client.on("error", reject);
        client.on("end", () => resolve(got));
    });
    eq(text, "early", "bytes are delivered once a consumer attaches");
    await closeServer(server);
}

// --- unref lets the process exit while the server is still listening --------------------------

function unrefTest() {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
        server.unref();
        console.log("unref: listening, process should exit");
        // If the unref did not work, the process stays alive; this unref'd watchdog reports it and
        // fails instead of hanging the harness.
        const watchdog = setTimeout(() => {
            console.log("unref: FAIL (server kept the loop alive)");
            process.exit(1);
        }, 1500);
        watchdog.unref();
    });
}

// --- runner ----------------------------------------------------------------------------------

async function main() {
    blockListTest();
    await echoTest();
    await halfCloseTest();
    await allowHalfOpenTest();
    await pauseResumeTest();
    await drainTest();
    await timeoutTest();
    await destroyTest();
    await lateConsumerTest();
    console.log(`net: ${passed} passed, ${failed} failed`);
    for (const failure of failures) console.log(`fail: ${failure}`);
    if (failed !== 0) process.exitCode = 1;
    unrefTest();
}

main().catch((error) => {
    console.log(`net: FAIL ${error && error.stack ? error.stack : error}`);
    process.exitCode = 1;
});
