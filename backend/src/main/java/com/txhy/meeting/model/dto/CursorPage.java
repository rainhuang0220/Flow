package com.txhy.meeting.model.dto;

import java.util.List;

public record CursorPage<T>(List<T> items, String nextCursor, int limit) {
}
