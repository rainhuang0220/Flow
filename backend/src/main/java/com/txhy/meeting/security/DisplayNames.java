package com.txhy.meeting.security;

/**
 * Nickname length is Unicode code points, the same rule as Go's rune count.
 * A Chinese character is one code point and three UTF-8 bytes. Byte length
 * would reject a name that registration has already stored.
 */
public final class DisplayNames {
    public static final int MAX_CODE_POINTS = 100;

    private DisplayNames() {
    }

    public static boolean fits(String name) {
        return name != null && !name.isBlank() && name.codePointCount(0, name.length()) <= MAX_CODE_POINTS;
    }
}
