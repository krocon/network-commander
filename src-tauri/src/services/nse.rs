//! NSE (Nmap Scripting Engine): which script names and categories may disturb a network.

/// Categories whose scripts may disturb, crash or lock out the scanned systems.
pub const INTRUSIVE_CATEGORIES: &[&str] = &[
    "intrusive",
    "vuln",
    "exploit",
    "brute",
    "dos",
    "malware",
    "fuzzer",
];

/// A script name or category that counts as intrusive.
pub fn is_intrusive(name: &str) -> bool {
    INTRUSIVE_CATEGORIES.contains(&name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn categories_of_attacks_are_intrusive() {
        assert!(is_intrusive("vuln"));
        assert!(is_intrusive("brute"));
        assert!(!is_intrusive("default"));
        assert!(!is_intrusive("ssl-cert"));
    }
}
