const { Worker, isMainThread } = require("worker_threads");

console.log("main:" + isMainThread);

const worker = new Worker(
    `
const { parentPort, workerData } = require("worker_threads");
const fs = require("fs");
let results = {};
function finish() {
    if (results.promise === undefined || results.callback === undefined) return;
    parentPort.postMessage(results);
    parentPort.once("message", () => process.exit(0));
}
fs.promises.readFile(workerData.file, "utf8").then(
    (text) => {
        results.promise = text.includes("workerData");
        finish();
    },
    (error) => {
        results.promise = "error:" + error.message;
        finish();
    },
);
fs.readFile(workerData.file, "utf8", (error, text) => {
    results.callback = !error && text.includes("workerData");
    finish();
});
`,
    { eval: true, workerData: { file: __filename } },
);

worker.on("message", (message) => {
    console.log("promise:" + message.promise);
    console.log("callback:" + message.callback);
    worker.postMessage("done");
});
worker.on("exit", (code) => console.log("exit:" + code));
