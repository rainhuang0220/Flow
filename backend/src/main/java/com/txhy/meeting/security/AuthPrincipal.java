package com.txhy.meeting.security;

public record AuthPrincipal(Long userId, String username, String role, long expiresAt) {
    public boolean admin() {
        return "ADMIN".equals(role);
    }
}
