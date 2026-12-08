// One generation for mic open and close. A close started while open is awaiting
// makes that open stale, so its completion cannot turn the microphone back on.

export function createAudioGate() {
  let generation = 0
  return {
    open() {
      generation += 1
      return generation
    },
    close() {
      generation += 1
      return generation
    },
    current(token) {
      return token === generation
    }
  }
}
