package com.txhy.meeting.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

@Component
public class InternalTokenFilter extends OncePerRequestFilter {
    private final String expected;

    public InternalTokenFilter(@Value("${flow.internal-token}") String expected) {
        this.expected = expected;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !request.getRequestURI().startsWith("/internal/");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        String got = request.getHeader("X-Flow-Internal");
        byte[] a = got == null ? new byte[0] : got.getBytes(StandardCharsets.UTF_8);
        byte[] b = expected == null ? new byte[0] : expected.getBytes(StandardCharsets.UTF_8);
        if (expected == null || expected.isBlank() || !MessageDigest.isEqual(a, b)) {
            response.setStatus(401);
            response.setContentType("application/json");
            response.getWriter().write("{\"code\":401,\"message\":\"unauthorized\",\"data\":null}");
            return;
        }
        filterChain.doFilter(request, response);
    }
}
