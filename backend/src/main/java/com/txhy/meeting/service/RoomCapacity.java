package com.txhy.meeting.service;

/**
 * Three different ceilings. They are not interchangeable.
 *
 * <p>The config ceiling is what the create request will parse: 2–50.
 * The product will admit a hosted room across that whole range.
 * A local hosted run of one speaker and 199 listeners is a measurement,
 * not this number, and {@code max_peers: 500} is only an SFU setting.
 *
 * <p>Free discussion forwards every publisher. The full-mesh loadtest passed
 * at 20. Product support for open is that verified size. Creating an open
 * room, joining one, or switching a hosted room back to open cannot admit
 * a 21st person, even when the stored room maximum is higher.
 */
public final class RoomCapacity {
    public static final int CONFIG_MIN = 2;
    public static final int CONFIG_MAX = 50;
    public static final int OPEN_VERIFIED = 20;
    public static final int HOSTED_PRODUCT_MAX = CONFIG_MAX;
    public static final String OPEN_VERIFIED_MESSAGE = "自由讨论已验证的人数上限是 20";

    private RoomCapacity() {
    }

    public static int defaultMax(String mode) {
        return "hosted".equals(mode) ? HOSTED_PRODUCT_MAX : OPEN_VERIFIED;
    }
}
