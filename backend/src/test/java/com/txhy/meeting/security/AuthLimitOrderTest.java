package com.txhy.meeting.security;

import com.txhy.meeting.config.JwtConfig;
import com.txhy.meeting.mapper.AuditMapper;
import com.txhy.meeting.mapper.UserMapper;
import com.txhy.meeting.model.dto.LoginRequest;
import com.txhy.meeting.model.entity.AuditEvent;
import com.txhy.meeting.model.entity.UserEntity;
import com.txhy.meeting.service.AuditService;
import com.txhy.meeting.service.AuthService;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** Limiters run before BCrypt. These tests do not touch MySQL. */
class AuthLimitOrderTest {
    @Test
    void loginDoesNotHashAfterTheAccountBucketIsFull() {
        CountingPasswords passwords = new CountingPasswords();
        UserEntity user = new UserEntity();
        user.setId(7L);
        user.setUsername("Ada");
        user.setPassword("$2a$10$abcdefghijklmnopqrstuv");
        user.setStatus(1);
        user.setRole("USER");
        AuthService auth = auth(passwords, new StubUsers(user), new RegistrationPolicy("open"),
                new RateLimiter(100, Duration.ofMinutes(1)),
                new RateLimiter(2, Duration.ofMinutes(1)),
                new RateLimiter(100, Duration.ofMinutes(1)),
                new RateLimiter(100, Duration.ofMinutes(1)));
        LoginRequest request = new LoginRequest();
        request.setUsername("ada");
        request.setPassword("wrong-password-1");
        assertEquals(401, assertThrows(ApiException.class, () -> auth.login(request, "203.0.113.8")).getStatus());
        assertEquals(401, assertThrows(ApiException.class, () -> auth.login(request, "203.0.113.8")).getStatus());
        assertEquals(2, passwords.matches);
        ApiException limited = assertThrows(ApiException.class, () -> auth.login(request, "203.0.113.9"));
        assertEquals(429, limited.getStatus());
        assertEquals(2, passwords.matches);
        assertEquals(0, passwords.hashes);
    }

    @Test
    void registerDoesNotHashAfterTheBudgetIsSpentAndClosedSkipsTheLimiter() {
        CountingPasswords passwords = new CountingPasswords();
        StubUsers users = new StubUsers(null);
        AuthService open = auth(passwords, users, new RegistrationPolicy("open"),
                new RateLimiter(100, Duration.ofMinutes(1)),
                new RateLimiter(100, Duration.ofMinutes(1)),
                new RateLimiter(10, Duration.ofMinutes(1)),
                new RateLimiter(1, Duration.ofMinutes(1)));
        open.register("ada", "correct-horse", "Ada", "203.0.113.10");
        assertEquals(1, passwords.hashes);
        ApiException limited = assertThrows(ApiException.class,
                () -> open.register("bea", "correct-horse", "Bea", "198.51.100.10"));
        assertEquals(429, limited.getStatus());
        assertEquals(1, passwords.hashes);
        assertEquals(1, users.inserted);

        CountingPasswords closedPasswords = new CountingPasswords();
        AuthService closed = auth(closedPasswords, new StubUsers(null), new RegistrationPolicy("closed"),
                new Boom(), new Boom(), new Boom(), new Boom());
        ApiException denied = assertThrows(ApiException.class,
                () -> closed.register("ada", "correct-horse", "Ada", "203.0.113.10"));
        assertEquals(403, denied.getStatus());
        assertEquals(0, closedPasswords.hashes);
    }

    @Test
    void shortPasswordsOnlyWhenDeviceTestOptedIn() {
        CountingPasswords passwords = new CountingPasswords();
        StubUsers users = new StubUsers(null);
        AuthService defaults = auth(passwords, users, new RegistrationPolicy("open"),
                new RateLimiter(100, Duration.ofMinutes(1)), new RateLimiter(100, Duration.ofMinutes(1)),
                new RateLimiter(100, Duration.ofMinutes(1)), new RateLimiter(100, Duration.ofMinutes(1)));
        assertEquals(400, assertThrows(ApiException.class,
                () -> defaults.register("ada", "12", "Ada", "test")).getStatus());
        LoginRequest request = new LoginRequest();
        request.setUsername("ada");
        request.setPassword("12");
        assertEquals(400, assertThrows(ApiException.class, () -> defaults.login(request, "test")).getStatus());
        AuthService device = auth(passwords, users, new RegistrationPolicy("open", true),
                new RateLimiter(100, Duration.ofMinutes(1)), new RateLimiter(100, Duration.ofMinutes(1)),
                new RateLimiter(100, Duration.ofMinutes(1)), new RateLimiter(100, Duration.ofMinutes(1)));
        assertEquals(400, assertThrows(ApiException.class,
                () -> device.register("ada", "1", "Ada", "test")).getStatus());
        device.register("ada", "12", "Ada", "test");
        assertEquals(1, passwords.hashes);
        assertEquals(401, assertThrows(ApiException.class, () -> device.login(request, "test")).getStatus());
    }

    private static AuthService auth(Passwords passwords, UserMapper users, RegistrationPolicy policy,
                                    RateLimiter loginSource, RateLimiter loginAccount,
                                    RateLimiter registerSource, RateLimiter registerGlobal) {
        return new AuthService(users, new JwtConfig(), passwords, loginSource, loginAccount,
                registerSource, registerGlobal, new AuditService(new StubAudit()), policy);
    }

    private static final class CountingPasswords extends Passwords {
        private int matches;
        private int hashes;

        @Override
        public boolean matches(String raw, String stored) {
            matches++;
            return false;
        }

        @Override
        public String hash(String raw) {
            hashes++;
            return "$2a$10$hashed";
        }
    }

    private static final class Boom extends RateLimiter {
        private Boom() {
            super(1, Duration.ofMinutes(1));
        }

        @Override
        public synchronized boolean allow(String key) {
            throw new AssertionError(key);
        }
    }

    private static final class StubUsers implements UserMapper {
        private final UserEntity user;
        private int inserted;

        private StubUsers(UserEntity user) {
            this.user = user;
        }

        @Override
        public UserEntity findByUsername(String username) {
            return user;
        }

        @Override
        public UserEntity findById(Long id) {
            return user;
        }

        @Override
        public int count() {
            return user == null ? 0 : 1;
        }

        @Override
        public int insert(UserEntity user) {
            inserted++;
            user.setId(1L);
            return 1;
        }

        @Override
        public int updateById(UserEntity user) {
            return 0;
        }

        @Override
        public int updatePassword(Long id, String password) {
            return 0;
        }

        @Override
        public int updateRole(Long id, String role) {
            return 0;
        }
    }

    private static final class StubAudit implements AuditMapper {
        @Override
        public int insert(AuditEvent event) {
            return 1;
        }

        @Override
        public long count() {
            return 0;
        }

        @Override
        public List<AuditEvent> page(int limit, int offset) {
            return List.of();
        }
    }
}
