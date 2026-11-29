// D85: the frame shape is Node's, but QuickJS has no V8 script ids to report.
const util = require("util");
function inner() {
    return util.getCallSites(2);
}
const sites = inner();
console.log(Array.isArray(sites), sites.length);
console.log(Object.keys(sites[0]).sort().join(","));
console.log(sites[0].functionName);
console.log(typeof sites[0].scriptName, typeof sites[0].lineNumber, sites[0].scriptId === "");
for (const bad of [0, 1.5, "1"]) {
    try {
        util.getCallSites(bad);
        console.log("no throw");
    } catch (error) {
        console.log(error.code);
    }
}
