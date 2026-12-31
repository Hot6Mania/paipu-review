use std::env;
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let repo_root = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .expect("Expected desktop/src-tauri inside repo root")
        .to_path_buf();

    let mikiri_src = env::var("MIKIRI_SRC_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| repo_root.join(".build-cache").join("mikiri"));

    let mikiri_inc = mikiri_src.join("src");
    let android_mikiri_dir = repo_root.join("android").join("native-mikiri");
    let desktop_cpp_dir = manifest_dir.join("cpp");

    if !mikiri_inc.join("mikiri/core/runtime.cpp").exists() {
        panic!(
            "Mikiri C++ source not found at {:?}. Clone https://github.com/nanomena/mikiri into .build-cache/mikiri or set MIKIRI_SRC_DIR.",
            mikiri_src
        );
    }

    println!("cargo:rerun-if-env-changed=MIKIRI_SRC_DIR");
    println!("cargo:rerun-if-changed={}", desktop_cpp_dir.display());
    println!("cargo:rerun-if-changed={}", android_mikiri_dir.display());

    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let is_msvc = target_env == "msvc";
    let is_macos = target_os == "macos";

    let configure_cpp = |b: &mut cc::Build| {
        b.cpp(true)
            .include(&mikiri_inc)
            .include(&android_mikiri_dir)
            .include(&desktop_cpp_dir)
            .warnings(false);
        if is_msvc {
            b.flag("/std:c++17").flag("/EHsc").flag("/O2").define("NOMINMAX", None);
        } else {
            b.flag("-std=c++17").flag("-O3");
            if is_macos {
                // Ensure consistent C++17 runtime across arm64 + x86_64 Universal builds
                let deploy = env::var("MACOSX_DEPLOYMENT_TARGET")
                    .unwrap_or_else(|_| "13.0".to_string());
                b.flag(format!("-mmacosx-version-min={deploy}"));
            }
        }
    };

    // 1. Core Mikiri + batch + C bridge
    let mut core = cc::Build::new();
    configure_cpp(&mut core);
    for rel in [
        "mikiri/core/model.cpp",
        "mikiri/core/sha256.cpp",
        "mikiri/core/runtime.cpp",
        "mikiri/core/c_api.cpp",
        "mikiri/riichi/dp_distance.cpp",
        "mikiri/riichi/projection.cpp",
        "mikiri/riichi/mjai_session.cpp",
        "mikiri/riichi/session_cache.cpp",
        "mikiri/riichi/session_c_api.cpp",
    ] {
        core.file(mikiri_inc.join(rel));
    }
    core.file(android_mikiri_dir.join("bots_embedded.cpp"));
    core.file(android_mikiri_dir.join("mikiri_batch.cpp"));
    core.file(desktop_cpp_dir.join("mikiri_c_bridge.cpp"));

    if target_arch == "x86_64" {
        core.file(desktop_cpp_dir.join("gemm_dispatch_x86.cpp"));
        core.compile("mikiri_desktop_core");

        // Compile ISA-specific GEMM objects for runtime CPUID+XCR0 dispatch
        // (non-Apple: AVX-512 > AVX2+FMA > SSE2; macOS x86_64: AVX2+FMA > SSE2)
        let gemm_src = mikiri_inc.join("mikiri/core/gemm.cpp");

        let mut base = cc::Build::new();
        configure_cpp(&mut base);
        base.define("MIKIRI_GEMM", Some("linear_f32_baseline"));
        base.file(&gemm_src);
        base.compile("mikiri_gemm_baseline");

        let mut avx2 = cc::Build::new();
        configure_cpp(&mut avx2);
        avx2.define("MIKIRI_GEMM", Some("linear_f32_avx2"));
        if is_msvc {
            avx2.flag("/arch:AVX2").define("__FMA__", None);
        } else {
            avx2.flag("-mavx2").flag("-mfma");
        }
        avx2.file(&gemm_src);
        avx2.compile("mikiri_gemm_avx2");

        if !is_macos {
            let mut avx512 = cc::Build::new();
            configure_cpp(&mut avx512);
            avx512.define("MIKIRI_GEMM", Some("linear_f32_avx512"));
            if is_msvc {
                avx512.flag("/arch:AVX512");
            } else {
                avx512.flag("-mavx512f").flag("-mfma");
            }
            avx512.file(&gemm_src);
            avx512.compile("mikiri_gemm_avx512");
        }
    } else if target_arch == "aarch64" {
        core.file(android_mikiri_dir.join("gemm_arm64_panel.cpp"));
        core.compile("mikiri_desktop_core");
    } else {
        core.file(mikiri_inc.join("mikiri/core/gemm.cpp"));
        core.compile("mikiri_desktop_core");
    }

    tauri_build::build();
}
