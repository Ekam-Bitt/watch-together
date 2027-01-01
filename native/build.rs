fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "macos" {
        let root = std::env::var("CARGO_MANIFEST_DIR").unwrap();
        println!("cargo:rerun-if-changed=src/video_mac.m");
        println!("cargo:rustc-link-search=native={root}/../vendor/mac");
        println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path/../Frameworks");
        for framework in ["Cocoa", "QuartzCore", "OpenGL", "IOKit", "AVFoundation", "WebKit"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        let mut build = cc::Build::new();
        if std::env::var("CARGO_FEATURE_TESTING").is_ok() { build.define("TESTING", None); }
        build.file("src/video_mac.m").include("include").flag("-fobjc-arc")
            .flag("-Wno-deprecated-declarations").compile("video_mac");
    }
    tauri_build::build()
}
