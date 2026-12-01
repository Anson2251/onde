"use strict";

// A reply queued from the server's `'end'` handler is larger than the kernel socket buffer, and the
// client is not reading yet: the bytes are still in the writer when `socket.end()` makes the
// writable finish. Reporting `'finish'` before that queue is flushed lets auto-destroy close the
// handle with the reply half written, so the count the client sees is the regression signal.

const net = require("net");

const SIZE = 1024 * 1024;

const server = net.createServer((socket) => {
    socket.resume();
    socket.on("end", () => socket.end(Buffer.alloc(SIZE, 7)));
});

server.listen(0, "127.0.0.1", () => {
    const client = net.connect(server.address().port, "127.0.0.1", () => {
        // Reading late forces the reply into the writer instead of the kernel buffer.
        client.pause();
        setTimeout(() => client.resume(), 100);
        client.end("request");
    });
    let received = 0;
    client.on("data", (chunk) => (received += chunk.length));
    client.on("end", () => {
        console.log(`received:${received} expected:${SIZE}`);
        server.close();
    });
});
