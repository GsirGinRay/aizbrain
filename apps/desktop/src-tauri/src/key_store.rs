use crate::atomic_write::{AtomicWriter, WriteOutcome};
use crate::canonical::{public_key_fingerprint, sign_request_with_pkcs8, DeviceCanonicalRequest};
use crate::error::NativeError;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum KeyBackend {
    #[serde(rename = "windows-dpapi-v1")]
    WindowsDpapiV1,
    #[serde(rename = "macos-keychain-v1")]
    MacosKeychainV1,
    #[serde(rename = "linux-wrapped-key-v1")]
    LinuxWrappedKeyV1,
    #[serde(rename = "test-memory-v1")]
    TestMemoryV1,
}

impl KeyBackend {
    fn label(self) -> &'static str {
        match self {
            KeyBackend::WindowsDpapiV1 => "windows-dpapi-v1",
            KeyBackend::MacosKeychainV1 => "macos-keychain-v1",
            KeyBackend::LinuxWrappedKeyV1 => "linux-wrapped-key-v1",
            KeyBackend::TestMemoryV1 => "test-memory-v1",
        }
    }
}

/// The backend `protect_key` uses on this platform.
#[cfg(target_os = "macos")]
const PLATFORM_BACKEND: KeyBackend = KeyBackend::MacosKeychainV1;
#[cfg(target_os = "linux")]
const PLATFORM_BACKEND: KeyBackend = KeyBackend::LinuxWrappedKeyV1;
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
const PLATFORM_BACKEND: KeyBackend = KeyBackend::WindowsDpapiV1;

#[derive(Debug, Clone, Serialize)]
pub struct PublicIdentity {
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "publicKeyBase64Url")]
    pub public_key_base64_url: String,
    pub fingerprint: String,
    pub backend: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PersistedKey {
    version: u8,
    algorithm: String,
    backend: KeyBackend,
    #[serde(rename = "deviceId")]
    device_id: String,
    #[serde(rename = "publicKeyBase64Url")]
    public_key_base64_url: String,
    fingerprint: String,
    #[serde(rename = "protectedKeyBase64Url")]
    protected_key_base64_url: String,
}

pub struct KeyStore {
    identity: PublicIdentity,
    backend: KeyBackend,
    protected_key: Mutex<Zeroizing<Vec<u8>>>,
    key_path: Option<PathBuf>,
}

impl KeyStore {
    pub fn open(app_data_dir: &Path) -> Result<Self, NativeError> {
        fs::create_dir_all(app_data_dir)?;
        let path = app_data_dir.join("device-key-v1.json");
        if path.exists() {
            if fs::metadata(&path)?.len() > 16 * 1024 {
                return Err(NativeError::KeyStorageUnavailable);
            }
            let persisted: PersistedKey = serde_json::from_slice(&fs::read(&path)?)
                .map_err(|_| NativeError::KeyStorageUnavailable)?;
            if persisted.version != 1
                || persisted.algorithm != "Ed25519"
                || persisted.backend != PLATFORM_BACKEND
                || persisted.device_id.is_empty()
                || persisted.device_id.len() > 128
            {
                return Err(NativeError::KeyStorageUnavailable);
            }
            let protected_key = URL_SAFE_NO_PAD
                .decode(persisted.protected_key_base64_url)
                .map_err(|_| NativeError::KeyStorageUnavailable)?;
            let private_key = Zeroizing::new(unprotect_key(&protected_key)?);
            let (public_key_base64_url, fingerprint) = {
                let key = Ed25519KeyPair::from_pkcs8(private_key.as_slice())
                    .map_err(|_| NativeError::KeyStorageUnavailable)?;
                (
                    URL_SAFE_NO_PAD.encode(key.public_key().as_ref()),
                    public_key_fingerprint(key.public_key().as_ref()),
                )
            };
            let metadata_matches = persisted.public_key_base64_url == public_key_base64_url
                && persisted.fingerprint == fingerprint;
            if !metadata_matches {
                return Err(NativeError::KeyStorageUnavailable);
            }
            let identity = PublicIdentity {
                device_id: persisted.device_id,
                public_key_base64_url: persisted.public_key_base64_url,
                fingerprint: persisted.fingerprint,
                backend: PLATFORM_BACKEND.label().to_owned(),
            };
            return Ok(Self {
                identity,
                backend: PLATFORM_BACKEND,
                protected_key: Mutex::new(Zeroizing::new(protected_key)),
                key_path: Some(path),
            });
        }

        let rng = SystemRandom::new();
        let generated = Zeroizing::new(
            Ed25519KeyPair::generate_pkcs8(&rng)
                .map_err(|_| NativeError::KeyStorageUnavailable)?
                .as_ref()
                .to_vec(),
        );
        let key = Ed25519KeyPair::from_pkcs8(&generated)
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        let public_key = key.public_key().as_ref();
        let protected_key = protect_key(&generated)?;
        let identity = PublicIdentity {
            device_id: Uuid::new_v4().to_string(),
            public_key_base64_url: URL_SAFE_NO_PAD.encode(public_key),
            fingerprint: public_key_fingerprint(public_key),
            backend: PLATFORM_BACKEND.label().to_owned(),
        };
        let persisted = PersistedKey {
            version: 1,
            algorithm: "Ed25519".to_owned(),
            backend: PLATFORM_BACKEND,
            device_id: identity.device_id.clone(),
            public_key_base64_url: identity.public_key_base64_url.clone(),
            fingerprint: identity.fingerprint.clone(),
            protected_key_base64_url: URL_SAFE_NO_PAD.encode(&protected_key),
        };
        let bytes = serde_json::to_vec_pretty(&persisted)
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        use std::io::Write;
        file.write_all(&bytes)?;
        file.sync_all()?;
        Ok(Self {
            identity,
            backend: PLATFORM_BACKEND,
            protected_key: Mutex::new(Zeroizing::new(protected_key)),
            key_path: Some(path),
        })
    }

    pub fn create_for_test(_directory: &Path) -> Result<Self, NativeError> {
        let rng = SystemRandom::new();
        let pkcs8 =
            Ed25519KeyPair::generate_pkcs8(&rng).map_err(|_| NativeError::KeyStorageUnavailable)?;
        let key = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref())
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        let public_key = key.public_key().as_ref();
        Ok(Self {
            identity: PublicIdentity {
                device_id: "test-device".to_owned(),
                public_key_base64_url: URL_SAFE_NO_PAD.encode(public_key),
                fingerprint: public_key_fingerprint(public_key),
                backend: "test-memory-v1".to_owned(),
            },
            backend: KeyBackend::TestMemoryV1,
            protected_key: Mutex::new(Zeroizing::new(pkcs8.as_ref().to_vec())),
            key_path: None,
        })
    }

    pub fn backend(&self) -> KeyBackend {
        self.backend
    }

    pub fn public_identity(&self) -> PublicIdentity {
        self.identity.clone()
    }

    pub fn set_device_id(&mut self, device_id: &str) -> Result<(), NativeError> {
        let canonical = Uuid::parse_str(device_id)
            .map_err(|_| NativeError::InvalidRequest)?
            .to_string();
        if canonical == self.identity.device_id {
            return Ok(());
        }
        if let Some(path) = &self.key_path {
            let original = fs::read(path)?;
            let mut persisted: PersistedKey = serde_json::from_slice(&original)
                .map_err(|_| NativeError::KeyStorageUnavailable)?;
            persisted.device_id = canonical.clone();
            let replacement = serde_json::to_vec_pretty(&persisted)
                .map_err(|_| NativeError::KeyStorageUnavailable)?;
            let journal_dir = path
                .parent()
                .ok_or(NativeError::KeyStorageUnavailable)?
                .join("key-journals");
            let outcome =
                AtomicWriter::new(journal_dir)?.write_bytes(path, &original, &replacement, None)?;
            if outcome == WriteOutcome::CommitUnknown {
                let confirmed: PersistedKey = serde_json::from_slice(&fs::read(path)?)
                    .map_err(|_| NativeError::KeyStorageUnavailable)?;
                if confirmed.device_id != canonical {
                    return Err(NativeError::KeyStorageUnavailable);
                }
            }
        }
        self.identity.device_id = canonical;
        Ok(())
    }

    pub fn sign(&self, request: &DeviceCanonicalRequest) -> Result<String, NativeError> {
        let protected = self
            .protected_key
            .lock()
            .map_err(|_| NativeError::KeyStorageUnavailable)?
            .clone();
        let private_key = Zeroizing::new(match self.backend {
            KeyBackend::TestMemoryV1 => protected.to_vec(),
            KeyBackend::WindowsDpapiV1
            | KeyBackend::MacosKeychainV1
            | KeyBackend::LinuxWrappedKeyV1 => unprotect_key(protected.as_slice())?,
        });
        sign_request_with_pkcs8(private_key.as_slice(), request)
    }
}

#[cfg(windows)]
pub(crate) fn protect_key(value: &[u8]) -> Result<Vec<u8>, NativeError> {
    use std::ptr::null;
    use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: value.len() as u32,
        pbData: value.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let result = unsafe {
        CryptProtectData(
            &input,
            null(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if result == 0 || output.pbData.is_null() {
        let _ = unsafe { GetLastError() };
        return Err(NativeError::KeyStorageUnavailable);
    }
    let protected =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        LocalFree(output.pbData as *mut std::ffi::c_void);
    }
    Ok(protected)
}

#[cfg(target_os = "macos")]
pub(crate) fn protect_key(value: &[u8]) -> Result<Vec<u8>, NativeError> {
    keychain::seal(keychain::SERVICE, keychain::ACCOUNT, value)
}

#[cfg(target_os = "linux")]
pub(crate) fn protect_key(value: &[u8]) -> Result<Vec<u8>, NativeError> {
    keyring::KeySource::system()?.seal(value)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(crate) fn protect_key(_value: &[u8]) -> Result<Vec<u8>, NativeError> {
    Err(NativeError::KeyStorageUnavailable)
}

#[cfg(windows)]
pub(crate) fn unprotect_key(value: &[u8]) -> Result<Vec<u8>, NativeError> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: value.len() as u32,
        pbData: value.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let result = unsafe {
        CryptUnprotectData(
            &input,
            null_mut(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if result == 0 || output.pbData.is_null() {
        let _ = unsafe { GetLastError() };
        return Err(NativeError::KeyStorageUnavailable);
    }
    let plain =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        LocalFree(output.pbData as *mut std::ffi::c_void);
    }
    Ok(plain)
}

#[cfg(target_os = "macos")]
pub(crate) fn unprotect_key(value: &[u8]) -> Result<Vec<u8>, NativeError> {
    keychain::open(keychain::SERVICE, keychain::ACCOUNT, value)
}

#[cfg(target_os = "linux")]
pub(crate) fn unprotect_key(value: &[u8]) -> Result<Vec<u8>, NativeError> {
    keyring::KeySource::system()?.open(value)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(crate) fn unprotect_key(_value: &[u8]) -> Result<Vec<u8>, NativeError> {
    Err(NativeError::KeyStorageUnavailable)
}

/// macOS has no DPAPI. The login Keychain holds one random AES-256-GCM key and
/// the files on disk only hold data sealed with it, laid out as
/// `FORMAT || nonce || ciphertext+tag`.
#[cfg(target_os = "macos")]
mod keychain {
    use crate::error::NativeError;
    use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
    use ring::rand::{SecureRandom, SystemRandom};
    use security_framework::passwords::{get_generic_password, set_generic_password};
    use zeroize::Zeroizing;

    pub const SERVICE: &str = "app.secondbrain.workspace";
    pub const ACCOUNT: &str = "local-key-wrap-v1";
    const FORMAT: u8 = 1;
    const AAD: &[u8] = b"aizbrain-key-wrap-v1";
    const TAG_LEN: usize = 16;
    const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;

    fn wrapping_key(service: &str, account: &str, create: bool) -> Result<LessSafeKey, NativeError> {
        let bytes = match get_generic_password(service, account) {
            Ok(bytes) => Zeroizing::new(bytes),
            Err(error) if create && error.code() == ERR_SEC_ITEM_NOT_FOUND => {
                let mut fresh = Zeroizing::new(vec![0u8; 32]);
                SystemRandom::new()
                    .fill(&mut fresh)
                    .map_err(|_| NativeError::KeyStorageUnavailable)?;
                if set_generic_password(service, account, &fresh).is_ok() {
                    fresh
                } else {
                    // Another instance may have created it first; use theirs.
                    Zeroizing::new(
                        get_generic_password(service, account)
                            .map_err(|_| NativeError::KeyStorageUnavailable)?,
                    )
                }
            }
            Err(_) => return Err(NativeError::KeyStorageUnavailable),
        };
        let unbound = UnboundKey::new(&AES_256_GCM, &bytes)
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        Ok(LessSafeKey::new(unbound))
    }

    pub fn seal(service: &str, account: &str, value: &[u8]) -> Result<Vec<u8>, NativeError> {
        let key = wrapping_key(service, account, true)?;
        let mut nonce = [0u8; NONCE_LEN];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        let mut sealed = value.to_vec();
        key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(AAD), &mut sealed)
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        let mut output = Vec::with_capacity(1 + NONCE_LEN + sealed.len());
        output.push(FORMAT);
        output.extend_from_slice(&nonce);
        output.extend_from_slice(&sealed);
        Ok(output)
    }

    pub fn open(service: &str, account: &str, value: &[u8]) -> Result<Vec<u8>, NativeError> {
        if value.len() < 1 + NONCE_LEN + TAG_LEN || value[0] != FORMAT {
            return Err(NativeError::KeyStorageUnavailable);
        }
        let key = wrapping_key(service, account, false)?;
        let nonce = Nonce::try_assume_unique_for_key(&value[1..1 + NONCE_LEN])
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        let mut buffer = Zeroizing::new(value[1 + NONCE_LEN..].to_vec());
        let plain = key
            .open_in_place(nonce, Aad::from(AAD), buffer.as_mut_slice())
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        Ok(plain.to_vec())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use security_framework::passwords::delete_generic_password;

        #[test]
        fn sealed_data_round_trips_and_rejects_tampering() {
            let account = format!("test-{}", uuid::Uuid::new_v4());
            let sealed = seal(SERVICE, &account, b"private key bytes").expect("seal");
            assert_ne!(&sealed[1 + NONCE_LEN..], b"private key bytes");
            assert_eq!(open(SERVICE, &account, &sealed).expect("open"), b"private key bytes");

            let mut tampered = sealed.clone();
            *tampered.last_mut().expect("tag byte") ^= 1;
            assert!(open(SERVICE, &account, &tampered).is_err());

            delete_generic_password(SERVICE, &account).expect("cleanup");
            assert!(open(SERVICE, &account, &sealed).is_err());
        }
    }
}

/// Linux works like macOS: files on disk hold data sealed with one random
/// AES-256-GCM key, laid out as `source || nonce || ciphertext+tag`. The key
/// lives in the desktop keyring (GNOME Keyring, KWallet), reached through
/// libsecret's `secret-tool`.
///
/// Not every desktop has a keyring, and the app has to start without one. Then
/// the key goes to a file only this user can read, which protects a copied
/// `device-key-v1.json` but not a copy of the whole data folder. The first
/// byte records where the key is, so sealed data never looks in the wrong place.
#[cfg(target_os = "linux")]
mod keyring {
    use crate::error::NativeError;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
    use ring::rand::{SecureRandom, SystemRandom};
    use std::ffi::OsString;
    use std::fs;
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::PathBuf;
    use std::process::{Command, Output, Stdio};
    use zeroize::Zeroizing;

    const SERVICE: &str = "app.secondbrain.workspace";
    const ACCOUNT: &str = "local-key-wrap-v1";
    const KEY_FILE: &str = "local-key-wrap-v1.key";
    const IN_KEYRING: u8 = 1;
    const IN_FILE: u8 = 2;
    const AAD: &[u8] = b"aizbrain-key-wrap-v1";
    const KEY_LEN: usize = 32;
    const TAG_LEN: usize = 16;

    type Key = Zeroizing<Vec<u8>>;

    enum Lookup {
        Found(Key),
        Missing,
        /// No `secret-tool`, no keyring service, or the user kept it locked.
        Unavailable,
    }

    pub struct KeySource {
        /// The `secret-tool` program and any leading arguments.
        tool: Vec<OsString>,
        account: String,
        key_file: PathBuf,
    }

    impl KeySource {
        pub fn system() -> Result<Self, NativeError> {
            // The same folder as Tauri's `app_data_dir`.
            let data = std::env::var_os("XDG_DATA_HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
                .ok_or(NativeError::KeyStorageUnavailable)?;
            Ok(Self {
                tool: vec!["secret-tool".into()],
                account: ACCOUNT.to_owned(),
                key_file: data.join(SERVICE).join(KEY_FILE),
            })
        }

        fn run(&self, action: &[&str], input: Option<&[u8]>) -> Option<Output> {
            let (program, leading) = self.tool.split_first()?;
            let mut child = Command::new(program)
                .args(leading)
                .args(action)
                .args(["service", SERVICE, "account", &self.account])
                // An AppImage points these at its own libraries, not the system's.
                .env_remove("LD_LIBRARY_PATH")
                .env_remove("LD_PRELOAD")
                .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .ok()?;
            if let (Some(mut stdin), Some(input)) = (child.stdin.take(), input) {
                // A tool that quit early is reported by its exit status.
                let _ = stdin.write_all(input);
            }
            child.wait_with_output().ok()
        }

        fn lookup(&self) -> Lookup {
            let Some(output) = self.run(&["lookup"], None) else { return Lookup::Unavailable };
            let stdout = Zeroizing::new(output.stdout);
            if !output.status.success() {
                // `secret-tool` exits 1 for both; only a real failure is explained.
                return if output.stderr.is_empty() { Lookup::Missing } else { Lookup::Unavailable };
            }
            let text = std::str::from_utf8(&stdout).unwrap_or_default().trim();
            match URL_SAFE_NO_PAD.decode(text).map(Zeroizing::new) {
                Ok(key) if key.len() == KEY_LEN => Lookup::Found(key),
                _ => Lookup::Unavailable,
            }
        }

        /// The key in the keyring, created on first use. `None` when there is
        /// no working keyring.
        fn keyring_key(&self) -> Result<Option<Key>, NativeError> {
            match self.lookup() {
                Lookup::Found(key) => return Ok(Some(key)),
                Lookup::Unavailable => return Ok(None),
                Lookup::Missing => {}
            }
            let secret = Zeroizing::new(URL_SAFE_NO_PAD.encode(new_key()?.as_slice()));
            self.run(&["store", "--label=aizbrain"], Some(secret.as_bytes()));
            // Only a key that can be read back may seal anything.
            Ok(match self.lookup() {
                Lookup::Found(key) => Some(key),
                _ => None,
            })
        }

        fn read_file_key(&self) -> Result<Option<Key>, NativeError> {
            match fs::read(&self.key_file).map(Zeroizing::new) {
                Ok(key) if key.len() == KEY_LEN => Ok(Some(key)),
                Ok(_) => Err(NativeError::KeyStorageUnavailable),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(_) => Err(NativeError::KeyStorageUnavailable),
            }
        }

        fn file_key(&self) -> Result<Key, NativeError> {
            if let Some(key) = self.read_file_key()? {
                return Ok(key);
            }
            if let Some(parent) = self.key_file.parent() {
                fs::create_dir_all(parent)?;
            }
            let key = new_key()?;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&self.key_file)?;
            file.write_all(&key)?;
            file.sync_all()?;
            Ok(key)
        }

        pub fn seal(&self, value: &[u8]) -> Result<Vec<u8>, NativeError> {
            let (source, key) = match self.keyring_key()? {
                Some(key) => (IN_KEYRING, key),
                None => (IN_FILE, self.file_key()?),
            };
            let mut nonce = [0u8; NONCE_LEN];
            SystemRandom::new()
                .fill(&mut nonce)
                .map_err(|_| NativeError::KeyStorageUnavailable)?;
            let mut sealed = value.to_vec();
            cipher(&key)?
                .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(AAD), &mut sealed)
                .map_err(|_| NativeError::KeyStorageUnavailable)?;
            let mut output = Vec::with_capacity(1 + NONCE_LEN + sealed.len());
            output.push(source);
            output.extend_from_slice(&nonce);
            output.extend_from_slice(&sealed);
            Ok(output)
        }

        pub fn open(&self, value: &[u8]) -> Result<Vec<u8>, NativeError> {
            if value.len() < 1 + NONCE_LEN + TAG_LEN {
                return Err(NativeError::KeyStorageUnavailable);
            }
            let key = match value[0] {
                IN_KEYRING => match self.lookup() {
                    Lookup::Found(key) => key,
                    _ => return Err(NativeError::KeyStorageUnavailable),
                },
                IN_FILE => self.read_file_key()?.ok_or(NativeError::KeyStorageUnavailable)?,
                _ => return Err(NativeError::KeyStorageUnavailable),
            };
            let nonce = Nonce::try_assume_unique_for_key(&value[1..1 + NONCE_LEN])
                .map_err(|_| NativeError::KeyStorageUnavailable)?;
            let mut buffer = Zeroizing::new(value[1 + NONCE_LEN..].to_vec());
            let plain = cipher(&key)?
                .open_in_place(nonce, Aad::from(AAD), buffer.as_mut_slice())
                .map_err(|_| NativeError::KeyStorageUnavailable)?;
            Ok(plain.to_vec())
        }
    }

    fn new_key() -> Result<Key, NativeError> {
        let mut key = Zeroizing::new(vec![0u8; KEY_LEN]);
        SystemRandom::new()
            .fill(&mut key)
            .map_err(|_| NativeError::KeyStorageUnavailable)?;
        Ok(key)
    }

    fn cipher(key: &[u8]) -> Result<LessSafeKey, NativeError> {
        UnboundKey::new(&AES_256_GCM, key)
            .map(LessSafeKey::new)
            .map_err(|_| NativeError::KeyStorageUnavailable)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::unix::fs::PermissionsExt;
        use std::path::Path;

        const SECRET: &[u8] = b"private key bytes";

        fn source(directory: &Path, tool: Vec<OsString>) -> KeySource {
            KeySource {
                tool,
                account: "test".to_owned(),
                key_file: directory.join("data").join(KEY_FILE),
            }
        }

        /// A stand-in for `secret-tool` that keeps its one secret in `directory/ring`.
        fn fake_tool(directory: &Path, script: &str) -> Vec<OsString> {
            let path = directory.join("secret-tool.sh");
            fs::write(&path, format!("ring='{}'\n{script}", directory.join("ring").display())).unwrap();
            vec!["sh".into(), path.into()]
        }

        const WORKING: &str = "case $1 in store) cat > \"$ring\";; lookup) [ -f \"$ring\" ] && cat \"$ring\";; esac\n";

        #[test]
        fn the_keyring_holds_the_key_and_no_key_file_is_written() {
            let dir = tempfile::tempdir().unwrap();
            let keys = source(dir.path(), fake_tool(dir.path(), WORKING));
            let sealed = keys.seal(SECRET).unwrap();
            assert_eq!(sealed[0], IN_KEYRING);
            assert!(!sealed.windows(SECRET.len()).any(|part| part == SECRET));
            assert_eq!(keys.open(&sealed).unwrap(), SECRET);
            assert_eq!(keys.open(&keys.seal(b"again").unwrap()).unwrap(), b"again", "the key is reused");
            assert!(!keys.key_file.exists());

            let mut tampered = sealed.clone();
            *tampered.last_mut().unwrap() ^= 1;
            assert!(keys.open(&tampered).is_err());
            assert!(keys.open(&sealed[..8]).is_err());
            fs::remove_file(dir.path().join("ring")).unwrap();
            assert!(keys.open(&sealed).is_err(), "opening never makes a new key");
        }

        #[test]
        fn without_a_keyring_the_key_goes_to_a_private_file() {
            let dir = tempfile::tempdir().unwrap();
            for (index, tool) in [
                vec!["aizbrain-no-such-program".into()],
                fake_tool(dir.path(), "echo 'Cannot autolaunch D-Bus' >&2; exit 1\n"),
                // Nothing stored yet, and storing fails.
                fake_tool(dir.path(), "[ $1 = store ] && echo locked >&2; exit 1\n"),
            ]
            .into_iter()
            .enumerate()
            {
                let keys = source(&dir.path().join(index.to_string()), tool);
                let sealed = keys.seal(SECRET).unwrap();
                assert_eq!(sealed[0], IN_FILE);
                assert_eq!(keys.open(&sealed).unwrap(), SECRET);
                assert_eq!(fs::metadata(&keys.key_file).unwrap().permissions().mode() & 0o777, 0o600);
            }
        }

        #[test]
        fn data_sealed_with_the_file_key_still_opens_once_there_is_a_keyring() {
            let dir = tempfile::tempdir().unwrap();
            let sealed = source(dir.path(), vec!["aizbrain-no-such-program".into()]).seal(SECRET).unwrap();
            let keys = source(dir.path(), fake_tool(dir.path(), WORKING));
            assert_eq!(keys.open(&sealed).unwrap(), SECRET);
            assert_eq!(keys.seal(SECRET).unwrap()[0], IN_KEYRING);
        }

        /// Needs `secret-tool` and an unlocked keyring; `.github/workflows/linux.yml` runs it.
        #[test]
        #[ignore = "needs a desktop keyring"]
        fn the_real_keyring_round_trips() {
            let dir = tempfile::tempdir().unwrap();
            let mut keys = source(dir.path(), vec!["secret-tool".into()]);
            keys.account = format!("test-{}", uuid::Uuid::new_v4());
            let sealed = keys.seal(SECRET).unwrap();
            assert_eq!(sealed[0], IN_KEYRING);
            assert_eq!(keys.open(&sealed).unwrap(), SECRET);
            keys.run(&["clear"], None).unwrap();
            assert!(keys.open(&sealed).is_err());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_completion_replaces_only_the_device_id() {
        let directory = std::env::temp_dir().join(format!("publisher-key-test-{}", Uuid::new_v4()));
        let mut store = KeyStore::create_for_test(&directory).expect("test key");
        let before = store.public_identity();
        let assigned = "11111111-1111-4111-8111-111111111111";

        store.set_device_id(assigned).expect("pairing completion");

        let after = store.public_identity();
        assert_eq!(after.device_id, assigned);
        assert_eq!(after.public_key_base64_url, before.public_key_base64_url);
        assert_eq!(after.fingerprint, before.fingerprint);
    }
}
