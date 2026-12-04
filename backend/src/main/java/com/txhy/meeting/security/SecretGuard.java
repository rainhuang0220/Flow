package com.txhy.meeting.security;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

@Component
@Profile("!test")
public class SecretGuard {
    public SecretGuard(@Value("${jwt.secret}") String jwt,
                       @Value("${flow.admission-secret}") String admission,
                       @Value("${flow.internal-token}") String internal) {
        require("JWT_SECRET", jwt, 32);
        require("FLOW_ADMISSION_SECRET", admission, 32);
        require("FLOW_INTERNAL_TOKEN", internal, 16);
        if (jwt.contains("change-in-production") || jwt.contains("txhy-meeting-secret")) {
            throw new IllegalStateException("JWT_SECRET is a known placeholder");
        }
    }

    private static void require(String name, String value, int min) {
        if (value == null || value.length() < min) {
            throw new IllegalStateException(name + " must be set and at least " + min + " characters");
        }
    }
}
