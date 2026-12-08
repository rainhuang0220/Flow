// Fake directory payloads for A. No avatars, passwords, or third-user rows.
export const friendDirectoryFixture = {
  friends: [
    { friendshipId: 11, status: 'ACCEPTED', username: 'bob', displayName: 'Bob', direction: 'friend' }
  ],
  inbound: [
    { friendshipId: 12, status: 'PENDING', username: 'dee', displayName: 'Dee', direction: 'inbound' }
  ],
  outbound: [
    { friendshipId: 13, status: 'PENDING', username: 'gio', displayName: 'Gio', direction: 'outbound' }
  ]
}

export const inviteFixture = {
  id: 41,
  status: 'PENDING',
  enterable: true,
  roomId: '123456789',
  roomName: '会前',
  hasPassword: true,
  joinPath: '/meeting/123456789',
  inviterUsername: 'ada',
  inviteeUsername: 'bob',
  clientRequestId: 'req-1',
  createdAt: '2026-12-09T10:00:00'
}

export const inboxFixture = {
  items: [
    {
      kind: 'friend_request',
      id: 12,
      status: 'PENDING',
      username: 'dee',
      displayName: 'Dee',
      roomId: null,
      roomName: null,
      hasPassword: null,
      joinPath: null,
      enterable: false,
      createdAt: '2026-12-09T10:01:00'
    },
    {
      kind: 'meeting_invite',
      id: 41,
      status: 'PENDING',
      username: 'ada',
      displayName: 'Ada',
      roomId: '123456789',
      roomName: '会前',
      hasPassword: true,
      joinPath: '/meeting/123456789',
      enterable: true,
      createdAt: '2026-12-09T10:02:00'
    }
  ],
  nextCursor: 'in|2026-12-09T10:01:00|friend_request|12',
  limit: 20
}

export const historyFixture = {
  meetings: [
    { roomId: '111222333', roomName: '旧会', status: 0 }
  ],
  contacts: [
    { friendshipId: 11, username: 'bob', displayName: 'Bob' }
  ],
  created: {
    roomId: '987654321',
    roomName: '续会',
    hasPassword: false,
    joinPath: '/meeting/987654321',
    replayed: false,
    invitations: [{ ...inviteFixture, id: 42, roomId: '987654321', roomName: '续会', hasPassword: false, joinPath: '/meeting/987654321' }]
  }
}
