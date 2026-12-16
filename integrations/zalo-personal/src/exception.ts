import { IntegrationException, SdkException } from "@inboxos.io/sdk"

export class ZaloPersonalAPIException extends IntegrationException {
  override readonly httpStatusCode: number
  readonly retryAfterSeconds?: number
  readonly refreshCooldownUntil?: string

  constructor(
    message: string,
    httpStatusCode = 500,
    meta?: { retryAfterSeconds?: number; refreshCooldownUntil?: string },
  ) {
    super(message, "zaloPersonalAPIException")
    this.httpStatusCode = httpStatusCode
    this.retryAfterSeconds = meta?.retryAfterSeconds
    this.refreshCooldownUntil = meta?.refreshCooldownUntil
  }
}

export class ZaloPersonalWebhookException extends SdkException {
  constructor(message: string) {
    super(message, "zaloPersonalWebhookException")
  }
}

export class ZaloPersonalException extends SdkException {
  constructor(message: string) {
    super(message, "zaloPersonalException")
  }
}
