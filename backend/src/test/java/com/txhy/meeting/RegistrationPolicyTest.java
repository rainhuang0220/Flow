package com.txhy.meeting;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.txhy.meeting.mapper.UserMapper;
import com.txhy.meeting.security.Passwords;
import com.txhy.meeting.security.RegistrationPolicy;
import com.txhy.meeting.service.RegistrationBootstrap;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Closed registration is the real HTTP path. The database is only
 * flow_capstone_test, and these tests delete rows the way ControlPlaneTest does.
 */
class RegistrationPolicyTest {
    static final String PASSWORD = "correct-horse";

    @Test
    void parsesOpenAndClosedAndRejectsAnythingElse() {
        assertEquals(RegistrationPolicy.Mode.OPEN, new RegistrationPolicy("open").mode());
        assertEquals(RegistrationPolicy.Mode.OPEN, new RegistrationPolicy(" OPEN ").mode());
        assertEquals(RegistrationPolicy.Mode.OPEN, new RegistrationPolicy("").mode());
        assertEquals(RegistrationPolicy.Mode.OPEN, new RegistrationPolicy(null).mode());
        assertEquals(RegistrationPolicy.Mode.CLOSED, new RegistrationPolicy("closed").mode());
        assertEquals("closed", new RegistrationPolicy("Closed").wire());
        IllegalStateException ex = assertThrows(IllegalStateException.class, () -> new RegistrationPolicy("invite"));
        assertTrue(ex.getMessage().contains("open or closed"));
        assertFalse(ex.getMessage().contains("invite-secret"));
    }
}

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@Import(ControlPlaneTest.GatewayConfig.class)
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use",
        "flow.registration=open"
})
class RegistrationOpenHttpTest {
        @Autowired MockMvc mvc;

        @Test
        void configuredOpenRegistersAndSaysSo() throws Exception {
            String username = "op" + Long.toString(System.nanoTime(), 36);
            mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                            .content("{\"username\":\"" + username + "\",\"password\":\"" + RegistrationPolicyTest.PASSWORD + "\",\"displayName\":\"" + username + "\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.data.password").doesNotExist());
            mvc.perform(get("/api/config/public"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.data.registration").value("open"));
    }
}

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@Import(ControlPlaneTest.GatewayConfig.class)
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use",
        "flow.registration=closed",
        "flow.bootstrap.username=rc1admin",
        "flow.bootstrap.password=bootstrap-secret-1"
})
class RegistrationClosedHttpTest {
        @Autowired MockMvc mvc;
        @Autowired ObjectMapper json;
        @Autowired JdbcTemplate jdbc;
        @Autowired RegistrationBootstrap bootstrap;
        @Autowired Passwords passwords;
        @Autowired UserMapper users;

        @BeforeEach
        void reset() {
            ControlPlaneTest.SFU.reset();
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
        void registerIsRejectedAndThePasswordIsNotEchoed() throws Exception {
            String attempted = "closed-user-secret-should-not-echo";
            MvcResult result = mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                            .content("{\"username\":\"newcomer\",\"password\":\"" + attempted + "\",\"displayName\":\"New\"}"))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.message").value("注册已关闭"))
                    .andReturn();
            String body = result.getResponse().getContentAsString();
            assertFalse(body.contains(attempted));
            assertFalse(body.contains("bootstrap-secret-1"));
            Integer users = jdbc.queryForObject("SELECT COUNT(*) FROM `user` WHERE username = 'newcomer'", Integer.class);
            assertEquals(0, users);
            Integer audits = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM audit_event WHERE action = 'REGISTER_DENIED'", Integer.class);
            assertEquals(1, audits);
        }

        @Test
        void repeatedRegistrationStaysForbidden() throws Exception {
            for (int i = 0; i < 12; i++) {
                mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                                .content("{\"username\":\"rc" + i + "\",\"password\":\"" + RegistrationPolicyTest.PASSWORD + "\",\"displayName\":\"Closed\"}"))
                        .andExpect(status().isForbidden())
                        .andExpect(jsonPath("$.message").value("注册已关闭"));
            }
            Integer created = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM `user` WHERE username LIKE 'rc%'", Integer.class);
            assertEquals(0, created);
        }

        @Test
        void existingAccountCanLoginCreateAndJoin() throws Exception {
            jdbc.update(
                    "INSERT INTO `user`(username, password, display_name, status, role) VALUES (?,?,?,?,?)",
                    "olduser", passwords.hash(RegistrationPolicyTest.PASSWORD), "Old", 1, "USER");
            MvcResult login = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                            .content("{\"username\":\"olduser\",\"password\":\"" + RegistrationPolicyTest.PASSWORD + "\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.data.role").value("USER"))
                    .andReturn();
            JsonNode session = json.readTree(login.getResponse().getContentAsString()).path("data");
            String token = session.path("token").asText();
            MvcResult created = mvc.perform(post("/api/meeting/create")
                            .header("Authorization", "Bearer " + token)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"roomName\":\"仍可开会\",\"maxParticipants\":4}"))
                    .andExpect(status().isOk())
                    .andReturn();
            String room = json.readTree(created.getResponse().getContentAsString()).path("data").path("roomId").asText();
            mvc.perform(post("/api/meeting/join")
                            .header("Authorization", "Bearer " + token)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"roomId\":\"" + room + "\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.data.ticket").isNotEmpty());
            mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                            .content("{\"username\":\"another\",\"password\":\"" + RegistrationPolicyTest.PASSWORD + "\",\"displayName\":\"Another\"}"))
                    .andExpect(status().isForbidden());
            mvc.perform(get("/api/config/public"))
                    .andExpect(jsonPath("$.data.registration").value("closed"));
        }

        @Test
        void bootstrapCreatesTheFirstAdminAndDoesNotResetIt() {
            assertEquals(0, users.count());
            bootstrap.ensure();
            assertEquals(1, users.count());
            var admin = users.findByUsername("rc1admin");
            assertEquals("ADMIN", admin.getRole());
            assertTrue(passwords.matches("bootstrap-secret-1", admin.getPassword()));
            String hash = admin.getPassword();
            bootstrap.ensure();
            assertEquals(1, users.count());
            assertEquals(hash, users.findByUsername("rc1admin").getPassword());
        }

        @Test
        void bootstrapDoesNotTouchAnExistingAccount() {
            jdbc.update(
                    "INSERT INTO `user`(username, password, display_name, status, role) VALUES (?,?,?,?,?)",
                    "kept", passwords.hash(RegistrationPolicyTest.PASSWORD), "Kept", 1, "USER");
            String hash = jdbc.queryForObject("SELECT password FROM `user` WHERE username = 'kept'", String.class);
            bootstrap.ensure();
            assertEquals(1, users.count());
            assertEquals(hash, jdbc.queryForObject("SELECT password FROM `user` WHERE username = 'kept'", String.class));
            assertEquals(null, users.findByUsername("rc1admin"));
        }

        @Test
        void emptyClosedDatabaseWithoutBootstrapRefusesToStart() {
            RegistrationBootstrap bare = new RegistrationBootstrap(
                    users, passwords, new RegistrationPolicy("closed"), "", "");
            IllegalStateException ex = assertThrows(IllegalStateException.class, bare::ensure);
            assertTrue(ex.getMessage().contains("FLOW_REGISTRATION=closed"));
            assertEquals(0, users.count());
        }

        @Test
        void aShortBootstrapPasswordIsRefusedAndCreatesNobody() {
            RegistrationBootstrap bare = new RegistrationBootstrap(
                    users, passwords, new RegistrationPolicy("closed"), "ab", "x");
            assertThrows(IllegalStateException.class, bare::ensure);
            assertEquals(0, users.count());
        }

        @Test
        void twoCharacterBootstrapPasswordCreatesAdmin() {
            RegistrationBootstrap shortBootstrap = new RegistrationBootstrap(
                    users, passwords, new RegistrationPolicy("closed"), "ab", "xy");
            shortBootstrap.ensure();
            assertEquals(1, users.count());
            assertEquals("ADMIN", users.findByUsername("ab").getRole());
            assertTrue(passwords.matches("xy", users.findByUsername("ab").getPassword()));
        }

        @Test
        void halfSetBootstrapIsRefused() {
            RegistrationBootstrap bare = new RegistrationBootstrap(
                    users, passwords, new RegistrationPolicy("open"), "onlyuser", "");
            assertThrows(IllegalStateException.class, bare::ensure);
    }
}
