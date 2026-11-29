// D84: onde installs its globals by assignment, so they are enumerable; Node's are not.
console.log(Object.keys(globalThis).includes("process"));
console.log(Object.keys(globalThis).includes("__ln_host"));
