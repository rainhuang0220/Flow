package com.txhy.meeting;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.txhy.meeting.config.GlobalExceptionHandler;
import com.txhy.meeting.security.AdmissionTokens;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.service.MeetingService;
import com.txhy.meeting.service.RoomReconciler;
import com.txhy.meeting.service.SfuGateway;
import org.apache.ibatis.executor.Executor;
import org.apache.ibatis.mapping.MappedStatement;
import org.apache.ibatis.plugin.Interceptor;
import org.apache.ibatis.plugin.Intercepts;
import org.apache.ibatis.plugin.Invocation;
import org.apache.ibatis.plugin.Signature;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.nullValue;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Isolated-database integration tests. The catalog guard refuses to delete rows
 * unless the connection is flow_capstone_test. The SFU is a fake: these tests
 * do not establish WebRTC.
 */
@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@Import(ControlPlaneTest.GatewayConfig.class)
@TestPropertySource(properties = {
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use"
})
class ControlPlaneTest {
    private static final String ADMISSION_SECRET = "test-admission-secret-do-not-use-0123456789";
    private static final String INTERNAL = "test-internal-token-do-not-use";
    static final FakeSfu SFU = new FakeSfu();

    // Make two real transactions reach INSERT after both have revoked old tickets.
    @Intercepts(@Signature(type = Executor.class, method = "update", args = {MappedStatement.class, Object.class}))
    static class TicketBarrier implements Interceptor {
        volatile CyclicBarrier gate;

        @Override
        public Object intercept(Invocation call) throws Throwable {
            CyclicBarrier current = gate;
            if (current != null && ((MappedStatement) call.getArgs()[0]).getId().endsWith(".AdmissionTicketMapper.insert")) {
                current.await(10, TimeUnit.SECONDS);
            }
            return call.proceed();
        }
    }

    @Autowired TicketBarrier ticketBarrier;

    @TestConfiguration
    static class GatewayConfig {
        @Bean
        TicketBarrier ticketBarrier() {
            return new TicketBarrier();
        }

        @Bean
        @Primary
        SfuGateway sfuGateway() {
            return SFU;
        }
    }

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired MeetingService meetings;
    @Autowired RoomReconciler reconciler;
    @Autowired com.txhy.meeting.service.MediaRevoker revoker;
    @Autowired com.txhy.meeting.service.AuditService auditService;

    @BeforeEach
    void reset() {
        SFU.reset();
        meetings.setBeforeLeaveLock(null);
        meetings.setAfterRevokeEnqueue(null);
        meetings.setSkipMediaDispatch(false);
        revoker.setDropAck(false);
        String catalog = jdbc.queryForObject("SELECT DATABASE()", String.class);
        if (!"flow_capstone_test".equals(catalog)) {
            throw new IllegalStateException("refusing to delete rows in catalog " + catalog);
        }
        jdbc.update("DELETE FROM media_revoke");
        jdbc.update("DELETE FROM media_grant");
        jdbc.update("DELETE FROM admission_ticket");
        jdbc.update("DELETE FROM audit_event");
        jdbc.update("DELETE FROM transcription");
        jdbc.update("DELETE FROM meeting_participant");
        jdbc.update("DELETE FROM meeting_room");
        jdbc.update("DELETE FROM `user`");
    }

    @Test
    void malformedJsonIsAClientError() throws Exception {
        Logger logger = (Logger) LoggerFactory.getLogger(GlobalExceptionHandler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON).content("not-json-body-secret"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value(400))
                    .andExpect(jsonPath("$.message").value("参数不合法"))
                    .andExpect(content().string(not(containsString("服务器错误"))))
                    .andExpect(content().string(not(containsString("not-json-body-secret"))));
            mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON).content(""))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.message").value("参数不合法"));
        } finally {
            logger.detachAppender(appender);
        }
        assertFalse(appender.list.isEmpty());
        for (ILoggingEvent event : appender.list) {
            assertNotEquals(Level.ERROR, event.getLevel());
            assertFalse(event.getFormattedMessage().contains("not-json-body-secret"));
        }
    }

    @Test
    void loginOkAndBadPasswordDoesNotLeak() throws Exception {
        register("ada", "correct-horse", "Ada");
        mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"ada\",\"password\":\"correct-horse\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.token").isNotEmpty())
                .andExpect(jsonPath("$.data.role").value("USER"))
                .andExpect(jsonPath("$.data.password").doesNotExist());

        String secret = "wrong-secret-should-not-echo";
        mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"ada\",\"password\":\"" + secret + "\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.message").value("用户名或密码错误"))
                .andExpect(content().string(not(containsString(secret))));

        String stored = jdbc.queryForObject("SELECT password FROM `user` WHERE username = 'ada'", String.class);
        assertTrue(stored.startsWith("$2"));
        assertFalse(stored.contains("correct-horse"));
    }

    @Test
    void profileOmitsPasswordAndLegacyPlaintextIsRehashed() throws Exception {
        jdbc.update("INSERT INTO `user`(username, password, display_name, status) VALUES (?,?,?,1)",
                "legacy", "legacy-plain-secret", "Legacy");
        MvcResult result = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"legacy\",\"password\":\"legacy-plain-secret\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(not(containsString("legacy-plain-secret"))))
                .andReturn();
        String token = json.readTree(result.getResponse().getContentAsString()).path("data").path("token").asText();
        mvc.perform(get("/api/auth/me").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.username").value("legacy"))
                .andExpect(jsonPath("$.data.password").doesNotExist())
                .andExpect(content().string(not(containsString("legacy-plain-secret"))));
        String stored = jdbc.queryForObject("SELECT password FROM `user` WHERE username = 'legacy'", String.class);
        assertTrue(stored.startsWith("$2"));
        assertFalse(stored.contains("legacy-plain-secret"));
    }

    @Test
    void missingTokenIsUnauthorized() throws Exception {
        mvc.perform(get("/api/meeting/mine")).andExpect(status().isUnauthorized());
        mvc.perform(post("/internal/sfu/admissions/verify").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"v1.nope\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void privateRoomPasswordAndHostBypass() throws Exception {
        Session host = session("host");
        Session guest = session("guest");
        String secret = "room-secret-not-echoed";
        String room = create(host, "私密", secret, 4);
        mvc.perform(get("/api/meeting/room/" + room).header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.hasPassword").value(true))
                .andExpect(jsonPath("$.data.password").doesNotExist())
                .andExpect(content().string(not(containsString(secret))));

        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(guest))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\",\"password\":\"nope-" + secret + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("会议密码错误"))
                .andExpect(content().string(not(containsString(secret))));

        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.joinToken").isNotEmpty())
                .andExpect(content().string(not(containsString(secret))));

        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(guest))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\",\"password\":\"" + secret + "\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(not(containsString(secret))));
    }

    @Test
    void legacyRoomPasswordIsRehashed() throws Exception {
        Session host = session("host2");
        Session guest = session("guest2");
        String room = create(host, "旧密码", null, 4);
        jdbc.update("UPDATE meeting_room SET password = ? WHERE room_id = ?", "old-room-pw", room);
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(guest))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\",\"password\":\"old-room-pw\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(not(containsString("old-room-pw"))));
        String stored = jdbc.queryForObject("SELECT password FROM meeting_room WHERE room_id = ?", String.class, room);
        assertTrue(stored.startsWith("$2"));
    }

    @Test
    void validationDoesNotEchoRejectedPassword() throws Exception {
        Session host = session("host3");
        String secret = "UniqueRejectedPasswordZZ";
        mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"x\",\"password\":\"" + secret + "\",\"maxParticipants\":1}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("参数不合法"))
                .andExpect(content().string(not(containsString(secret))));
    }

    @Test
    void endedRoomRejectsJoinAndUnexpiredTicket() throws Exception {
        Session host = session("ender");
        Session guest = session("late");
        String room = create(host, "结束", null, 4);
        JsonNode joined = join(guest, room, null);
        String ticket = joined.path("joinToken").asText();
        SFU.closeOk = false;
        mvc.perform(post("/api/meeting/end/" + room).header("Authorization", bearer(guest)))
                .andExpect(status().isForbidden());
        Integer stillActive = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(1, stillActive);

        mvc.perform(post("/api/meeting/end/" + room).header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.sfuClosed").value(false));
        Integer ended = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(0, ended);
        assertTrue(SFU.closed.contains(room));

        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(guest))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("会议已结束"));

        mvc.perform(post("/internal/sfu/admissions/verify").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + ticket + "\"}"))
                .andExpect(status().isForbidden());
    }

    @Test
    void verifyConsumesTicketAndReconnectIncrements() throws Exception {
        Session host = session("vrf");
        String room = create(host, "凭证", null, 4);
        JsonNode joined = join(host, room, null);
        String ticket = joined.path("joinToken").asText();
        long pid = joined.path("participantId").asLong();
        MvcResult verified = mvc.perform(post("/internal/sfu/admissions/verify").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + ticket + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.gen").value(1))
                .andReturn();
        long gen = json.readTree(verified.getResponse().getContentAsString()).path("gen").asLong();
        String state = jdbc.queryForObject("SELECT state FROM meeting_participant WHERE id = ?", String.class, pid);
        assertEquals("AUTHORIZED", state);
        mvc.perform(post("/internal/sfu/peers/connected").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"room\":\"" + room + "\",\"pid\":" + pid + ",\"gen\":" + gen + "}"))
                .andExpect(status().isOk());
        assertEquals("CONNECTED", jdbc.queryForObject("SELECT state FROM meeting_participant WHERE id = ?", String.class, pid));
        mvc.perform(post("/internal/sfu/admissions/verify").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + ticket + "\"}"))
                .andExpect(status().isForbidden());
        Integer reconnects = jdbc.queryForObject("SELECT reconnect_count FROM meeting_participant WHERE id = ?", Integer.class, pid);
        assertEquals(0, reconnects);

        MvcResult again = mvc.perform(post("/api/meeting/ticket").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String second = json.readTree(again.getResponse().getContentAsString()).path("data").path("joinToken").asText();
        MvcResult verifiedAgain = mvc.perform(post("/internal/sfu/admissions/verify").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + second + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        long gen2 = json.readTree(verifiedAgain.getResponse().getContentAsString()).path("gen").asLong();
        assertEquals("AUTHORIZED", jdbc.queryForObject("SELECT state FROM meeting_participant WHERE id = ?", String.class, pid));
        mvc.perform(post("/internal/sfu/peers/connected").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"room\":\"" + room + "\",\"pid\":" + pid + ",\"gen\":" + gen2 + "}"))
                .andExpect(status().isOk());
        Integer after = jdbc.queryForObject("SELECT reconnect_count FROM meeting_participant WHERE id = ?", Integer.class, pid);
        assertEquals(1, after);
        mvc.perform(post("/internal/sfu/peers/disconnected").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"room\":\"" + room + "\",\"pid\":" + pid + ",\"gen\":" + gen + "}"))
                .andExpect(status().isOk());
        assertEquals("CONNECTED", jdbc.queryForObject("SELECT state FROM meeting_participant WHERE id = ?", String.class, pid));
        mvc.perform(post("/internal/sfu/peers/disconnected").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"room\":\"" + room + "\",\"pid\":" + pid + ",\"gen\":" + gen2 + "}"))
                .andExpect(status().isOk());
        assertEquals("DISCONNECTED", jdbc.queryForObject("SELECT state FROM meeting_participant WHERE id = ?", String.class, pid));
    }

    @Test
    void forgedTicketIsRejected() throws Exception {
        AdmissionTokens.Claims claims = new AdmissionTokens.Claims();
        claims.exp = Instant.now().getEpochSecond() + 60;
        claims.jti = "abcdef0123456789abcdef0123456789";
        claims.name = "Eve";
        claims.pid = 99;
        claims.room = "000000001";
        claims.uid = 99;
        String ticket = AdmissionTokens.sign(ADMISSION_SECRET, claims);
        mvc.perform(post("/internal/sfu/admissions/verify").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + ticket + "\"}"))
                .andExpect(status().isForbidden());
    }

    @Test
    void concurrentLastSeatOnlyOneSucceeds() throws Exception {
        Session host = session("cap");
        Session a = session("cap-a");
        Session b = session("cap-b");
        String room = create(host, "满员", null, 2);
        jdbc.update("UPDATE meeting_room SET max_participants = 1 WHERE room_id = ?", room);
        CyclicBarrier barrier = new CyclicBarrier(2);
        AtomicInteger ok = new AtomicInteger();
        AtomicInteger full = new AtomicInteger();
        AtomicReference<Throwable> failure = new AtomicReference<>();
        ExecutorService pool = Executors.newFixedThreadPool(2);
        pool.submit(racer(barrier, meetings, room, a.userId, ok, full, failure));
        pool.submit(racer(barrier, meetings, room, b.userId, ok, full, failure));
        pool.shutdown();
        assertTrue(pool.awaitTermination(15, TimeUnit.SECONDS));
        assertNull(failure.get());
        assertEquals(1, ok.get());
        assertEquals(1, full.get());
        Integer active = jdbc.queryForObject(
                "SELECT COUNT(*) FROM meeting_participant p JOIN meeting_room r ON r.id = p.room_id WHERE r.room_id = ? AND p.leave_time IS NULL",
                Integer.class, room);
        assertEquals(1, active);
    }

    @Test
    void duplicateLeaveDoesNotMigrateTwice() throws Exception {
        Session host = session("mig");
        Session next = session("next");
        Session later = session("later");
        String room = create(host, "继承", null, 4);
        long hostPid = join(host, room, null).path("participantId").asLong();
        join(next, room, null);
        join(later, room, null);
        mvc.perform(post("/api/meeting/leave").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"participantId\":" + hostPid + "}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/meeting/leave").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"participantId\":" + hostPid + "}"))
                .andExpect(status().isOk());
        Long hostId = jdbc.queryForObject("SELECT host_id FROM meeting_room WHERE room_id = ?", Long.class, room);
        assertEquals(next.userId, hostId);
        Integer migrations = jdbc.queryForObject(
                "SELECT COUNT(*) FROM audit_event WHERE action = 'HOST_MIGRATE' AND room_code = ?", Integer.class, room);
        assertEquals(1, migrations);
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(1, status);
        assertFalse(SFU.closed.contains(room));
    }

    @Test
    void lastLeaveEndsRoom() throws Exception {
        Session host = session("solo");
        String room = create(host, "最后一人", null, 4);
        long pid = join(host, room, null).path("participantId").asLong();
        mvc.perform(post("/api/meeting/leave").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"participantId\":" + pid + "}"))
                .andExpect(status().isOk());
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(0, status);
        assertTrue(SFU.closed.contains(room));
    }

    @Test
    void cannotLeaveSomeoneElse() throws Exception {
        Session host = session("own");
        Session other = session("oth");
        String room = create(host, "别人", null, 4);
        long pid = join(host, room, null).path("participantId").asLong();
        mvc.perform(post("/api/meeting/leave").header("Authorization", bearer(other))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"participantId\":" + pid + "}"))
                .andExpect(status().isForbidden());
    }

    @Test
    void staleEmptySnapshotDoesNotEndANewJoiner() throws Exception {
        Session host = session("fence");
        String room = create(host, "栅栏", null, 4);
        age(room);
        SFU.peers.put(room, 0);
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        SFU.probeEntered = entered;
        SFU.probeRelease = release;
        ExecutorService pool = Executors.newSingleThreadExecutor();
        Future<com.txhy.meeting.service.ReconcileReport> pending = pool.submit(reconciler::reconcileOnce);
        assertTrue(entered.await(5, TimeUnit.SECONDS));
        join(host, room, null);
        release.countDown();
        com.txhy.meeting.service.ReconcileReport report = pending.get(10, TimeUnit.SECONDS);
        pool.shutdown();
        assertEquals(0, report.getEnded());
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(1, status);
        Integer left = jdbc.queryForObject("""
                SELECT COUNT(*) FROM meeting_participant p
                JOIN meeting_room r ON r.id = p.room_id
                WHERE r.room_id = ? AND p.leave_time IS NOT NULL
                """, Integer.class, room);
        assertEquals(0, left);
    }

    @Test
    void activityRefreshInsideTheLockSkipsEnd() throws Exception {
        Session host = session("touch");
        String room = create(host, "活动", null, 4);
        join(host, room, null);
        age(room);
        SFU.peers.put(room, 0);
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        SFU.probeEntered = entered;
        SFU.probeRelease = release;
        ExecutorService pool = Executors.newSingleThreadExecutor();
        Future<?> pending = pool.submit(reconciler::reconcileOnce);
        assertTrue(entered.await(5, TimeUnit.SECONDS));
        jdbc.update("UPDATE meeting_participant SET join_time = NOW() WHERE room_id = (SELECT id FROM meeting_room WHERE room_id = ?)", room);
        release.countDown();
        pending.get(10, TimeUnit.SECONDS);
        pool.shutdown();
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(1, status);
    }

    @Test
    void failedRoomCloseIsRetried() throws Exception {
        Session host = session("retry");
        String room = create(host, "重试", null, 4);
        SFU.closeOk = false;
        mvc.perform(post("/api/meeting/end/" + room).header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.sfuClosed").value(false));
        Integer pending = jdbc.queryForObject("SELECT COUNT(*) FROM media_revoke WHERE room_code = ? AND done_at IS NULL", Integer.class, room);
        assertEquals(1, pending);
        SFU.closeOk = true;
        assertEquals(1, revoker.retryOnce());
        Integer done = jdbc.queryForObject("SELECT COUNT(*) FROM media_revoke WHERE room_code = ? AND done_at IS NOT NULL", Integer.class, room);
        assertEquals(1, done);
    }

    @Test
    void reconcilerDoesNotEndWhenSfuIsUnreachable() throws Exception {
        Session host = session("ghost");
        String room = create(host, "失联", null, 4);
        age(room);
        SFU.reachable = false;
        var report = reconciler.reconcileOnce();
        assertEquals(1, report.getSkippedUnreachable());
        assertEquals(0, report.getEnded());
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(1, status);
        Integer skips = jdbc.queryForObject(
                "SELECT COUNT(*) FROM audit_event WHERE action = 'RECONCILE_SKIP' AND room_code = ?", Integer.class, room);
        assertEquals(1, skips);
    }

    @Test
    void reconcilerEndsIdleRoomWhenSfuConfirmsEmpty() throws Exception {
        Session host = session("idle");
        String room = create(host, "空闲", null, 4);
        join(host, room, null);
        age(room);
        SFU.peers.put(room, 0);
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        var report = reconciler.reconcileOnce();
        assertEquals(1, report.getEnded());
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(0, status);
        assertTrue(SFU.closed.contains(room));
    }

    @Test
    void reconcilerKeepsYoungOrRecentlyActiveRooms() throws Exception {
        Session host = session("young");
        String young = create(host, "新", null, 4);
        var first = reconciler.reconcileOnce();
        assertEquals(0, first.getChecked());
        Integer youngStatus = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, young);
        assertEquals(1, youngStatus);

        String active = create(host, "刚活动", null, 4);
        join(host, active, null);
        jdbc.update("UPDATE meeting_room SET start_time = DATE_SUB(NOW(), INTERVAL 30 MINUTE) WHERE room_id = ?", active);
        var second = reconciler.reconcileOnce();
        assertTrue(second.getSkippedYoungOrActive() >= 1);
        Integer activeStatus = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, active);
        assertEquals(1, activeStatus);
    }

    @Test
    void reconcilerRecordsDriftInsteadOfEnding() throws Exception {
        Session host = session("drift");
        String room = create(host, "漂移", null, 4);
        join(host, room, null);
        age(room);
        jdbc.update("UPDATE meeting_participant SET leave_time = NOW(), state = 'LEFT' WHERE room_id = (SELECT id FROM meeting_room WHERE room_id = ?)", room);
        SFU.peers.put(room, 3);
        var report = reconciler.reconcileOnce();
        assertEquals(1, report.getDrift());
        assertEquals(0, report.getEnded());
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(1, status);
    }

    @Test
    void mineIsIsolated() throws Exception {
        Session a = session("mina");
        Session b = session("minb");
        String roomA = create(a, "A 的会", null, 4);
        String roomB = create(b, "B 的会", null, 4);
        mvc.perform(get("/api/meeting/mine").header("Authorization", bearer(a)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.total").value(1))
                .andExpect(jsonPath("$.data.items[0].roomId").value(roomA))
                .andExpect(content().string(not(containsString(roomB))));
        mvc.perform(get("/api/meeting/mine").header("Authorization", bearer(b)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].roomId").value(roomB))
                .andExpect(content().string(not(containsString(roomA))));
    }

    @Test
    void strangerCannotReadStatsOrTranscriptAndMediaIsNull() throws Exception {
        Session host = session("stat");
        Session stranger = session("str");
        String room = create(host, "统计", null, 4);
        long dbId = jdbc.queryForObject("SELECT id FROM meeting_room WHERE room_id = ?", Long.class, room);
        mvc.perform(get("/api/meeting/" + room + "/stats").header("Authorization", bearer(stranger)))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/transcription/room/" + dbId).header("Authorization", bearer(stranger)))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/meeting/" + room + "/stats").header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.media").value(nullValue()))
                .andExpect(jsonPath("$.data.mediaNote").value("控制面不采集 RTP。这里没有带宽、丢包或 jitter。"));
        mvc.perform(get("/api/transcription/room/" + dbId).header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isArray());
    }

    @Test
    void adminHealthIsHonestAndAdminIsNotTheHost() throws Exception {
        Session admin = session("adm");
        Session host = session("priv");
        jdbc.update("UPDATE `user` SET role = 'ADMIN' WHERE id = ?", admin.userId);
        MvcResult login = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"adm\",\"password\":\"correct-horse\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.role").value("ADMIN"))
                .andReturn();
        String adminToken = json.readTree(login.getResponse().getContentAsString()).path("data").path("token").asText();
        mvc.perform(get("/api/admin/health").header("Authorization", bearer(host)))
                .andExpect(status().isForbidden());

        var last = RoomReconciler.class.getDeclaredField("last");
        last.setAccessible(true);
        ((AtomicReference<?>) last.get(reconciler)).set(null);
        SFU.pingOk = true;
        SFU.pingRooms = 2;
        SFU.pingPeers = 5;
        mvc.perform(get("/api/admin/health").header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.spring").value("ok"))
                .andExpect(jsonPath("$.data.database").value("ok"))
                .andExpect(jsonPath("$.data.databaseName").value("flow_capstone_test"))
                .andExpect(jsonPath("$.data.sfu").value("ok"))
                .andExpect(jsonPath("$.data.sfuRooms").value(2))
                .andExpect(jsonPath("$.data.sfuPeers").value(5))
                .andExpect(jsonPath("$.data.lastReconcile").value(nullValue()));

        SFU.pingOk = false;
        mvc.perform(get("/api/admin/health").header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.sfu").value("unreachable"))
                .andExpect(jsonPath("$.data.sfuRooms").value(nullValue()))
                .andExpect(jsonPath("$.data.sfuPeers").value(nullValue()));

        String room = create(host, "管理员不是主持", "hidden-room-pw", 4);
        mvc.perform(get("/api/meeting/" + room + "/stats").header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isForbidden())
                .andExpect(content().string(not(containsString("hidden-room-pw"))));

        mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"adm\",\"password\":\"not-the-admin-password-99\"}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/api/admin/audit").header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(content().string(not(containsString("not-the-admin-password-99"))))
                .andExpect(content().string(not(containsString("hidden-room-pw"))));
    }

    @Test
    void chineseNicknameCanRegisterAndJoin() throws Exception {
        String name = "会".repeat(40);
        register("cnuser", "correct-horse", name);
        MvcResult login = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"cnuser\",\"password\":\"correct-horse\"}"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode data = json.readTree(login.getResponse().getContentAsString()).path("data");
        assertEquals(name, data.path("displayName").asText());
        Session user = new Session(data.path("token").asText(), data.path("userId").asLong());
        String room = create(user, "中文昵称", null, 4);
        String ticket = join(user, room, null).path("ticket").asText();
        assertEquals(name, AdmissionTokens.parse(ADMISSION_SECRET, ticket).name);

        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"toolong\",\"password\":\"correct-horse\",\"displayName\":\"" + "会".repeat(101) + "\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void independentRoomsCanIssueTicketsConcurrently() throws Exception {
        Session a = session("parallel1");
        Session b = session("parallel2");
        String first = create(a, "甲", null, 4);
        String second = create(b, "乙", null, 4);
        ExecutorService workers = Executors.newFixedThreadPool(2);
        try {
            ticketBarrier.gate = new CyclicBarrier(2);
            var one = workers.submit(() -> meetings.join(first, null, a.userId(), "127.0.0.1"));
            var two = workers.submit(() -> meetings.join(second, null, b.userId(), "127.0.0.1"));
            one.get(15, TimeUnit.SECONDS);
            two.get(15, TimeUnit.SECONDS);
            var renewOne = workers.submit(() -> meetings.reissue(first, a.userId()));
            var renewTwo = workers.submit(() -> meetings.reissue(second, b.userId()));
            renewOne.get(15, TimeUnit.SECONDS);
            renewTwo.get(15, TimeUnit.SECONDS);
            assertEquals(2, jdbc.queryForObject("SELECT COUNT(*) FROM admission_ticket WHERE revoked_at IS NOT NULL", Integer.class));
            assertEquals(List.of(1, 1), jdbc.queryForList(
                    "SELECT COUNT(*) FROM admission_ticket WHERE revoked_at IS NULL GROUP BY participant_id", Integer.class));
        } finally {
            ticketBarrier.gate = null;
            workers.shutdownNow();
        }
    }

    @Test
    void reissueBumpsAdmitSeqWithoutTouchingJoinTime() throws Exception {
        Session host = session("fence2");
        String room = create(host, "换票栅栏", null, 4);
        join(host, room, null);
        age(room);
        Timestamp joinTime = jdbc.queryForObject(
                "SELECT join_time FROM meeting_participant WHERE room_id = (SELECT id FROM meeting_room WHERE room_id = ?)",
                Timestamp.class, room);
        long seq = jdbc.queryForObject("SELECT admit_seq FROM meeting_room WHERE room_id = ?", Long.class, room);
        SFU.peers.put(room, 0);
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        SFU.probeEntered = entered;
        SFU.probeRelease = release;
        ExecutorService pool = Executors.newSingleThreadExecutor();
        Future<?> pending = pool.submit(reconciler::reconcileOnce);
        assertTrue(entered.await(5, TimeUnit.SECONDS));
        mvc.perform(post("/api/meeting/ticket").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isOk());
        Timestamp after = jdbc.queryForObject(
                "SELECT join_time FROM meeting_participant WHERE room_id = (SELECT id FROM meeting_room WHERE room_id = ?)",
                Timestamp.class, room);
        long seqAfter = jdbc.queryForObject("SELECT admit_seq FROM meeting_room WHERE room_id = ?", Long.class, room);
        assertEquals(joinTime, after);
        assertTrue(seqAfter > seq);
        release.countDown();
        pending.get(10, TimeUnit.SECONDS);
        pool.shutdown();
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(1, status);
    }

    @Test
    void twoAbsentSnapshotsDoNotEndAndActivityCancelsTheThird() throws Exception {
        Session host = session("restart");
        String room = create(host, "重启", null, 4);
        join(host, room, null);
        age(room);
        SFU.absent = true;
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        Integer still = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(1, still);

        mvc.perform(post("/api/meeting/ticket").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isOk());
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        assertEquals(1, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room));
        mvc.perform(post("/api/meeting/end/" + room).header("Authorization", bearer(host)))
                .andExpect(status().isOk());

        Session other = session("gone");
        String quiet = create(other, "三次缺席", null, 4);
        age(quiet);
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        var third = reconciler.reconcileOnce();
        assertEquals(1, third.getEnded());
        assertEquals(0, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, quiet));
    }

    @Test
    void exhaustedRevokeStaysVisibleAndCompensatesSlowly() throws Exception {
        Session host = session("exhaust");
        String room = create(host, "耗尽", null, 4);
        SFU.closeOk = false;
        mvc.perform(post("/api/meeting/end/" + room).header("Authorization", bearer(host)))
                .andExpect(status().isOk());
        for (int i = 0; i < 8; i++) {
            assertEquals(0, revoker.retryOnce());
        }
        Timestamp failedAt = jdbc.queryForObject(
                "SELECT failed_at FROM media_revoke WHERE room_code = ?", Timestamp.class, room);
        assertTrue(failedAt != null);
        Integer audits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM audit_event WHERE action = 'MEDIA_REVOKE_FAILED' AND room_code = ?",
                Integer.class, room);
        assertEquals(1, audits);
        assertEquals(0, revoker.retryOnce());
        assertEquals(1, revoker.failedOutstanding());
        SFU.closeOk = true;
        assertEquals(1, revoker.compensateAged(0));
        Integer done = jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_revoke WHERE room_code = ? AND done_at IS NOT NULL", Integer.class, room);
        assertEquals(1, done);
        assertEquals(0, revoker.failedOutstanding());
        Integer recovered = jdbc.queryForObject(
                "SELECT COUNT(*) FROM audit_event WHERE action = 'MEDIA_REVOKE_RECOVERED' AND room_code = ?",
                Integer.class, room);
        assertEquals(1, recovered);
    }

    @Test
    void joinCommittedWhileLeaveWaitsIsNotErased() throws Exception {
        Session host = session("lea");
        Session guest = session("joi");
        String room = create(host, "并发离开", null, 4);
        long hostPid = join(host, room, null).path("participantId").asLong();
        long roomDb = jdbc.queryForObject("SELECT id FROM meeting_room WHERE room_id = ?", Long.class, room);
        CountDownLatch atGate = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        meetings.setBeforeLeaveLock(() -> {
            atGate.countDown();
            try {
                if (!release.await(5, TimeUnit.SECONDS)) {
                    throw new IllegalStateException("leave gate timed out");
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        });
        ExecutorService pool = Executors.newSingleThreadExecutor();
        Future<?> leaving = pool.submit(() -> meetings.leave(hostPid, host.userId));
        assertTrue(atGate.await(5, TimeUnit.SECONDS));
        jdbc.update(
                "INSERT INTO meeting_participant(room_id, user_id, guest_name, join_token, join_time, state) VALUES (?,?,?,?,NOW(),'CONNECTED')",
                roomDb, guest.userId, "joi", "manual-join");
        release.countDown();
        leaving.get(10, TimeUnit.SECONDS);
        pool.shutdown();
        assertEquals(1, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room));
        Long still = jdbc.queryForObject(
                "SELECT user_id FROM meeting_participant WHERE room_id = ? AND leave_time IS NULL", Long.class, roomDb);
        assertEquals(guest.userId, still);
        assertFalse(SFU.closed.contains(room));
    }

    @Test
    void twoLeavesWaitingOnTheSameLockEndTheRoomOnce() throws Exception {
        Session host = session("dl-a");
        Session other = session("dl-b");
        String room = create(host, "双离开", null, 4);
        long hostPid = join(host, room, null).path("participantId").asLong();
        long otherPid = join(other, room, null).path("participantId").asLong();
        long roomDb = jdbc.queryForObject("SELECT id FROM meeting_room WHERE room_id = ?", Long.class, room);
        CyclicBarrier barrier = new CyclicBarrier(2);
        meetings.setBeforeLeaveLock(() -> {
            try {
                barrier.await(5, TimeUnit.SECONDS);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        ExecutorService pool = Executors.newFixedThreadPool(2);
        Future<?> first = pool.submit(() -> meetings.leave(hostPid, host.userId));
        Future<?> second = pool.submit(() -> meetings.leave(otherPid, other.userId));
        first.get(10, TimeUnit.SECONDS);
        second.get(10, TimeUnit.SECONDS);
        pool.shutdown();
        assertEquals(0, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room));
        Integer active = jdbc.queryForObject(
                "SELECT COUNT(*) FROM meeting_participant WHERE room_id = ? AND leave_time IS NULL", Integer.class, roomDb);
        assertEquals(0, active);
        Integer migrations = jdbc.queryForObject(
                "SELECT COUNT(*) FROM audit_event WHERE action = 'HOST_MIGRATE' AND room_code = ?", Integer.class, room);
        assertTrue(migrations <= 1);
    }

    @Test
    void delayedUnloadOnlyExpiresTheDisconnectedGeneration() throws Exception {
        Session host = session("refresh");
        Session left = session("closed");
        Session retry = session("retry");
        String room = create(host, "刷新和关页", null, 4);
        long[] seats = new long[3];
        int index = 0;
        for (Session member : java.util.List.of(host, left, retry)) {
            JsonNode joined = join(member, room, null);
            long pid = joined.path("participantId").asLong();
            seats[index++] = pid;
            long gen = verifyTicket(joined.path("joinToken").asText());
            assertEquals(gen, joined.path("unloadGeneration").asLong());
            postPresence("/internal/sfu/peers/connected", room, pid, gen);
            meetings.deferUnload(pid, member.userId, null, gen);
            postPresence("/internal/sfu/peers/disconnected", room, pid, gen);
            assertEquals("DISCONNECTED", stateOf(pid));
        }
        JsonNode back = join(host, room, null);
        assertEquals(seats[0], back.path("participantId").asLong());
        long fresh = verifyTicket(back.path("joinToken").asText());
        postPresence("/internal/sfu/peers/connected", room, seats[0], fresh);
        // A second participant has a new ticket but has not reached the SFU yet.
        assertEquals(seats[2], join(retry, room, null).path("participantId").asLong());
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(25))
                .until(() -> "LEFT".equals(stateOf(seats[1])));
        assertEquals("CONNECTED", stateOf(seats[0]));
        assertEquals("DISCONNECTED", stateOf(seats[2]));
        assertEquals(host.userId, meetings.getRoom(room).getHostId().longValue());
    }

    @Test
    void sameGenerationDisconnectIsTerminal() throws Exception {
        Session host = session("ord");
        String room = create(host, "乱序", null, 4);
        JsonNode joined = join(host, room, null);
        long pid = joined.path("participantId").asLong();
        long gen = verifyTicket(joined.path("joinToken").asText());
        postPresence("/internal/sfu/peers/connected", room, pid, gen);
        assertEquals("CONNECTED", stateOf(pid));
        postPresence("/internal/sfu/peers/disconnected", room, pid, gen);
        assertEquals("DISCONNECTED", stateOf(pid));
        postPresence("/internal/sfu/peers/connected", room, pid, gen);
        assertEquals("DISCONNECTED", stateOf(pid));

        postPresence("/internal/sfu/peers/disconnected", room, pid, gen);
        postPresence("/internal/sfu/peers/connected", room, pid, gen);
        assertEquals("DISCONNECTED", stateOf(pid));

        MvcResult again = mvc.perform(post("/api/meeting/ticket").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        long gen2 = verifyTicket(json.readTree(again.getResponse().getContentAsString()).path("data").path("joinToken").asText());
        assertTrue(gen2 > gen);
        postPresence("/internal/sfu/peers/connected", room, pid, gen2);
        assertEquals("CONNECTED", stateOf(pid));
        postPresence("/internal/sfu/peers/disconnected", room, pid, gen);
        assertEquals("CONNECTED", stateOf(pid));
        postPresence("/internal/sfu/peers/disconnected", room, pid, gen2);
        assertEquals("DISCONNECTED", stateOf(pid));
        postPresence("/internal/sfu/peers/connected", room, pid, gen2);
        assertEquals("DISCONNECTED", stateOf(pid));
    }

    @Test
    void disconnectBeforeConnectIsTerminalForThatGeneration() throws Exception {
        Session host = session("early");
        String room = create(host, "先断", null, 4);
        JsonNode joined = join(host, room, null);
        long pid = joined.path("participantId").asLong();
        long gen = verifyTicket(joined.path("joinToken").asText());
        assertEquals("AUTHORIZED", stateOf(pid));
        postPresence("/internal/sfu/peers/disconnected", room, pid, gen);
        postPresence("/internal/sfu/peers/connected", room, pid, gen);
        assertEquals("DISCONNECTED", stateOf(pid));

        MvcResult again = mvc.perform(post("/api/meeting/ticket").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        long gen2 = verifyTicket(json.readTree(again.getResponse().getContentAsString()).path("data").path("joinToken").asText());
        postPresence("/internal/sfu/peers/connected", room, pid, gen2);
        assertEquals("CONNECTED", stateOf(pid));
    }

    @Test
    void revokeRowIsDurableBeforeTheSfuCallReturns() throws Exception {
        Session host = session("outbox");
        String room = create(host, "outbox", null, 4);
        SFU.closeEntered = new CountDownLatch(1);
        SFU.closeRelease = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        Future<MvcResult> pending = pool.submit(() -> mvc.perform(post("/api/meeting/end/" + room)
                        .header("Authorization", bearer(host)))
                .andReturn());
        assertTrue(SFU.closeEntered.await(5, TimeUnit.SECONDS));
        Integer status = jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room);
        assertEquals(0, status);
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_revoke WHERE room_code = ?", Integer.class, room);
        assertTrue(rows >= 1, "the revoke row must exist before the SFU call finishes");
        SFU.closeRelease.countDown();
        pending.get(5, TimeUnit.SECONDS);
        pool.shutdown();
    }

    @Test
    void revokeRowRollsBackWithTheBusinessTransaction() {
        Session host = sessionQuiet("rb");
        String room = createQuiet(host, "回滚");
        meetings.setAfterRevokeEnqueue(() -> {
            throw new IllegalStateException("boom");
        });
        assertThrows(IllegalStateException.class, () -> meetings.end(room, host.userId));
        assertEquals(1, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room));
        assertEquals(0, revokeCount(room));
        assertFalse(SFU.closed.contains(room));
    }

    @Test
    void committedRevokeIsClosedByARebuiltWorker() {
        Session host = sessionQuiet("gap");
        String room = createQuiet(host, "窗口");
        meetings.setSkipMediaDispatch(true);
        meetings.end(room, host.userId);
        assertEquals(0, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room));
        assertEquals(1, revokeCount(room));
        assertFalse(SFU.closed.contains(room));
        com.txhy.meeting.service.MediaRevoker rebuilt = new com.txhy.meeting.service.MediaRevoker(jdbc, SFU, auditService, true, 600);
        assertEquals(1, rebuilt.retryOnce());
        assertTrue(SFU.closed.contains(room));
        assertEquals(1, doneCount(room));
    }

    @Test
    void lostAckIsRetriedAndRemainsIdempotent() {
        Session host = sessionQuiet("ack");
        String room = createQuiet(host, "确认");
        revoker.setDropAck(true);
        meetings.end(room, host.userId);
        assertEquals(1, revokeCount(room));
        assertEquals(1, SFU.closed.size());
        revoker.setDropAck(false);
        assertEquals(1, revoker.retryOnce());
        assertEquals(1, doneCount(room));
        assertEquals(2, SFU.closed.size());
        assertEquals(0, revoker.retryOnce());
        assertEquals(2, SFU.closed.size());
    }

    @Test
    void twoWorkersCanSettleTheSameRevoke() throws Exception {
        Session host = sessionQuiet("dup");
        String room = createQuiet(host, "重复");
        meetings.setSkipMediaDispatch(true);
        meetings.end(room, host.userId);
        SFU.closeEntered = new CountDownLatch(2);
        SFU.closeRelease = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        Future<Integer> first = pool.submit(revoker::retryOnce);
        Future<Integer> second = pool.submit(revoker::retryOnce);
        assertTrue(SFU.closeEntered.await(5, TimeUnit.SECONDS));
        SFU.closeRelease.countDown();
        assertEquals(1, first.get(5, TimeUnit.SECONDS) + second.get(5, TimeUnit.SECONDS));
        pool.shutdown();
        assertEquals(1, doneCount(room));
        assertEquals(2, SFU.closed.size());
    }

    @Test
    void memberLeaveAndLastLeaveAndReconcileAllQueueRevokes() {
        Session host = sessionQuiet("hostq");
        Session guest = sessionQuiet("guestq");
        String room = createQuiet(host, "离开");
        long hostPid = joinQuiet(host, room);
        long guestPid = joinQuiet(guest, room);
        meetings.setSkipMediaDispatch(true);
        meetings.leave(guestPid, guest.userId);
        assertEquals(1, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room));
        Long queuedGuest = jdbc.queryForObject(
                "SELECT participant_id FROM media_revoke WHERE room_code = ? AND done_at IS NULL", Long.class, room);
        assertEquals(guestPid, queuedGuest);
        assertTrue(SFU.dropped.isEmpty());
        assertEquals(1, revoker.retryOnce());
        assertEquals(1, SFU.dropped.size());

        meetings.leave(hostPid, host.userId);
        assertEquals(0, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room));
        Integer roomRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_revoke WHERE room_code = ? AND participant_id IS NULL AND done_at IS NULL",
                Integer.class, room);
        assertEquals(1, roomRows);
        assertFalse(SFU.closed.contains(room));
        assertEquals(1, revoker.retryOnce());
        assertTrue(SFU.closed.contains(room));

        Session idle = sessionQuiet("idleq");
        String quiet = createQuiet(idle, "对账");
        joinQuiet(idle, quiet);
        age(quiet);
        SFU.peers.put(quiet, 0);
        assertEquals(0, reconciler.reconcileOnce().getEnded());
        assertEquals(1, reconciler.reconcileOnce().getEnded());
        assertEquals(0, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, quiet));
        assertFalse(SFU.closed.contains(quiet));
        assertEquals(1, revokeCount(quiet));
        assertEquals(1, revoker.retryOnce());
        assertTrue(SFU.closed.contains(quiet));
    }

    @Test
    void failedCloseStaysPendingUntilRetry() throws Exception {
        Session host = sessionQuiet("failq");
        String room = createQuiet(host, "失败");
        SFU.closeOk = false;
        meetings.end(room, host.userId);
        assertEquals(1, revokeCount(room));
        assertEquals(0, doneCount(room));
        SFU.closeOk = true;
        assertEquals(1, revoker.retryOnce());
        assertEquals(1, doneCount(room));
    }

    @Test
    void oldDoneRevokesArePurged() {
        jdbc.update("INSERT INTO media_revoke(room_code, done_at) VALUES ('aged-revoke', DATE_SUB(NOW(), INTERVAL 8 DAY))");
        jdbc.update("INSERT INTO media_revoke(room_code, done_at) VALUES ('fresh-revoke', NOW())");
        revoker.compensateAged(0);
        assertEquals(0, jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_revoke WHERE room_code = 'aged-revoke'", Integer.class));
        assertEquals(1, jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_revoke WHERE room_code = 'fresh-revoke'", Integer.class));
    }

    private Session sessionQuiet(String username) {
        try {
            return session(username);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private String createQuiet(Session host, String name) {
        try {
            return create(host, name, null, 4);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private long joinQuiet(Session user, String room) {
        try {
            return join(user, room, null).path("participantId").asLong();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private int revokeCount(String room) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_revoke WHERE room_code = ? AND done_at IS NULL", Integer.class, room);
        return count == null ? 0 : count;
    }

    private int doneCount(String room) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_revoke WHERE room_code = ? AND done_at IS NOT NULL", Integer.class, room);
        return count == null ? 0 : count;
    }

    private long verifyTicket(String ticket) throws Exception {
        MvcResult verified = mvc.perform(post("/internal/sfu/admissions/verify").header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + ticket + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return json.readTree(verified.getResponse().getContentAsString()).path("gen").asLong();
    }

    private void postPresence(String path, String room, long pid, long gen) throws Exception {
        mvc.perform(post(path).header("X-Flow-Internal", INTERNAL)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"room\":\"" + room + "\",\"pid\":" + pid + ",\"gen\":" + gen + "}"))
                .andExpect(status().isOk());
    }

    private String stateOf(long pid) {
        return jdbc.queryForObject("SELECT state FROM meeting_participant WHERE id = ?", String.class, pid);
    }

    private void age(String room) {
        jdbc.update("UPDATE meeting_room SET start_time = DATE_SUB(NOW(), INTERVAL 30 MINUTE) WHERE room_id = ?", room);
        jdbc.update("""
                UPDATE meeting_participant
                SET join_time = DATE_SUB(NOW(), INTERVAL 30 MINUTE), connected_at = NULL, disconnected_at = NULL
                WHERE room_id = (SELECT id FROM meeting_room WHERE room_id = ?)
                """, room);
    }

    private static Runnable racer(CyclicBarrier barrier, MeetingService meetings, String room, long userId,
                                  AtomicInteger ok, AtomicInteger full, AtomicReference<Throwable> failure) {
        return () -> {
            try {
                barrier.await(5, TimeUnit.SECONDS);
                meetings.join(room, null, userId, "127.0.0.1");
                ok.incrementAndGet();
            } catch (ApiException ex) {
                if (ex.getStatus() == 400) {
                    full.incrementAndGet();
                } else {
                    failure.set(ex);
                }
            } catch (Throwable ex) {
                failure.set(ex);
            }
        };
    }

    private Session session(String username) throws Exception {
        register(username, "correct-horse", username);
        MvcResult result = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\"}"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode data = json.readTree(result.getResponse().getContentAsString()).path("data");
        return new Session(data.path("token").asText(), data.path("userId").asLong());
    }

    private void register(String username, String password, String displayName) throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"" + password + "\",\"displayName\":\"" + displayName + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.password").doesNotExist());
    }

    private String create(Session host, String name, String password, int max) throws Exception {
        String body = password == null
                ? "{\"roomName\":\"" + name + "\",\"maxParticipants\":" + max + "}"
                : "{\"roomName\":\"" + name + "\",\"password\":\"" + password + "\",\"maxParticipants\":" + max + "}";
        MvcResult result = mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.password").doesNotExist())
                .andReturn();
        return json.readTree(result.getResponse().getContentAsString()).path("data").path("roomId").asText();
    }

    private JsonNode join(Session user, String room, String password) throws Exception {
        String body = password == null
                ? "{\"roomId\":\"" + room + "\"}"
                : "{\"roomId\":\"" + room + "\",\"password\":\"" + password + "\"}";
        MvcResult result = mvc.perform(post("/api/meeting/join").header("Authorization", bearer(user))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk())
                .andReturn();
        return json.readTree(result.getResponse().getContentAsString()).path("data");
    }

    private static String bearer(Session session) {
        return "Bearer " + session.token;
    }

    private record Session(String token, long userId) {
    }

    static final class FakeSfu implements SfuGateway {
        volatile boolean reachable = true;
        volatile boolean closeOk = true;
        volatile boolean dropOk = true;
        volatile boolean pingOk = true;
        volatile boolean absent = false;
        volatile int pingRooms;
        volatile int pingPeers;
        volatile CountDownLatch probeEntered;
        volatile CountDownLatch probeRelease;
        final Map<String, Integer> peers = new ConcurrentHashMap<>();
        final List<String> closed = new ArrayList<>();
        final List<String> dropped = new ArrayList<>();

        volatile CountDownLatch closeEntered;
        volatile CountDownLatch closeRelease;

        void reset() {
            reachable = true;
            closeOk = true;
            dropOk = true;
            pingOk = true;
            absent = false;
            pingRooms = 0;
            pingPeers = 0;
            probeEntered = null;
            probeRelease = null;
            closeEntered = null;
            closeRelease = null;
            peers.clear();
            closed.clear();
            dropped.clear();
        }

        @Override
        public SfuSnapshot probeRoom(String roomCode) {
            CountDownLatch entered = probeEntered;
            CountDownLatch release = probeRelease;
            if (entered != null) {
                entered.countDown();
                if (release != null) {
                    try {
                        release.await(5, TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return SfuSnapshot.down();
                    }
                }
            }
            if (!reachable) {
                return SfuSnapshot.down();
            }
            if (absent) {
                return SfuSnapshot.notInMemory();
            }
            return SfuSnapshot.of(peers.getOrDefault(roomCode, 0));
        }

        @Override
        public boolean closeRoom(String roomCode) {
            synchronized (this) {
                closed.add(roomCode);
            }
            CountDownLatch entered = closeEntered;
            CountDownLatch release = closeRelease;
            if (entered != null) {
                entered.countDown();
                if (release != null) {
                    try {
                        if (!release.await(5, TimeUnit.SECONDS)) {
                            return false;
                        }
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return false;
                    }
                }
            }
            return closeOk;
        }

        @Override
        public synchronized boolean dropParticipant(String roomCode, long participantId, long generation) {
            dropped.add(roomCode + ":" + participantId + ":" + generation);
            return dropOk;
        }

        @Override
        public SfuHealth ping() {
            if (!pingOk) {
                return new SfuHealth(false, null, null);
            }
            return new SfuHealth(true, pingRooms, pingPeers);
        }
    }
}
