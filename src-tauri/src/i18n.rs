//! The language of the messages the backend writes (errors, hints, labels): German or English,
//! set by the frontend (`set_language`) from the setting or the language of the system.

use std::sync::atomic::{AtomicBool, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);

/// `en`, `en-US`, `en_GB` … are English; everything else is German.
pub fn is_english(tag: &str) -> bool {
    let tag = tag.trim().to_ascii_lowercase();
    tag == "en" || tag.starts_with("en-") || tag.starts_with("en_")
}

pub fn set_language(tag: &str) {
    ENGLISH.store(is_english(tag), Ordering::Relaxed);
}

pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

/// The language tag of the system (`en-US`, `de-DE`), if it has one.
pub fn system_locale() -> Option<String> {
    sys_locale::get_locale()
}

/// `tr!("de {x}", "en {x}")`: the message in the language set, formatted like `format!`.
#[macro_export]
macro_rules! tr {
    ($de:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::i18n::english() {
            format!($en $(, $arg)*)
        } else {
            format!($de $(, $arg)*)
        }
    };
}

#[cfg(test)]
mod tests {
    use super::is_english;

    #[test]
    fn english_tags_are_english() {
        for tag in ["en", "EN", "en-US", "en_GB", " en-DE "] {
            assert!(is_english(tag), "{tag}");
        }
        for tag in ["de", "de-DE", "fr", "", "eng", "english"] {
            assert!(!is_english(tag), "{tag}");
        }
    }
}
