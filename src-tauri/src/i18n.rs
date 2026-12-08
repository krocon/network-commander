//! The language of the messages the backend writes (errors, hints, labels, native menu):
//! German, English, French, Spanish, Polish or Russian, set by the frontend (`set_language`)
//! from the setting or the language of the operating system.

use std::sync::atomic::{AtomicU8, Ordering};

/// Supported UI & backend locales.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Locale {
    De = 0,
    En = 1,
    Fr = 2,
    Es = 3,
    Pl = 4,
    Ru = 5,
}

impl Locale {
    /// Recognises `de`, `en`, `fr`, `es`, `pl`, `ru` (and regional/POSIX tags such as `fr-FR`,
    /// `es_MX`, `pl_PL.UTF-8`); anything else falls back to English.
    pub fn from_tag(tag: &str) -> Self {
        let base = tag
            .trim()
            .split(['-', '_', '.', '@'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        match base.as_str() {
            "de" => Self::De,
            "en" => Self::En,
            "fr" => Self::Fr,
            "es" => Self::Es,
            "pl" => Self::Pl,
            "ru" => Self::Ru,
            _ => Self::En,
        }
    }

    fn from_u8(value: u8) -> Self {
        match value {
            0 => Self::De,
            1 => Self::En,
            2 => Self::Fr,
            3 => Self::Es,
            4 => Self::Pl,
            5 => Self::Ru,
            _ => Self::En,
        }
    }
}

static CURRENT: AtomicU8 = AtomicU8::new(Locale::De as u8);

/// Sets the backend language (`de`, `en`, `fr`, `es`, `pl`, `ru`, regional tags, or `"system"`).
pub fn set_language(tag: &str) {
    let locale = if tag.trim().eq_ignore_ascii_case("system") {
        system_locale()
            .as_deref()
            .map(Locale::from_tag)
            .unwrap_or(Locale::En)
    } else {
        Locale::from_tag(tag)
    };
    CURRENT.store(locale as u8, Ordering::Relaxed);
}

/// The currently active backend locale.
pub fn current() -> Locale {
    Locale::from_u8(CURRENT.load(Ordering::Relaxed))
}

/// The language tag of the system (`en-US`, `de-DE`), if it has one.
pub fn system_locale() -> Option<String> {
    sys_locale::get_locale()
}

/// `tr!(de: "…", en: "…", fr: "…", es: "…", pl: "…", ru: "…")`:
/// formats the message in the active language like `format!`.
#[macro_export]
macro_rules! tr {
    (
        de: $de:literal,
        en: $en:literal,
        fr: $fr:literal,
        es: $es:literal,
        pl: $pl:literal,
        ru: $ru:literal $(,)?
    ) => {
        match $crate::i18n::current() {
            $crate::i18n::Locale::De => format!($de),
            $crate::i18n::Locale::En => format!($en),
            $crate::i18n::Locale::Fr => format!($fr),
            $crate::i18n::Locale::Es => format!($es),
            $crate::i18n::Locale::Pl => format!($pl),
            $crate::i18n::Locale::Ru => format!($ru),
        }
    };
}

#[cfg(test)]
mod tests {
    use super::Locale;

    #[test]
    fn recognises_all_six_language_prefixes_and_falls_back_to_english() {
        for tag in ["de", "DE", "de-DE", "de_AT", " de-CH.UTF-8 "] {
            assert_eq!(Locale::from_tag(tag), Locale::De, "{tag}");
        }
        for tag in ["en", "EN", "en-US", "en_GB", " en-DE "] {
            assert_eq!(Locale::from_tag(tag), Locale::En, "{tag}");
        }
        for tag in ["fr", "FR", "fr-FR", "fr_CA"] {
            assert_eq!(Locale::from_tag(tag), Locale::Fr, "{tag}");
        }
        for tag in ["es", "ES", "es-ES", "es_MX", "es-419"] {
            assert_eq!(Locale::from_tag(tag), Locale::Es, "{tag}");
        }
        for tag in ["pl", "PL", "pl-PL", "pl_PL"] {
            assert_eq!(Locale::from_tag(tag), Locale::Pl, "{tag}");
        }
        for tag in ["ru", "RU", "ru-RU", "ru_RU"] {
            assert_eq!(Locale::from_tag(tag), Locale::Ru, "{tag}");
        }
        for tag in ["ja", "ja-JP", "zh-CN", "", "eng", "french", "dex"] {
            assert_eq!(Locale::from_tag(tag), Locale::En, "{tag}");
        }
    }

    #[test]
    fn roundtrips_locale_discriminants() {
        for locale in [
            Locale::De,
            Locale::En,
            Locale::Fr,
            Locale::Es,
            Locale::Pl,
            Locale::Ru,
        ] {
            assert_eq!(Locale::from_u8(locale as u8), locale);
        }
        assert_eq!(Locale::from_u8(99), Locale::En);
    }
}
