package com.txhy.meeting.service;

/** What the SFU said about one grant snapshot. */
public enum GrantPush {
    /** The snapshot is the one the SFU now enforces, or it matched what it already had. */
    APPLIED,
    /** An older snapshot arrived after a newer one. It must not be retried as a failure. */
    STALE,
    /** The SFU did not accept it. The row stays pending. */
    FAILED
}
