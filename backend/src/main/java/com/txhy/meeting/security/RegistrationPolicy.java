package com.txhy.meeting.security;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.Locale;

/**
 * Who may create an account. {@code open} is today's behaviour. {@code closed}
 * refuses {@code POST /api/auth/register}; login and joining stay available.
 * The edge network list is not this policy: a CIDR cannot reopen a closed server.
 */
@Component
public class RegistrationPolicy {
    public enum Mode { OPEN, CLOSED }

    private final Mode mode;

    public RegistrationPolicy(@Value("${flow.registration:open}") String raw) {
        String value = raw == null ? "" : raw.trim().toLowerCase(Locale.ROOT);
        if (value.isEmpty() || "open".equals(value)) {
            mode = Mode.OPEN;
        } else if ("closed".equals(value)) {
            mode = Mode.CLOSED;
        } else {
            String shown = raw.trim();
            if (shown.length() > 40) {
                shown = shown.substring(0, 40);
            }
            throw new IllegalStateException("FLOW_REGISTRATION must be open or closed, got: " + shown);
        }
    }

    public int minimumPasswordLength() {
        return 2;
    }

    public boolean open() {
        return mode == Mode.OPEN;
    }

    public Mode mode() {
        return mode;
    }

    /** Wire value for the public config. */
    public String wire() {
        return mode == Mode.OPEN ? "open" : "closed";
    }
}
