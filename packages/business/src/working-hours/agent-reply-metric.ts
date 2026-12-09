import type { ContactInboxModel } from "@inboxos.io/database/types"
import { emit } from "@inboxos.io/event-bus"
import { aiPauseService } from "../ai-pause/service"
import { conversationService } from "../conversation/service"
import { logger } from "../logger"
import { workspaceService } from "../workspace/service"
import { workingSecondsBetween } from "./duration"
import { resolveMeasuredFrom } from "./measure"
import { workingHoursService } from "./service"
import { resolveWorkingHoursTimezone } from "./timezone"

type ReplySender = { kind: "agent"; userId: string } | { kind: "other" }

/**
 * Closes the conversation's human-reply window once the reply has been
 * enqueued, and for a human agent emits `agent:replied` with the measured
 * seconds (plan D8). Channel-agnostic. Never rejects: the message is already
 * queued, so a failure here is logged (`err`) and the send still succeeds.
 *
 * A reply by a workspace member also pauses the AI agent for the configured
 * window (and skips the turn's pending draft) — this is the inbox-send side of
 * the staff-reply rule; the channel-echo side lives in the worker's
 * `received-message` handler. A bot/AI send never reaches it (`sender.kind`).
 */
export async function recordAgentReply(props: {
  conversationId: string
  workspaceId: string
  contactInbox: Pick<ContactInboxModel, "contactId" | "channel" | "inboxId">
  at: Date
  sender: ReplySender
  eventId: string
}): Promise<void> {
  const { conversationId, workspaceId, contactInbox, at, sender, eventId } =
    props
  try {
    // Before the awaiting-window claim below, which returns early when the
    // window was not open: the AI pause does not depend on that window.
    if (sender.kind === "agent") {
      await aiPauseService.recordStaffReply({
        workspaceId,
        conversationId,
        pausedByUserId: sender.userId,
        at,
      })
    }

    const claim = await conversationService.markAgentReplied({
      id: conversationId,
      workspaceId,
      at,
    })
    if (
      sender.kind !== "agent" ||
      !claim ||
      claim.closedAwaitingSince === null
    ) {
      return
    }

    const measuredFrom = resolveMeasuredFrom({
      closedAwaitingSince: claim.closedAwaitingSince,
      assignedUserId: claim.assignedUserId,
      // `at` is captured before the row exists; an assignment that landed
      // after it must not push the start past the reply instant.
      assignedUserAt:
        claim.assignedUserAt && claim.assignedUserAt <= at
          ? claim.assignedUserAt
          : null,
      adminId: sender.userId,
    })
    const responseSeconds = Math.max(
      0,
      Math.floor((at.getTime() - measuredFrom.getTime()) / 1000),
    )

    const [schedule, workspace] = await Promise.all([
      workingHoursService.findForAgent({ workspaceId, userId: sender.userId }),
      workspaceService.find({ where: { id: workspaceId } }),
    ])
    // Already whole, non-negative seconds.
    const workingResponseSeconds = schedule
      ? workingSecondsBetween({
          from: measuredFrom,
          to: at,
          intervals: schedule.intervals,
          timezone: resolveWorkingHoursTimezone(
            workspace ?? { id: workspaceId },
          ),
          dateOverrides: await workingHoursService.findDateOverridesFor({
            workspaceId,
            workingHoursId: schedule.workingHoursId,
            from: measuredFrom,
            to: at,
          }),
        })
      : null

    // Not awaited (best-effort, off the send path), but an async rejection
    // must be logged rather than become an unhandled rejection.
    Promise.resolve(
      emit("analytics:dashboard", {
        eventType: "agent:replied",
        eventId,
        workspaceId,
        conversationId,
        contactId: contactInbox.contactId,
        adminId: sender.userId,
        occurredAt: at,
        awaitingSince: claim.closedAwaitingSince,
        measuredFrom,
        responseSeconds,
        workingResponseSeconds,
        workingHoursId: schedule?.workingHoursId ?? null,
        slaTargetSeconds: claim.slaTargetSeconds ?? null,
        slaMet: claim.slaDueAt
          ? at.getTime() <= claim.slaDueAt.getTime()
          : null,
        isFirstResponse: claim.isFirstResponse,
        channel: contactInbox.channel,
        inboxId: contactInbox.inboxId,
      }),
    ).catch((err: unknown) => {
      logger.error(
        { err, workspaceId, conversationId, eventId },
        "Failed to emit agent:replied",
      )
    })
  } catch (err) {
    logger.error(
      { err, workspaceId, conversationId, eventId },
      "Failed to record agent reply after enqueue",
    )
  }
}
