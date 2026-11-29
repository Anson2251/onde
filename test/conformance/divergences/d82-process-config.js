// onde has no V8 and no configure step: these describe the build onde is (D82). Node's own
// `test/common` reads both objects while it loads.
const config = process.config;
console.log(typeof config, typeof config.variables, typeof config.target_defaults);
console.log(config.variables.v8_enable_i18n_support, config.variables.v8_enable_sandbox);
console.log(typeof config.variables.node_shared, typeof config.variables.node_use_ffi);
console.log(["Debug", "Release"].includes(config.target_defaults.default_configuration));
console.log(process.features.inspector, typeof process.features.debug, typeof process.features.tls);
