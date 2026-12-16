use std::env;
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let package_root = manifest_dir.parent().expect("native/ has a package parent");
    let build_root = package_root.join(".build");
    let litehtml_src = build_root.join("litehtml");
    let litehtml_build = build_root.join("litehtml-build");
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let master_css = package_root.join("master.css");
    let master_css_source = std::fs::read_to_string(&master_css)
        .expect("packages/litehtml/master.css must be readable UTF-8");
    let generated_master = out_dir.join("plugin_master_css.h");
    std::fs::write(
        &generated_master,
        format!(
            "inline constexpr const char *kPluginMasterCss = R\"ONDE_MASTER_CSS({})ONDE_MASTER_CSS\";\n",
            master_css_source
        ),
    )
    .expect("could not generate plugin_master_css.h");

    let include = litehtml_src.join("include");
    let litehtml_lib = litehtml_build.clone();
    let gumbo_lib = litehtml_build.join("src").join("gumbo");

    cc::Build::new()
        .cpp(true)
        .std("c++17")
        .warnings(false)
        .file(manifest_dir.join("csrc/lh_bridge.cpp"))
        .include(&include)
        .include(&out_dir)
        .include(include.join("litehtml"))
        .include(litehtml_src.join("src/gumbo/include"))
        .include(litehtml_src.join("src/gumbo/include/gumbo"))
        .compile("onde_lh_bridge");

    println!("cargo:rustc-link-search=native={}", litehtml_lib.display());
    println!("cargo:rustc-link-search=native={}", gumbo_lib.display());
    println!("cargo:rustc-link-lib=static=litehtml");
    println!("cargo:rustc-link-lib=static=gumbo");
    println!("cargo:rustc-link-lib=dylib=c++");
    if env::var("CARGO_CFG_TARGET_OS").ok().as_deref() == Some("macos") {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-install_name,@rpath/libonde_litehtml.dylib");
    }
    println!("cargo:rerun-if-changed=csrc/lh_bridge.cpp");
    println!("cargo:rerun-if-changed=src/lib.rs");
    println!("cargo:rerun-if-changed={}", master_css.display());
    println!(
        "cargo:rerun-if-changed={}",
        litehtml_src.join("include/litehtml.h").display()
    );
}
