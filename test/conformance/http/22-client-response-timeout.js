"use strict";
const http = require("http");
const server = http.createServer((req, res) => res.flushHeaders());
server.listen(0, "127.0.0.1", () => {
    const req = http.get({ host: "127.0.0.1", port: server.address().port }, (res) => {
        res.on("timeout", () => {
            console.log("res timeout");
            req.destroy();
            server.close(() => console.log("closed"));
        });
        res.setTimeout(5);
    });
});
