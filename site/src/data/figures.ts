import pkg from "../../package.json";

export const repoUrl = pkg.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");

export const figures = {
    fullBuild: "7.8",
    minimalBuild: "3.7",
    coldStart: "5.3",
    helloRss: "9.3",
    nodeInstall: "223",
    bunInstall: "59",
    httpOndeRps: "12.1k",
    httpNodeRps: "30.8k",
    httpShare: "39%",
    httpOndeP50: "1.5",
    httpNodeP50: "3.2",
    httpOndeP99: "22.3",
    httpNodeP99: "6.4",
    fibOnde: "56.6",
    fibNode: "6.0",
};

export const measurements = {
    date: "2026-12-10",
    rssDate: "2026-11-24",
    machine: "M3 MacBook Air",
    methods: `${repoUrl}/tree/main/test/bench`,
    performance: `${repoUrl}/tree/main/test/net`,
    featureBench: `${repoUrl}/blob/main/test/features/size.sh`,
    echoBench: `${repoUrl}/blob/main/test/net/bench.sh`,
    computeBench: `${repoUrl}/blob/main/test/bench/run.js`,
};

export const band = [
    { label: "Full build", value: figures.fullBuild, unit: "MB" },
    { label: "Minimal build", value: figures.minimalBuild, unit: "MB" },
    { label: "Cold start", value: figures.coldStart, unit: "ms" },
    { label: "Hello server RSS", value: figures.helloRss, unit: "MB" },
];

export const installs = {
    node: "26.14.0",
    bun: "1.3.10",
    date: "2026-12-10",
};

export const featureLadder = [
    { build: "baseline", modules: "core only", size: "3.7 MB" },
    { build: "repl", modules: "interactive REPL", size: "+48 KB" },
    { build: "node-zlib", modules: "zlib", size: "+106 KB" },
    { build: "node-crypto", modules: "crypto", size: "+127 KB" },
    { build: "ffi", modules: "onde:ffi", size: "+170 KB" },
    { build: "node-net", modules: "net, http, dns", size: "+220 KB" },
    { build: "zstd", modules: "onde:zstd", size: "+536 KB" },
    { build: "node-tls", modules: "tls, https", size: "+1.4 MB" },
    { build: "node-sqlite", modules: "SQLite 3.53.2", size: "+2.1 MB" },
    { build: "full", modules: "all of the above", size: "7.8 MB" },
];
