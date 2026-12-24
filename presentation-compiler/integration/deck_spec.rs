// Reference contract for a future Tauri adapter. Not included in the desktop crate.
// The compiler itself is the TypeScript package in this directory.

#[derive(Debug, Clone, serde::Deserialize)]
pub struct DeckSpec {
    pub schema_version: String,
    pub title: String,
    pub aspect_ratio: Option<String>,
    pub theme: Option<String>,
    pub slides: Vec<serde_json::Value>,
}
