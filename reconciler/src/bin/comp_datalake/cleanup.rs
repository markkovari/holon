use std::path::PathBuf;

pub fn snapshot_dir() -> PathBuf {
    std::env::var("DATALAKE_SNAPSHOT_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp/holon-datalake-snapshots"))
}

pub fn active_app_slugs_from_disk() -> Vec<String> {
    let mut slugs = Vec::new();
    let Ok(entries) = std::fs::read_dir("apps") else { return slugs };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("toml") {
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                slugs.push(stem.to_string());
            }
        }
    }
    slugs
}
