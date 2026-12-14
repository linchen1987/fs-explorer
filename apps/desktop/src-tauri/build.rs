fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/preview/webview.m");
        cc::Build::new()
            .file("src/preview/webview.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("html_preview");
        println!("cargo:rustc-link-lib=framework=WebKit");
    }
    tauri_build::build()
}
