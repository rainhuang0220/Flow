package com.txhy.meeting.service;

public interface SfuGateway {
    SfuSnapshot probeRoom(String roomCode);

    boolean closeRoom(String roomCode);

    /** Drop one participant generation. True when the SFU accepted the request. */
    boolean dropParticipant(String roomCode, long participantId, long generation);

    /**
     * Push one floor and screen snapshot. A null holder means nobody.
     * The default accepts it so a test double that does not care about grants
     * still lets an open meeting finish.
     */
    default GrantPush pushGrant(String roomCode, String mode, Long floorPid, long floorGen,
                                Long screenPid, long screenGen) {
        return GrantPush.APPLIED;
    }

    default GrantPush pushGrant(String roomCode, String mode, Long floorPid, long floorGen,
                                Long screenPid, long screenGen, boolean interactionPaused, Long hostPid) {
        return pushGrant(roomCode, mode, floorPid, floorGen, screenPid, screenGen);
    }

    SfuHealth ping();

    /**
     * {@code absent} is a confirmed 404: the SFU process has no room object.
     * That is not the same as a live room whose peer count is zero.
     */
    record SfuSnapshot(boolean reachable, int peers, boolean absent) {
        public static SfuSnapshot down() {
            return new SfuSnapshot(false, 0, false);
        }

        public static SfuSnapshot of(int peers) {
            return new SfuSnapshot(true, peers, false);
        }

        public static SfuSnapshot notInMemory() {
            return new SfuSnapshot(true, 0, true);
        }
    }

    record SfuHealth(boolean reachable, Integer rooms, Integer peers) {
    }
}
