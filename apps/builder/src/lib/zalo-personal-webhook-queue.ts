import {
  enqueueIntegrationJob,
  IntegrationJobAction,
  type IntegrationJobData,
  integrationQueue,
} from "@inboxos.io/worker-config"

export type ZaloPersonalWebhookQueue = {
  add: (
    name: string,
    payload: IntegrationJobData,
    opts?: Parameters<typeof enqueueIntegrationJob>[1],
  ) => Promise<unknown>
}

/**
 * Hàng đợi mà webhook Zalo Personal dùng. Tin nhắn và echo đi thẳng vào hàng
 * đợi `integration` như trước; riêng sự kiện nhóm đi qua `enqueueIntegrationJob`
 * để nhận mức ưu tiên và chính sách thử lại đã khai báo cho nó (nếu không nó
 * sẽ chen trước câu trả lời cho khách).
 */
export const createZaloPersonalWebhookQueue = (): ZaloPersonalWebhookQueue => ({
  add: (name, payload, opts) =>
    name === IntegrationJobAction.zaloPersonalGroupEvent
      ? enqueueIntegrationJob(payload, opts)
      : integrationQueue.add(name, payload, opts),
})
