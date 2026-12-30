//! Rust side of the phone-only features. The UI calls the recording commands directly; they are
//! implemented in Kotlin (`android/`).

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(target_os = "android")]
const ANDROID_PACKAGE: &str = "io.github.conortttttt.trailmesh.device";

#[derive(Debug)]
pub struct DeviceSecretUnavailable;

pub struct Device<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    _runtime: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Device<R> {
    /// The random secret that unlocks this device's Holochain keystore. It is stored encrypted
    /// under a key that never leaves the phone's secure hardware. It must never reach the UI.
    #[cfg(target_os = "android")]
    pub async fn keystore_secret(&self) -> Result<String, DeviceSecretUnavailable> {
        #[derive(serde::Deserialize)]
        struct Response {
            secret: String,
        }
        self.handle
            .run_mobile_plugin_async::<Response>("keystoreSecret", ())
            .await
            .map(|response| response.secret)
            .map_err(|_| DeviceSecretUnavailable)
    }

    /// Fails closed until this platform has secure storage for the secret.
    #[cfg(not(target_os = "android"))]
    pub async fn keystore_secret(&self) -> Result<String, DeviceSecretUnavailable> {
        Err(DeviceSecretUnavailable)
    }
}

pub trait DeviceExt<R: Runtime> {
    fn device(&self) -> &Device<R>;
}

impl<R: Runtime, T: Manager<R>> DeviceExt<R> for T {
    fn device(&self) -> &Device<R> {
        self.state::<Device<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("trailmesh-device")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let device = Device::<R> {
                handle: _api.register_android_plugin(ANDROID_PACKAGE, "DevicePlugin")?,
            };
            #[cfg(not(target_os = "android"))]
            let device = Device::<R> {
                _runtime: std::marker::PhantomData,
            };
            app.manage(device);
            Ok(())
        })
        .build()
}
