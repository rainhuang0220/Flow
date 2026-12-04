package com.txhy.meeting.config;

/**
 * CORS is configured on the Spring Security filter chain so credentialed
 * browser calls are limited to an explicit origin list. The previous wildcard
 * filter is intentionally not registered.
 */
public final class CorsConfig {
    private CorsConfig() {
    }
}
