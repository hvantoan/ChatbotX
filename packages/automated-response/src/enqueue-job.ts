import { simpleQueue } from "@inboxos.io/redis"
import { AIJobAction, aiAgentQueue } from "@inboxos.io/worker-config"
import { automatedResponseJobId, getKey } from "./constants"

/**
 * Queues one contact message for the automated-response pipeline.
 *
 * Two writes make one enqueue, and both are needed: the BullMQ job does the
 * work, and the per-conversation SimpleQueue entry is the list
 * `processPendingMessages` reads its message ids from — a job without the list
 * entry finds nothing to answer.
 *
 * Shared by the live inbound path ({@link enqueueMessage}) and the CB-76
 * unanswered-message sweep, so the job id, dedupe key and SimpleQueue contract
 * have exactly one implementation. Callers own their own error handling: the
 * live path logs and swallows, the sweep logs and keeps its dedupe marker.
 */
export const enqueueAutomatedResponseJob = async (props: {
  conversationId: string
  contactInboxId: string
  messageId: string
  /** Delay before the job runs: the smart-response delay live, 0 for the sweep. */
  delayMs: number
  /** BullMQ deduplication ttl: how long the same enqueue folds into this job. */
  dedupeTtlMs: number
  /** How long the message id stays in the SimpleQueue list, in seconds. */
  messageQueueTtlSeconds: number
}): Promise<void> => {
  const key = getKey(props)

  await Promise.all([
    aiAgentQueue.add(
      AIJobAction.processAutomatedResponse,
      {
        type: AIJobAction.processAutomatedResponse,
        data: {
          conversationId: props.conversationId,
          contactInboxId: props.contactInboxId,
          messageId: props.messageId,
        },
      },
      {
        deduplication: {
          id: key,
          ttl: props.dedupeTtlMs,
          extend: true,
          replace: true,
        },
        delay: props.delayMs,
        jobId: automatedResponseJobId(props.messageId),
      },
    ),
    simpleQueue.enqueue(key, props.messageId, props.messageQueueTtlSeconds),
  ])
}
