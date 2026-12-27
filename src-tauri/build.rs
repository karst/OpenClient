use std::{env, path::Path, process::Command};

fn main() {
    // The tiny program behind each game in the Windows Start menu, see src/startmenu.rs. It ends up inside OpenClient.
    println!("cargo:rerun-if-changed=starter/main.rs");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let to = Path::new(&env::var("OUT_DIR").unwrap()).join("starter.exe");
        let ok = Command::new(env::var("RUSTC").unwrap()).args(["starter/main.rs", "--edition=2021", "--crate-name=starter", "--crate-type=bin", "--target", &env::var("TARGET").unwrap()])
            .args(["-Copt-level=z", "-Cpanic=abort", "-Cstrip=symbols", "-Ctarget-feature=+crt-static", "-o"]).arg(&to).status().unwrap().success();
        assert!(ok, "the starter for the Start menu didn't compile");
    }
    tauri_build::build()
}
