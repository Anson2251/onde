"use strict";
// `server.listen(callback)` binds port 0; Node also accepts `listen()` with no arguments.
const net = require("net");

const server = net.createServer((socket) => socket.end("ok"));
server.listen(() => {
    console.log(server.listening, typeof server.address().port === "number");
    const client = net.connect(server.address().port, "127.0.0.1");
    client.setEncoding("utf8");
    let data = "";
    client.on("data", (chunk) => {
        data += chunk;
    });
    client.on("end", () => {
        console.log(data);
        server.close(() => console.log("closed"));
    });
});
