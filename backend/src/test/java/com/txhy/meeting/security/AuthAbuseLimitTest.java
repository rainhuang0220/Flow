package com.txhy.meeting.security;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Production-shaped auth limits. The shared join limiter stays loose so these
 * failures are the registration and login buckets, not an unrelated key.
 */
class AuthAbuseLimitTest {
    static final String PASSWORD = "correct-horse";

    static void reset(JdbcTemplate jdbc) {
        String catalog = jdbc.queryForObject("SELECT DATABASE()", String.class);
        if (!"flow_capstone_test".equals(catalog)) {
            throw new IllegalStateException("refusing to delete rows in catalog " + catalog);
        }
        jdbc.update("DELETE FROM media_revoke");
        jdbc.update("DELETE FROM admission_ticket");
        jdbc.update("DELETE FROM audit_event");
        jdbc.update("DELETE FROM transcription");
        jdbc.update("DELETE FROM meeting_participant");
        jdbc.update("DELETE FROM meeting_room");
        jdbc.update("DELETE FROM `user`");
    }
}

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use",
        "flow.rate-limit.per-minute=1000",
        "flow.rate-limit.login-per-account-per-minute=8",
        "flow.rate-limit.login-per-source-per-minute=100",
        "flow.rate-limit.register-per-source-per-minute=1000",
        "flow.rate-limit.register-global-per-minute=1000"
})
class LoginAccountLimitTest {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void reset() {
        AuthAbuseLimitTest.reset(jdbc);
    }

    @Test
    void caseVariantsShareOneAccountBucket() throws Exception {
        register("Ada", "203.0.113.10");
        Integer folded = jdbc.queryForObject(
                "SELECT COUNT(*) FROM `user` WHERE username = ?", Integer.class, "ada");
        assertEquals(1, folded, "this database must treat Ada and ada as one username");

        String[] variants = {"Ada", "ada", "ADA", "aDa", "AdA", "adA", "ADa", "aDA"};
        for (String variant : variants) {
            login(variant, "wrong-password-1", "203.0.113.30", null)
                    .andExpect(status().isUnauthorized());
        }
        login("Ada", "wrong-password-1", "203.0.113.30", "198.51.100.1")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.message").value("尝试过多，请稍后再试"));

        register("Bea", "203.0.113.10");
        login("Bea", AuthAbuseLimitTest.PASSWORD, "203.0.113.30", "198.51.100.99")
                .andExpect(status().isOk());
    }

    private void register(String username, String remote) throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .with(req -> {
                            req.setRemoteAddr(remote);
                            return req;
                        })
                        .content("{\"username\":\"" + username + "\",\"password\":\"" + AuthAbuseLimitTest.PASSWORD
                                + "\",\"displayName\":\"" + username + "\"}"))
                .andExpect(status().isOk());
    }

    private ResultActions login(String username, String password, String remote, String forwardedFor) throws Exception {
        return mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                .with(req -> {
                    req.setRemoteAddr(remote);
                    if (forwardedFor != null) {
                        req.addHeader("X-Forwarded-For", forwardedFor);
                    }
                    return req;
                })
                .content("{\"username\":\"" + username + "\",\"password\":\"" + password + "\"}"));
    }
}

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use",
        "flow.rate-limit.per-minute=1000",
        "flow.rate-limit.login-per-account-per-minute=100",
        "flow.rate-limit.login-per-source-per-minute=2",
        "flow.client-ip.trusted-proxies=10.1.1.1/32",
        "flow.rate-limit.register-per-source-per-minute=1000",
        "flow.rate-limit.register-global-per-minute=1000"
})
class LoginSourceLimitTest {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void reset() {
        AuthAbuseLimitTest.reset(jdbc);
    }

    @Test
    void trustedProxyUsesTheRightmostUntrustedHop() throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"Nia\",\"password\":\"" + AuthAbuseLimitTest.PASSWORD + "\",\"displayName\":\"Nia\"}"))
                .andExpect(status().isOk());
        for (int i = 0; i < 2; i++) {
            loginViaProxy("8.8.8.8, 203.0.113.50").andExpect(status().isUnauthorized());
        }
        loginViaProxy("8.8.8.8, 203.0.113.50")
                .andExpect(status().isTooManyRequests());
        loginViaProxy("8.8.8.8, 198.51.100.77")
                .andExpect(status().isUnauthorized());
    }

    @Test
    void directClientIgnoresForwardedFor() throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"Omar\",\"password\":\"" + AuthAbuseLimitTest.PASSWORD + "\",\"displayName\":\"Omar\"}"))
                .andExpect(status().isOk());
        for (int i = 0; i < 2; i++) {
            String forwarded = "203.0.113." + (10 + i);
            mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                            .with(req -> {
                                req.setRemoteAddr("198.51.100.40");
                                req.addHeader("X-Forwarded-For", forwarded);
                                return req;
                            })
                            .content("{\"username\":\"Omar\",\"password\":\"wrong-password-1\"}"))
                    .andExpect(status().isUnauthorized());
        }
        mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .with(req -> {
                            req.setRemoteAddr("198.51.100.40");
                            req.addHeader("X-Forwarded-For", "203.0.113.99");
                            return req;
                        })
                        .content("{\"username\":\"Omar\",\"password\":\"wrong-password-1\"}"))
                .andExpect(status().isTooManyRequests());
    }

    private ResultActions loginViaProxy(String forwardedFor) throws Exception {
        return mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                .with(req -> {
                    req.setRemoteAddr("10.1.1.1");
                    req.addHeader("X-Forwarded-For", forwardedFor);
                    return req;
                })
                .content("{\"username\":\"Nia\",\"password\":\"wrong-password-1\"}"));
    }
}

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use",
        "flow.rate-limit.register-per-source-per-minute=3",
        "flow.rate-limit.register-global-per-minute=1000"
})
class RegisterSourceLimitTest {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void reset() {
        AuthAbuseLimitTest.reset(jdbc);
    }

    @Test
    void oneSourceCannotRegisterWithoutABound() throws Exception {
        for (int i = 0; i < 3; i++) {
            register("s" + i, "203.0.113.10").andExpect(status().isOk());
        }
        register("s3", "203.0.113.10")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.message").value("尝试过多，请稍后再试"));
        Integer rejected = jdbc.queryForObject(
                "SELECT COUNT(*) FROM `user` WHERE username = 's3'", Integer.class);
        assertEquals(0, rejected);
        register("s4", "203.0.113.11").andExpect(status().isOk());
    }

    private ResultActions register(String username, String remote) throws Exception {
        return mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .with(req -> {
                    req.setRemoteAddr(remote);
                    return req;
                })
                .content("{\"username\":\"" + username + "\",\"password\":\"" + AuthAbuseLimitTest.PASSWORD
                        + "\",\"displayName\":\"" + username + "\"}"));
    }
}

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use",
        "flow.rate-limit.register-per-source-per-minute=100",
        "flow.rate-limit.register-global-per-minute=4"
})
class RegisterGlobalLimitTest {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void reset() {
        AuthAbuseLimitTest.reset(jdbc);
    }

    @Test
    void rotatingSourcesStillHitTheNodeBudget() throws Exception {
        for (int i = 0; i < 4; i++) {
            register("g" + i, "203.0.113." + (100 + i)).andExpect(status().isOk());
        }
        register("g4", "203.0.113.200")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.message").value("尝试过多，请稍后再试"));
        Integer users = jdbc.queryForObject("SELECT COUNT(*) FROM `user` WHERE username LIKE 'g%'", Integer.class);
        assertEquals(4, users);
    }

    private ResultActions register(String username, String remote) throws Exception {
        return mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .with(req -> {
                    req.setRemoteAddr(remote);
                    return req;
                })
                .content("{\"username\":\"" + username + "\",\"password\":\"" + AuthAbuseLimitTest.PASSWORD
                        + "\",\"displayName\":\"" + username + "\"}"));
    }
}
