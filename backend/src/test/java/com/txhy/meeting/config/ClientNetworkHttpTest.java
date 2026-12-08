package com.txhy.meeting.config;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.txhy.meeting.security.TurnCredentials;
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
import org.springframework.test.web.servlet.MvcResult;

import java.time.Instant;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use",
        "flow.public-base-url=https://flow.example",
        "flow.stun-urls=stun:stun.example:19302",
        "flow.turn-urls=turn:turn.example:3478",
        "flow.turn-secret=test-turn-secret-do-not-use-0123456789",
        "flow.turn-ttl-seconds=7200"
})
class ClientNetworkHttpTest {
    private static final String SECRET = "test-turn-secret-do-not-use-0123456789";

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void guard() {
        String catalog = jdbc.queryForObject("SELECT DATABASE()", String.class);
        if (!"flow_capstone_test".equals(catalog)) {
            throw new IllegalStateException("refusing to use catalog " + catalog);
        }
    }

    @Test
    void listedDevOriginIsAllowedAndOtherOriginsAreRejected() throws Exception {
        mvc.perform(options("/api/health")
                        .header("Origin", "http://localhost:3000")
                        .header("Access-Control-Request-Method", "GET"))
                .andExpect(status().isOk())
                .andExpect(header().string("Access-Control-Allow-Origin", "http://localhost:3000"));

        mvc.perform(get("/api/health").header("Origin", "https://evil.example"))
                .andExpect(status().isForbidden());
    }

    @Test
    void publicConfigHasNoSecretAndIceRequiresLogin() throws Exception {
        MvcResult pub = mvc.perform(get("/api/config/public"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.publicBaseUrl").value("https://flow.example"))
                .andExpect(jsonPath("$.data.secureContextRequired").value(true))
                .andReturn();
        assertFalse(pub.getResponse().getContentAsString().contains(SECRET));

        mvc.perform(get("/api/meeting/ice")).andExpect(status().isUnauthorized());
    }

    @Test
    void loggedInClientReceivesAShortLivedTurnCredential() throws Exception {
        String username = "net" + Long.toString(System.nanoTime(), 36);
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\",\"displayName\":\"Net\"}"))
                .andExpect(status().isOk());
        MvcResult login = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\"}"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode session = json.readTree(login.getResponse().getContentAsString()).path("data");
        MvcResult ice = mvc.perform(get("/api/meeting/ice").header("Authorization", "Bearer " + session.path("token").asText()))
                .andExpect(status().isOk())
                .andReturn();
        String body = ice.getResponse().getContentAsString();
        assertFalse(body.contains(SECRET));
        JsonNode turn = json.readTree(body).path("data").path("iceServers").get(1);
        String mintedUser = turn.path("username").asText();
        long userId = session.path("userId").asLong();
        assertTrue(mintedUser.endsWith(":" + userId));
        long expiry = Long.parseLong(mintedUser.substring(0, mintedUser.indexOf(':')));
        assertTrue(Math.abs(expiry - (Instant.now().getEpochSecond() + 7200)) < 10);
        assertEquals(TurnCredentials.credentialFor(SECRET, mintedUser), turn.path("credential").asText());
        jdbc.update("DELETE FROM `user` WHERE id = ?", userId);
    }
}
