fn main() {
    for key in [
        "WAFER_ENGINE_FILE",
        "WAFER_ENGINE_ID",
        "HELIOS_BUILD_TIME",
        "HELIOS_BUILD_VERSION",
        "HELIOS_REMAPPED_BUILD",
    ] {
        println!("cargo:rerun-if-env-changed={key}");
    }
    if let Some(engine) = std::env::var_os("WAFER_ENGINE_FILE") {
        println!(
            "cargo:rerun-if-changed={}",
            std::path::Path::new(&engine).display()
        );
    }
    let bundled = std::env::var_os("CARGO_FEATURE_BUNDLED").is_some();
    let version = env!("CARGO_PKG_VERSION");
    let mut windows = tauri_build::WindowsAttributes::new().window_icon_path("icons/icon.ico");
    if bundled {
        assert_eq!(
            std::env::var("HELIOS_REMAPPED_BUILD").as_deref(),
            Ok("1"),
            "Build the bundled desktop using build_windows.py with --remap-path-prefix."
        );
        assert_eq!(
            std::env::var("HELIOS_BUILD_VERSION").as_deref(),
            Ok(version)
        );
        let stamp = std::env::var("HELIOS_BUILD_TIME").expect("missing desktop build time");
        assert!(stamp
            .bytes()
            .all(|c| c.is_ascii_digit() || b" :-UTC".contains(&c)));
        windows = windows.append_rc_content(format!(
            "HELIOS_BUILD_METADATA RCDATA BEGIN \"HELIOS {version} {stamp}\\0\" END"
        ));
    }
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("desktop resource build failed");
}
