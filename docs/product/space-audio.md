# Same-room playback

A Mac and a Windows laptop in one physical room, plus people elsewhere, will howl if every device plays the remote mix. `spaceAudioPlan` is the explicit plan for that. It is not automatic room detection, and it is not microphone-array processing.

The meeting UI does not call this plan. Open meetings and hosted meetings are unchanged, including hosted floor and free discussion.

## A sustained tone is only a suspicion

The meeting page can show a howl warning from `createFeedbackRisk`. That warning uses the local microphone spectrum and the spectrum of remote audio that is actually playing. It looks for a narrow peak that stays on one frequency and is either growing or already loud. It does not read an IP address, a LAN, or an account. A matching tone is not proof that two devices are in one room, and it does not describe every kind of echo. The howl guard's gain and notches stay as they were; the warning does not follow the ducked flag, and it does not turn a microphone or a speaker off by itself.

## A space is a list someone wrote

`frontend/src/utils/space-audio.js` exports `spaceAudioPlan({ selfId, memberIds, spaces })`.

Each space is `{ id, memberIds, primaryId }`. It exists only when those member ids were put in it. The plan does not read an IP address, a LAN, or which account is signed in. Passing `ip` does not group anyone.

An empty `memberIds` list is ignored. A member named in two spaces stays in the first space that lists them. The later space does not include them.

If `primaryId` is missing or is not one of that space's member ids, the primary is the first member id in the space. A meeting UI that later shows this must show that primary. It must not hide the fallback.

## What the plan returns

| Field | Meaning |
| --- | --- |
| `playRemote` | True for the primary of self's space, and for anyone who is not in a space. False for the other members of that space. |
| `publishMic` | Always `'unchanged'`. No microphone is turned off. |
| `receiveFrom` | Who self subscribes to, in `memberIds` order. Never self. Never another member of the same space. Everyone outside that space is included, including members of other spaces. |

Someone with no space receives everyone except self and may play remote audio. People outside a space still hear the publishers inside it. Two members of one space do not receive each other. That mix-minus is a subscription list. It is not an SFU decode, and it is not a per-subscriber re-encode.

With no spaces, everyone hears everyone and everyone may play audio.

Mac and Windows in `room-1`, Mac primary, phone in no space:

| Member | Plays remote audio | Receives |
| --- | --- | --- |
| Mac | yes | phone |
| Windows | no | phone |
| Phone | yes | Mac, Windows |

Changing `primaryId` to Windows flips who plays. Mac and Windows still do not receive each other.

## What this does not fix

This does not fix echo between two different rooms. It only stops a loop inside a group the user marked.
