/** True in the macOS app, where the window draws an overlay title bar and vibrancy. */
export const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);

/** Running inside the Tauri shell rather than a plain browser tab. */
export const IS_DESKTOP = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The title bar is drawn by the page only in the macOS desktop app. */
export const OVERLAY_TITLEBAR = IS_MAC && IS_DESKTOP;

/** The page draws the whole title bar, window buttons included (no native frame): Linux and Windows. */
export const CUSTOM_CHROME = IS_DESKTOP && !IS_MAC;
