//! The NSE scripts of the installed Nmap: read from its `scripts/` folder (`script.db`, else the
//! `.nse` files themselves), never from a fixed list. Free of Tauri.
//!
//! A script is only ever named, never given as a path: `source` takes a name of the catalog and
//! reads `<scripts>/<name>.nse` only if it lies inside the folder.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::scanner::{NseCatalog, NseScript};
use crate::services::nse::INTRUSIVE_CATEGORIES;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

/// The head of a script read for its description.
const HEAD_BYTES: u64 = 16 * 1024;
/// A script source shown at most.
pub const MAX_SOURCE_BYTES: u64 = 1024 * 1024;

/// Folders that may hold Nmap's data (`scripts/`), for an Nmap executable at `nmap`.
pub fn data_dir_candidates(nmap: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(nmap) = nmap {
        // Homebrew links bin/nmap into the Cellar: the share folder lies next to the real file
        let real = std::fs::canonicalize(nmap).unwrap_or_else(|_| nmap.to_path_buf());
        for exe in [real.as_path(), nmap] {
            if let Some(bin) = exe.parent() {
                dirs.push(bin.to_path_buf()); // Windows: C:\Program Files (x86)\Nmap\scripts
                if let Some(prefix) = bin.parent() {
                    dirs.push(prefix.join("share").join("nmap"));
                }
            }
        }
    }
    for d in [
        "/opt/homebrew/share/nmap",
        "/usr/local/share/nmap",
        "/usr/share/nmap",
        "/opt/local/share/nmap",
    ] {
        dirs.push(PathBuf::from(d));
    }
    dirs.dedup();
    dirs
}

/// The first `scripts` folder among the candidates.
pub fn find_scripts_dir(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates
        .iter()
        .map(|d| d.join("scripts"))
        .find(|d| d.is_dir())
}

/// `Entry { filename = "http-title.nse", categories = { "default", "discovery", "safe", } }`
pub fn parse_script_db(text: &str) -> BTreeMap<String, Vec<String>> {
    let mut out = BTreeMap::new();
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with("Entry") {
            continue;
        }
        let Some(name) = line
            .split("filename")
            .nth(1)
            .and_then(|rest| rest.split('"').nth(1))
            .and_then(|file| file.strip_suffix(".nse"))
        else {
            continue;
        };
        if !is_script_name(name) {
            continue;
        }
        let categories = line
            .split("categories")
            .nth(1)
            .and_then(|rest| rest.split_once('{'))
            .and_then(|(_, rest)| rest.split_once('}'))
            .map(|(inside, _)| quoted(inside))
            .unwrap_or_default();
        out.insert(name.to_owned(), categories);
    }
    out
}

fn quoted(text: &str) -> Vec<String> {
    text.split('"')
        .skip(1)
        .step_by(2)
        .map(str::to_owned)
        .filter(|c| {
            c.chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
        })
        .collect()
}

/// A plain script name: lower case letters, digits, `-`, `_`, `.`; no path.
pub fn is_script_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_' | '.'))
        && !name.contains("..")
        && !name.starts_with('.')
}

/// `categories = {"default", "discovery", "safe"}` in the source of a script.
fn categories_in_source(head: &str) -> Vec<String> {
    head.lines()
        .find(|l| l.trim_start().starts_with("categories"))
        .and_then(|l| l.split_once('{'))
        .and_then(|(_, rest)| rest.split_once('}'))
        .map(|(inside, _)| quoted(inside))
        .unwrap_or_default()
}

/// The first paragraph of `description = [[ … ]]`.
pub fn description_in_source(head: &str) -> Option<String> {
    let start = head.find("description")?;
    let rest = &head[start..];
    let open = rest.find("[[")?;
    let body = &rest[open + 2..];
    let end = body.find("]]").unwrap_or(body.len());
    let text = body[..end].trim();
    let paragraph = text
        .split("\n\n")
        .next()?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    (!paragraph.is_empty()).then(|| paragraph.chars().take(400).collect())
}

fn read_head(path: &Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(HEAD_BYTES).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Reads the catalog of a `scripts` folder.
pub fn read_catalog(dir: &Path) -> NseCatalog {
    let from_db = std::fs::read_to_string(dir.join("script.db"))
        .map(|t| parse_script_db(&t))
        .unwrap_or_default();
    let mut entries = from_db;
    if entries.is_empty() {
        // no script.db: every .nse file, categories from its source
        if let Ok(read) = std::fs::read_dir(dir) {
            for item in read.flatten() {
                let path = item.path();
                let Some(name) = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .and_then(|n| n.strip_suffix(".nse"))
                else {
                    continue;
                };
                if is_script_name(name) {
                    let categories = read_head(&path)
                        .map(|h| categories_in_source(&h))
                        .unwrap_or_default();
                    entries.insert(name.to_owned(), categories);
                }
            }
        }
    }
    let scripts = entries
        .into_iter()
        .map(|(name, categories)| {
            let description =
                read_head(&dir.join(format!("{name}.nse"))).and_then(|h| description_in_source(&h));
            NseScript {
                name,
                categories,
                description,
            }
        })
        .collect();
    NseCatalog {
        scripts_dir: Some(dir.display().to_string()),
        scripts,
    }
}

/// Whether a script name or category may disturb the target.
pub fn intrusive(catalog: &NseCatalog, name: &str) -> bool {
    if INTRUSIVE_CATEGORIES.contains(&name) {
        return true;
    }
    catalog
        .scripts
        .iter()
        .find(|s| s.name == name)
        .is_some_and(|s| {
            s.categories
                .iter()
                .any(|c| INTRUSIVE_CATEGORIES.contains(&c.as_str()))
        })
}

/// All categories of the catalog.
pub fn categories(catalog: &NseCatalog) -> Vec<String> {
    let mut all: Vec<String> = catalog
        .scripts
        .iter()
        .flat_map(|s| s.categories.iter().cloned())
        .collect();
    all.sort();
    all.dedup();
    all
}

/// Checks that a name is a script of the catalog or one of its categories (`all` is not allowed:
/// it would run every exploit and DoS script).
pub fn check_known(catalog: &NseCatalog, name: &str) -> AppResult<()> {
    let known = catalog.scripts.iter().any(|s| s.name == name)
        || categories(catalog).iter().any(|c| c == name);
    if known && name != "all" {
        Ok(())
    } else {
        Err(AppError::invalid(format!(
            "unbekanntes NSE-Skript oder Kategorie: {name}"
        )))
    }
}

/// The source of a script of the catalog, read only inside `dir`.
pub fn source(catalog: &NseCatalog, dir: &Path, name: &str) -> AppResult<String> {
    if !is_script_name(name) || !catalog.scripts.iter().any(|s| s.name == name) {
        return Err(AppError::new(
            ErrorCode::NotFound,
            format!("kein Skript des Katalogs: {name}"),
        ));
    }
    let root = std::fs::canonicalize(dir).map_err(|e| AppError::from_io(&e, dir))?;
    let path = root.join(format!("{name}.nse"));
    let real = std::fs::canonicalize(&path).map_err(|e| AppError::from_io(&e, &path))?;
    if !real.starts_with(&root) {
        return Err(AppError::invalid("das Skript liegt nicht im Skriptordner").with_path(&real));
    }
    let file = std::fs::File::open(&real).map_err(|e| AppError::from_io(&e, &real))?;
    let mut bytes = Vec::new();
    file.take(MAX_SOURCE_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|e| AppError::from_io(&e, &real))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DB: &str = "Entry { filename = \"http-title.nse\", categories = { \"default\", \"discovery\", \"safe\", } }\r\n\
        Entry { filename = \"smb-vuln-ms17-010.nse\", categories = { \"dangerous\", \"exploit\", \"vuln\", } }\n\
        garbage line\n\
        Entry { filename = \"../evil.nse\", categories = { \"safe\", } }\n\
        Entry { filename = \"x.lua\", categories = { \"safe\", } }\n";

    #[test]
    fn parses_script_db_with_crlf_and_skips_bad_entries() {
        let db = parse_script_db(DB);
        assert_eq!(db.len(), 2);
        assert_eq!(db["http-title"], ["default", "discovery", "safe"]);
        assert_eq!(db["smb-vuln-ms17-010"], ["dangerous", "exploit", "vuln"]);
    }

    #[test]
    fn script_names_are_never_paths() {
        assert!(is_script_name("http-title"));
        assert!(is_script_name("ssl-enum-ciphers"));
        for bad in [
            "../x",
            "/tmp/evil",
            "a/b",
            "A",
            "x y",
            "",
            ".hidden",
            "x..y",
            "c:\\x",
        ] {
            assert!(!is_script_name(bad), "{bad}");
        }
    }

    #[test]
    fn reads_the_description_of_a_script() {
        let head = "local x\ndescription = [[\nShows the title of the default page\nof a web server.\n\nMore.\n]]\n---\ncategories = {\"default\", \"safe\"}\n";
        assert_eq!(
            description_in_source(head).as_deref(),
            Some("Shows the title of the default page of a web server.")
        );
        assert_eq!(categories_in_source(head), ["default", "safe"]);
    }

    fn folder(with_db: bool) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let scripts = dir.path().join("scripts");
        std::fs::create_dir(&scripts).unwrap();
        std::fs::write(
            scripts.join("http-title.nse"),
            "description = [[\nShows the title.\n]]\ncategories = {\"default\", \"safe\"}\n",
        )
        .unwrap();
        std::fs::write(
            scripts.join("ftp-brute.nse"),
            "description = [[Tries passwords.]]\ncategories = {\"brute\", \"intrusive\"}\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("secret.nse"), "outside").unwrap();
        if with_db {
            std::fs::write(
                scripts.join("script.db"),
                "Entry { filename = \"http-title.nse\", categories = { \"default\", \"safe\", } }\n\
                 Entry { filename = \"ftp-brute.nse\", categories = { \"brute\", \"intrusive\", } }\n",
            )
            .unwrap();
        }
        dir
    }

    #[test]
    fn reads_a_catalog_with_and_without_script_db() {
        for with_db in [true, false] {
            let dir = folder(with_db);
            let scripts = find_scripts_dir(&[dir.path().to_path_buf()]).unwrap();
            let catalog = read_catalog(&scripts);
            let names: Vec<_> = catalog.scripts.iter().map(|s| s.name.as_str()).collect();
            assert_eq!(names, ["ftp-brute", "http-title"]);
            assert_eq!(
                catalog.scripts[1].description.as_deref(),
                Some("Shows the title.")
            );
            assert!(intrusive(&catalog, "ftp-brute"));
            assert!(intrusive(&catalog, "vuln"));
            assert!(!intrusive(&catalog, "http-title"));
            assert!(check_known(&catalog, "safe").is_ok());
            assert!(check_known(&catalog, "http-title").is_ok());
            assert!(check_known(&catalog, "all").is_err());
            assert!(check_known(&catalog, "nope").is_err());
        }
    }

    #[test]
    fn source_stays_inside_the_scripts_folder() {
        let dir = folder(true);
        let scripts = dir.path().join("scripts");
        let catalog = read_catalog(&scripts);
        assert!(source(&catalog, &scripts, "http-title")
            .unwrap()
            .contains("Shows the title"));
        assert_eq!(
            source(&catalog, &scripts, "../secret").unwrap_err().code,
            ErrorCode::NotFound
        );
        assert!(source(&catalog, &scripts, "unknown").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_folder_is_refused() {
        let dir = folder(true);
        let scripts = dir.path().join("scripts");
        std::fs::remove_file(scripts.join("http-title.nse")).unwrap();
        std::os::unix::fs::symlink(
            dir.path().join("secret.nse"),
            scripts.join("http-title.nse"),
        )
        .unwrap();
        let catalog = read_catalog(&scripts);
        assert_eq!(
            source(&catalog, &scripts, "http-title").unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn finds_homebrew_style_data_folders() {
        let dirs = data_dir_candidates(Some(Path::new("/opt/homebrew/Cellar/nmap/7.98/bin/nmap")));
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/Cellar/nmap/7.98/share/nmap")));
        assert!(dirs.contains(&PathBuf::from("/usr/share/nmap")));
    }

    /// The catalog of the installed Nmap: `cargo test -- --ignored real_catalog`.
    #[test]
    #[ignore]
    fn real_catalog() {
        let dirs = crate::services::tool_service::search_dirs(std::env::var_os("PATH").as_deref());
        let nmap = crate::services::tool_service::find_executable(
            crate::services::tool_service::tool_def(crate::models::ToolId::Nmap),
            &dirs,
        );
        let dir = find_scripts_dir(&data_dir_candidates(nmap.as_deref())).expect("scripts dir");
        let catalog = read_catalog(&dir);
        println!("{} scripts in {}", catalog.scripts.len(), dir.display());
        let title = catalog
            .scripts
            .iter()
            .find(|s| s.name == "http-title")
            .unwrap();
        println!("{title:?}");
        assert!(catalog.scripts.len() > 500);
        assert!(intrusive(&catalog, "smb-vuln-ms17-010"));
        assert!(source(&catalog, &dir, "http-title")
            .unwrap()
            .contains("description"));
    }
}
