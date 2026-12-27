import { enqueueFlowAction } from "./enqueue-flow-action"
import { enqueueHandoffReentry } from "./enqueue-handoff-reentry"
import { enqueueMessage } from "./enqueue-message"
import { processPendingMessages } from "./process-messages"
import { automatedResponseService as utils } from "./utils"

export const automatedResponseService = {
  ...utils,
  enqueue: enqueueMessage,
  enqueueFlowAction,
  enqueueHandoffReentry,
  process: processPendingMessages,
}

// The one entry point for queueing a `processAutomatedResponse` job: the live
// inbound path and the CB-76 unanswered-message sweep must build the same job
// id, dedupe key and SimpleQueue entry.
export { getKey as getAutomatedResponseQueueKey } from "./constants"
export { enqueueAutomatedResponseJob } from "./enqueue-job"
export { isKeywordMediaFileType } from "./keyword-match"
export { replyByOutboundAutomatedResponse } from "./process-outbound-message"
