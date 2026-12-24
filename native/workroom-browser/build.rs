fn main() {
    assert_eq!(std::env::var("CARGO_CFG_TARGET_OS").unwrap(), "macos");
    let mut build=cc::Build::new();
    build.file("src/cocoa.m").flag("-fobjc-arc").warnings_into_errors(true);
    if std::env::var_os("CARGO_FEATURE_FIXTURES").is_some(){build.define("ATZ_BROWSER_FIXTURES",None);}
    build.compile("workroom_browser_cocoa");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=CoreGraphics");
    println!("cargo:rustc-link-lib=framework=IOKit");
    println!("cargo:rerun-if-changed=src/cocoa.m");
}
