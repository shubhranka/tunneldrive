fn main() {
    // The icons are compiled into the binary; rebuild when they change.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
