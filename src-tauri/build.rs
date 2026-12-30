fn main() {
    let happ = "../workdir/trailmesh.happ";
    println!("cargo:rerun-if-changed={happ}");
    if !std::path::Path::new(happ).exists() {
        println!("cargo:warning=workdir/trailmesh.happ is missing: run npm run holochain:build and npm run holochain:pack first");
    }
    for name in [
        "TRAILMESH_NETWORK_SEED",
        "TRAILMESH_BOOTSTRAP_URL",
        "TRAILMESH_RELAY_URL",
    ] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    tauri_build::build();
}
