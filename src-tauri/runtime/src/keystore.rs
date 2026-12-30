//! Opens the keystore that holds the user's key.
//!
//! This does what `holochain_keystore::spawn_lair_keystore_in_proc` does, with the same files, but
//! without lair's file lock: Rust has no file locks on Android (`File::try_lock` returns
//! "unsupported" there in 1.97), so the original cannot start. The lock keeps two programs from
//! writing the same keystore. Only this app can open its private directory, and the app runs as
//! one process that starts one `Runtime`.

use std::path::Path;
use std::sync::Arc;

use holochain_keystore::MetaLairClient;
use lair_keystore::create_sql_pool_factory;
use lair_keystore::dependencies::lair_keystore_api::{
    config::{LairServerConfig, LairServerConfigInner},
    in_proc_keystore::InProcKeystore,
    types::SharedLockedArray,
    LairResult,
};

const CONFIG_FILE: &str = "lair-keystore-config.yaml";

pub(crate) async fn open(dir: &Path, passphrase: SharedLockedArray) -> LairResult<MetaLairClient> {
    let config = config(dir, passphrase.clone()).await?;
    let store = create_sql_pool_factory(&config.store_file, &config.database_salt);
    let keystore = InProcKeystore::new(config, store, passphrase).await?;
    MetaLairClient::from_client(keystore.new_client().await?).await
}

async fn config(dir: &Path, passphrase: SharedLockedArray) -> LairResult<LairServerConfig> {
    let path = dir.join(CONFIG_FILE);
    match std::fs::read(&path) {
        Ok(bytes) => Ok(Arc::new(LairServerConfigInner::from_bytes(&bytes)?)),
        // Only a missing file means first launch. Replacing a file that exists loses the key.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(dir)?;
            let config = LairServerConfigInner::new(dir, passphrase).await?;
            // Renamed into place, so a crash cannot leave half a file.
            let partial = path.with_extension("partial");
            std::fs::write(&partial, config.to_string())?;
            std::fs::rename(&partial, &path)?;
            Ok(Arc::new(config))
        }
        Err(error) => Err(error.into()),
    }
}
