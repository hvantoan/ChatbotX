import {
  type EchoOrigin,
  echoOrigins,
  type IncomingMessage,
} from "@inboxos.io/sdk"

/**
 * Only a first-party/unclassified native-app echo is a human reply that closes
 * the waiting window. Third-party app echoes and Business-AI (Meta AI) standby
 * echoes (`keepUnread`) are not the page owner's human agent answering.
 */
export const isHumanNativeAppEcho = (props: {
  incomingMessage: IncomingMessage
  keepUnread?: boolean
  echoOrigin?: EchoOrigin | null
}): boolean =>
  props.incomingMessage.messageType === "outgoing" &&
  !props.keepUnread &&
  props.echoOrigin !== echoOrigins.enum.thirdParty

/**
 * Whether a freshly stored message is a workspace member's reply arriving as a
 * channel echo, which pauses the AI for the configured window.
 *
 * The author is decided by origin, not by text: an echo of one of our own sends
 * is a bot/AI message (or a staff send already recorded by `createOutgoing`), a
 * third-party app or Business-AI echo is not the owner's agent, and an inbound
 * contact message is never a staff reply.
 */
export const shouldPauseAiForStaffEcho = (props: {
  inbound: boolean
  isOwnSendEcho: boolean
  incomingMessage: IncomingMessage
  keepUnread?: boolean
  echoOrigin?: EchoOrigin | null
  /** A bulk-imported historical message is evidence, not a live staff reply. */
  isHistoryIngest?: boolean
}): boolean =>
  !(props.inbound || props.isOwnSendEcho || props.isHistoryIngest) &&
  isHumanNativeAppEcho({
    incomingMessage: props.incomingMessage,
    keepUnread: props.keepUnread,
    echoOrigin: props.echoOrigin,
  })
