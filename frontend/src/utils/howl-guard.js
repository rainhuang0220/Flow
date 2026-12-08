// Feature-frame guard used by MeetingPage. The sample-rate suppressor
// lives in feedback-suppressor.js; push() only reports its decision.

import { createFeedbackSuppressor } from './feedback-suppressor.js'

export function createHowlGuard(options = {}) {
  const suppressor = createFeedbackSuppressor(options)
  return {
    push(features, dtMs = 100) {
      return suppressor.push(features, dtMs)
    }
  }
}
