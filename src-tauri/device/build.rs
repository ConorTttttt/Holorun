/// Commands the web UI may call. `keystoreSecret` is left out on purpose: only Rust reads it.
const COMMANDS: &[&str] = &[
    "start_recording",
    "pause_recording",
    "resume_recording",
    "stop_recording",
    "recording_status",
    "discard_recording",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
