package com.txhy.meeting.security;

import com.txhy.meeting.config.JwtConfig;
import io.jsonwebtoken.Claims;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.List;

@Component
public class JwtAuthFilter extends OncePerRequestFilter {
    private final JwtConfig jwtConfig;

    private final JdbcTemplate db;
    private final boolean guests;
    public JwtAuthFilter(JwtConfig jwtConfig, JdbcTemplate db, @Value("${flow.guests.enabled:false}") boolean guests) {
        this.db = db;
        this.guests = guests;
        this.jwtConfig = jwtConfig;
    }

    // Stateless requests need the same bearer check on async dispatch.
    @Override
    protected boolean shouldNotFilterAsyncDispatch() {
        return false;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI();
        return path.startsWith("/internal/");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        String header = request.getHeader("Authorization");
        if (header != null && header.startsWith("Bearer ")) {
            String token = header.substring(7);
            try {
                Claims claims = jwtConfig.parseToken(token);
                Long userId = asLong(claims.get("userId"));
                String role = claims.get("role", String.class);
                if ("GUEST".equals(role)) {
                    userId = asLong(claims.get("guestId"));
                    if (!guests || userId == null || !guestAllowed(request.getRequestURI(), claims.getSubject())
                            || !validGuest(userId, claims.getSubject())) {
                        response.setStatus(403);
                        response.setContentType("application/json;charset=UTF-8");
                        response.getWriter().write("{\"code\":403,\"message\":\"访客无此权限\"}");
                        return;
                    }
                } else if (userId != null && !"ADMIN".equals(role)) {
                    role = "USER";
                }
                if (userId != null && ("ADMIN".equals(role) || "USER".equals(role) || "GUEST".equals(role))) {
                    AuthPrincipal principal = new AuthPrincipal(userId, claims.getSubject(), role,
                            claims.getExpiration().getTime());
                    var auth = new UsernamePasswordAuthenticationToken(
                            principal, null, List.of(new SimpleGrantedAuthority("ROLE_" + role)));
                    SecurityContextHolder.getContext().setAuthentication(auth);
                }
            } catch (Exception ignored) {
                SecurityContextHolder.clearContext();
            }
        }
        filterChain.doFilter(request, response);
    }

    private boolean validGuest(long userId, String room) {
        return Boolean.TRUE.equals(db.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM guest_pass g JOIN meeting_room r ON r.id=g.room_id
                WHERE g.user_id=? AND r.room_id=? AND r.guest_enabled=1 AND r.status<>0
                AND g.revoked=0 AND g.expires_at>NOW())
                """, Boolean.class, userId, room));
    }

    // Guest subjects contain a single server-selected room number. Body-based
    // join, reissue and leave additionally check the user/room pair in the service.
    private boolean guestAllowed(String path,String room) {
        if (room == null || !room.matches("[0-9]{9}")) return false;
        return path.equals("/api/meeting/room/" + room)
                || path.matches("/api/meeting/(join|leave|ticket|ice)")
                || path.matches("/api/meeting/" + room + "/(lobby|floor|floor/hand(/cancel)?|screen/request(/cancel)?|floor/yield|screen/yield)");
    }

    private static Long asLong(Object raw) {
        if (raw instanceof Number number) {
            return number.longValue();
        }
        return null;
    }
}
