# Flow

Flow is a voice-first meeting for a person or a small team who host it themselves.

## Language

**Meeting**:
A live conversation in one room. An immediate meeting starts at creation. A scheduled meeting starts on the first successful join at or after its scheduled time. The host can end either meeting, and reconciliation can end an idle room. The last participant leaving ends the meeting unless it was scheduled and the host has never joined. In that case the room stays open for the host through the idle window after departure.
_Avoid_: Call, session, conference

**Scheduled meeting**:
A room reserved for a future time. The host can invite friends or cancel it before it starts. Accepting adds it to My Meetings without occupying a seat.

**Whiteboard**:
A shared drawing surface in a live meeting. The media room keeps strokes and text for late joiners and reconnects. Closing the panel keeps the content, ending the meeting discards it.

**Room**:
The durable record of a meeting, addressed by a 9-digit room id.
_Avoid_: Channel, space

**Host**:
The participant who can end the meeting and read its attendance stats. Host is not the same thing as a system administrator.
_Avoid_: Owner, admin, moderator

**Participant**:
A logged-in user who has joined a room. Joining occupies a seat. Creating a room does not.
_Avoid_: Guest, member, user

**Admission ticket**:
A 90-second credential that lets one participant open one SFU socket. A signature alone does not admit them.
_Avoid_: Join token as a synonym for a JWT, password

**Control plane**:
Spring Boot and MySQL. They decide who the user is, whether the room is active, and who the host is.
_Avoid_: Backend as a name for the SFU

**Media plane**:
The Go SFU. It decides which peer sockets and RTP tracks exist. It does not decide membership.
_Avoid_: Signaling server as a name for the whole product

**Invite link**:
A URL that opens the room for someone who is already logged in, or who will log in and return there.
_Avoid_: Guest link
