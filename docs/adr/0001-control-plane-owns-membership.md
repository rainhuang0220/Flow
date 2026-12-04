# Spring owns membership and the SFU owns media

Flow keeps two authorities because a meeting's business state and its RTP forwarding do not share a transaction. Spring and `flow_capstone` decide users, seats, host succession, and whether a room has ended. The Go SFU decides sockets and tracks. A browser cannot enter the SFU with a room id alone. It presents an admission ticket, and the SFU asks Spring to consume it.

The historical schema `txhy_meeting` stays where it is. New work uses `flow_capstone`, and tests use `flow_capstone_test`. Importing the old plaintext rows would have mixed an unhashed password store into the new one.

WebRTC transport encryption is DTLS-SRTP between each browser and the SFU. That is not end-to-end encryption, and Flow does not claim that it is.
