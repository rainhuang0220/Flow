package com.txhy.meeting.security;

import java.util.regex.Pattern;

/** Redacts credentials before they reach a log line. */
public final class LogSafety {
    private static final Pattern JWT = Pattern.compile("eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+");
    private static final Pattern TICKET = Pattern.compile("v1\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+");
    private static final Pattern BEARER = Pattern.compile("(?i)bearer\\s+[A-Za-z0-9._\\-]+");
    private static final Pattern ASSIGNED = Pattern.compile(
            "(?i)(password|passwd|secret|token|ticket|authorization|jwt|api[_-]?key)\\s*[=:]\\s*\\S+");

    private LogSafety() {
    }

    public static String redact(String raw) {
        if (raw == null || raw.isEmpty()) {
            return "";
        }
        String cleaned = ASSIGNED.matcher(raw).replaceAll("$1=[redacted]");
        cleaned = BEARER.matcher(cleaned).replaceAll("Bearer [redacted]");
        cleaned = JWT.matcher(cleaned).replaceAll("[redacted-jwt]");
        cleaned = TICKET.matcher(cleaned).replaceAll("[redacted-ticket]");
        if (cleaned.length() > 240) {
            cleaned = cleaned.substring(0, 240);
        }
        return cleaned;
    }

    public static String redact(Throwable error) {
        if (error == null) {
            return "";
        }
        String message = error.getMessage();
        if (message == null || message.isBlank()) {
            return error.getClass().getSimpleName();
        }
        return error.getClass().getSimpleName() + ": " + redact(message);
    }
}
