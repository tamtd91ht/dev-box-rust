//! Phím tắt bấm khi con trỏ đang ở TRONG một guest — phím không nổi lên trang
//! chính nên Rust bắt hộ. BẢN SAO của `web/lib/browserKeys.ts · browserKeyOf`
//! và `appShortcutOf` trong electron/main.cjs của v1: sửa một bên phải sửa cả
//! bên kia.

#[derive(Debug, Default, Clone)]
pub struct KeyInput {
    pub key: String,
    pub code: String,
    pub control: bool,
    pub shift: bool,
    pub alt: bool,
    pub meta: bool,
}

/// `KeyboardEvent.code` rỗng khi phím đến không kèm scan code (phím ảo do phần
/// mềm gõ hộ, một số IME/remote desktop) → suy ra từ `key` cho chữ/số.
pub fn code_from_key(key: &str) -> String {
    let mut it = key.chars();
    match (it.next(), it.next()) {
        (Some(c), None) if c.is_ascii_alphabetic() => format!("Key{}", c.to_ascii_uppercase()),
        (Some(c), None) if c.is_ascii_digit() => format!("Digit{c}"),
        _ => String::new(),
    }
}

/// Phím khung app (mọi guest): Ctrl+` · Ctrl+Tab · Ctrl+Shift+U.
pub fn app_shortcut(i: &KeyInput) -> Option<&'static str> {
    if !i.control || i.alt || i.meta {
        return None;
    }
    if !i.shift && i.code == "Backquote" {
        return Some("quickTabs");
    }
    if !i.shift && i.key == "Tab" {
        return Some("prevTab");
    }
    if i.shift && i.code == "KeyU" {
        return Some("ultraView");
    }
    None
}

pub fn browser_key(i: &KeyInput) -> Option<String> {
    let ctrl = i.control || i.meta;
    let (k, c) = (i.key.as_str(), i.code.as_str());
    if !ctrl && !i.alt {
        return match k {
            "F5" => Some(if i.shift { "hardReload" } else { "reload" }),
            "F6" => Some("focusOmni"),
            "F3" => Some(if i.shift { "findPrev" } else { "findNext" }),
            _ => None,
        }
        .map(String::from);
    }
    if i.alt && !ctrl {
        if i.shift {
            return None;
        }
        return match (k, c) {
            ("ArrowLeft", _) => Some("back"),
            ("ArrowRight", _) => Some("forward"),
            (_, "KeyD") => Some("focusOmni"),
            _ => None,
        }
        .map(String::from);
    }
    if i.alt {
        return None;
    }
    if i.shift {
        let r = match c {
            "KeyT" => Some("reopenTab"),
            "KeyR" => Some("hardReload"),
            "KeyA" => Some("tabSearch"),
            "KeyB" => Some("toggleMarks"),
            "KeyG" => Some("findPrev"),
            _ if k == "+" => Some("zoomIn"),
            _ => None,
        };
        return r.map(String::from);
    }
    let r = match c {
        "KeyT" => Some("newTab"),
        "KeyW" => Some("closeTab"),
        "KeyL" => Some("focusOmni"),
        "KeyF" => Some("find"),
        "KeyG" => Some("findNext"),
        "KeyR" => Some("reload"),
        "KeyD" => Some("bookmark"),
        "KeyP" => Some("print"),
        "KeyH" => Some("history"),
        "PageDown" => Some("nextTab"),
        "PageUp" => Some("prevTab"),
        "F5" => Some("hardReload"),
        _ => None,
    };
    if let Some(r) = r {
        return Some(r.into());
    }
    if let Some(d) = c.strip_prefix("Digit") {
        if ("1"..="8").contains(&d) && d.len() == 1 {
            return Some(format!("tab{d}"));
        }
        if d == "9" {
            return Some("lastTab".into());
        }
    }
    if k == "=" || k == "+" || c == "NumpadAdd" {
        return Some("zoomIn".into());
    }
    if k == "-" || c == "NumpadSubtract" {
        return Some("zoomOut".into());
    }
    if k == "0" || c == "Numpad0" {
        return Some("zoomReset".into());
    }
    None
}

/// Phím GIỮ CHẶT (như "reserved" của Chrome): chặn ở tầng native, trang không thấy.
pub fn reserved(action: &str) -> bool {
    matches!(
        action,
        "newTab" | "closeTab" | "reopenTab" | "nextTab" | "prevTab" | "reload" | "hardReload" | "zoomIn" | "zoomOut" | "zoomReset"
    )
}

/// Virtual-key Windows → (key, code) kiểu KeyboardEvent, đủ cho các phím tắt ở trên.
pub fn from_vk(vk: u32, shift: bool) -> (String, String) {
    let ch = |c: u32| char::from_u32(c).unwrap_or('?').to_string();
    match vk {
        0x41..=0x5A => (ch(vk + 32), format!("Key{}", ch(vk))),
        0x30..=0x39 => (ch(vk), format!("Digit{}", ch(vk))),
        0x60..=0x69 => (ch(vk - 0x30), format!("Numpad{}", vk - 0x60)),
        0x70..=0x87 => (format!("F{}", vk - 0x6F), format!("F{}", vk - 0x6F)),
        0x09 => ("Tab".into(), "Tab".into()),
        0x25 => ("ArrowLeft".into(), "ArrowLeft".into()),
        0x27 => ("ArrowRight".into(), "ArrowRight".into()),
        0x21 => ("PageUp".into(), "PageUp".into()),
        0x22 => ("PageDown".into(), "PageDown".into()),
        0xC0 => ((if shift { "~" } else { "`" }).into(), "Backquote".into()),
        0xBB => ((if shift { "+" } else { "=" }).into(), "Equal".into()),
        0xBD => ((if shift { "_" } else { "-" }).into(), "Minus".into()),
        0x6B => ("+".into(), "NumpadAdd".into()),
        0x6D => ("-".into(), "NumpadSubtract".into()),
        _ => (String::new(), String::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn k(vk: u32, ctrl: bool, shift: bool, alt: bool) -> KeyInput {
        let (key, code) = from_vk(vk, shift);
        KeyInput { key, code, control: ctrl, shift, alt, meta: false }
    }

    #[test]
    fn code_fallback() {
        assert_eq!(code_from_key("l"), "KeyL");
        assert_eq!(code_from_key("7"), "Digit7");
        assert_eq!(code_from_key("Control"), "");
        assert_eq!(code_from_key("+"), "");
    }

    #[test]
    fn mapping_matches_v1() {
        assert_eq!(browser_key(&k(0x54, true, false, false)).as_deref(), Some("newTab"));
        assert_eq!(browser_key(&k(0x54, true, true, false)).as_deref(), Some("reopenTab"));
        assert_eq!(browser_key(&k(0x33, true, false, false)).as_deref(), Some("tab3"));
        assert_eq!(browser_key(&k(0x39, true, false, false)).as_deref(), Some("lastTab"));
        assert_eq!(browser_key(&k(0x25, false, false, true)).as_deref(), Some("back"));
        assert_eq!(browser_key(&k(0x74, false, false, false)).as_deref(), Some("reload"));
        assert_eq!(browser_key(&k(0xBB, true, false, false)).as_deref(), Some("zoomIn"));
        assert_eq!(app_shortcut(&k(0xC0, true, false, false)), Some("quickTabs"));
        assert_eq!(app_shortcut(&k(0x55, true, true, false)), Some("ultraView"));
        assert!(reserved("closeTab") && !reserved("find"));
    }
}
