package com.txhy.meeting.security;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Production limits are 8 joins per user per room and 3 bad room passwords.
 * Twelve accounts behind one address must still get in.
 */
@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use",
        "flow.rate-limit.per-minute=8",
        "flow.rate-limit.password-per-minute=3"
})
class ProductionThresholdTest {
    private static final String ADDRESS = "10.8.8.8";

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void reset() {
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

    @Test
    void twelveUsersBehindOneAddressJoin() throws Exception {
        Session host = session("host");
        String room = create(host);
        for (int i = 1; i <= 12; i++) {
            Session user = session("u" + i);
            join(user, room, null).andExpect(status().isOk());
        }
        for (int n = 0; n < 8; n++) {
            join(host, room, null).andExpect(status().isOk());
        }
        join(host, room, null).andExpect(status().isTooManyRequests());
    }

    @Test
    void passwordLockoutDoesNotBlockAnotherUserOnTheSameAddress() throws Exception {
        Session host = session("phost");
        Session guest = session("pguest");
        Session other = session("pother");
        String room = createPrivate(host, "room-secret");
        for (int n = 0; n < 3; n++) {
            join(guest, room, "wrong-" + n).andExpect(status().isForbidden());
        }
        join(guest, room, "room-secret").andExpect(status().isTooManyRequests());
        join(other, room, "room-secret").andExpect(status().isOk());
        Integer others = jdbc.queryForObject(
                "SELECT COUNT(*) FROM meeting_participant WHERE user_id = ? AND leave_time IS NULL",
                Integer.class, other.userId);
        assertEquals(1, others);
    }

    private Session session(String username) throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\",\"displayName\":\"" + username + "\"}"))
                .andExpect(status().isOk());
        MvcResult result = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .with(req -> {
                            req.setRemoteAddr(ADDRESS);
                            return req;
                        })
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\"}"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode data = json.readTree(result.getResponse().getContentAsString()).path("data");
        return new Session(data.path("token").asText(), data.path("userId").asLong());
    }

    private String create(Session host) throws Exception {
        MvcResult result = mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"同址\",\"maxParticipants\":20}"))
                .andExpect(status().isOk())
                .andReturn();
        return json.readTree(result.getResponse().getContentAsString()).path("data").path("roomId").asText();
    }

    private String createPrivate(Session host, String password) throws Exception {
        MvcResult result = mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"私密\",\"password\":\"" + password + "\",\"maxParticipants\":20}"))
                .andExpect(status().isOk())
                .andReturn();
        return json.readTree(result.getResponse().getContentAsString()).path("data").path("roomId").asText();
    }

    private org.springframework.test.web.servlet.ResultActions join(Session user, String room, String password) throws Exception {
        String body = password == null
                ? "{\"roomId\":\"" + room + "\"}"
                : "{\"roomId\":\"" + room + "\",\"password\":\"" + password + "\"}";
        return mvc.perform(post("/api/meeting/join").header("Authorization", bearer(user))
                .with(req -> {
                    req.setRemoteAddr(ADDRESS);
                    return req;
                })
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private static String bearer(Session session) {
        return "Bearer " + session.token;
    }

    private record Session(String token, long userId) {
    }
}
