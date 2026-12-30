//! TrailMesh mobile shell: the existing web UI, plus a Holochain conductor in the same process.

mod network;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_trailmesh_device::init())
        .manage(network::Network::default())
        .invoke_handler(tauri::generate_handler![
            network::network_session,
            network::sign_zome_call
        ])
        .run(tauri::generate_context!());
    if app.is_err() {
        std::process::exit(1);
    }
}
