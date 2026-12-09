import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { createSendQueue } from "../src/features/messages/lib/send-queue"

/**
 * CB-71 AC-03, composer side: Use puts the draft in the textarea (it never
 * sends), and the send that realizes it carries `aiDraftResolution`, with
 * `used` when the text went out untouched and `edited` once the agent changed
 * it. The draft row itself is resolved by the server against the created
 * message id — see `packages/business/src/message/create-outgoing.ts`.
 */

vi.mock("@inboxos.io/ui/hooks/use-touch-device", () => ({
  useIsTouchDevice: () => false,
}))

vi.mock("@/lib/auth/auth-client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}))

vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isExecuting: false }),
}))

vi.mock("@next-safe-action/adapter-react-hook-form/hooks", () => ({
  useHookFormAction: (
    _action: unknown,
    _resolver: unknown,
    options: { formProps: { defaultValues: Record<string, unknown> } },
  ) => {
    const form = useForm({
      defaultValues: options.formProps.defaultValues,
      mode: "onChange",
    })
    return {
      form,
      handleSubmitWithAction: vi.fn(),
      resetFormAndAction: vi.fn(),
    }
  },
}))

vi.mock("@/features/conversations/hooks/use-thread-control", () => ({
  useThreadControl: () => null,
}))
vi.mock("@/features/conversations/actions/disable-bot.action", () => ({
  disableBotAction: { bind: () => "disable-bot" },
}))
vi.mock("@/features/messages/actions/create-message.action", () => ({
  createMessageAction: { bind: () => "create-message" },
}))
vi.mock("@/features/messages/components/input-menu", () => ({
  InputMenu: () => null,
}))
vi.mock("@/features/messages/components/file-upload", () => ({
  FileUploadPreview: () => null,
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))
vi.mock("@/features/saved-replies/quick-replies-popover", () => ({
  QuickRepliesPopover: ({ children }: { children: ReactNode }) => children,
}))
vi.mock("@/features/inboxes/components/inbox-icon", () => ({
  InboxIcon: () => null,
}))
vi.mock(
  "@/features/messages/components/thread-control-locked-composer",
  () => ({ ThreadControlLockedComposer: () => null }),
)
vi.mock("@/features/messages/components/send-queue-notice", () => ({
  SendQueueNotice: () => null,
}))

const state = vi.hoisted(() => ({ latestDraft: null as unknown }))

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: string[] }) => ({
    data: options.queryKey[0] === "latestDraft" ? state.latestDraft : [],
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}))

const clientMocks = vi.hoisted(() => ({
  markDraft: vi.fn(async () => ({})),
}))
vi.mock("@/lib/orpc/orpc", () => ({ client: { aiPauseAPIs: clientMocks } }))

const queryOptions = (key: string) => (options: Record<string, unknown>) => ({
  queryKey: [key],
  ...options,
})
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    aiPauseAPIs: {
      key: () => ["aiPause"],
      getLatestDraft: { queryOptions: queryOptions("latestDraft") },
    },
    aiAgentsAPI: { listAIAgentsAPI: { queryOptions: queryOptions("agents") } },
  },
}))

const storeState = {
  appendMessage: vi.fn(),
  updateConversationViaMessage: vi.fn(),
  updateConversation: vi.fn(),
  setReplyToMessage: vi.fn(),
  replyToMessage: null,
  isPrivateReply: false,
  messages: [],
  markMessageFailed: vi.fn(),
  markMessagesDeleted: vi.fn(),
  sendQueues: {},
  updateSendQueue: vi.fn(),
  activeConversationId: "conv-1",
  conversations: [
    {
      id: "conv-1",
      workspaceId: "ws-1",
      sourceId: null,
      contactInboxes: [
        {
          id: "ci-1",
          inboxId: "3",
          channel: "webchat",
          lastIncomingMessageAt: new Date(),
        },
      ],
    },
  ],
}
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (value: typeof storeState) => unknown) =>
    selector(storeState),
}))

const { MessageInput } = await import(
  "@/features/messages/components/message-input"
)

const DRAFT_TEXT = "Chào anh, em có thể giúp gì ạ?"

const latestDraft = () => ({
  draft: {
    id: "123",
    conversationId: "conv-1",
    triggerMessageId: "42",
    content: DRAFT_TEXT,
    status: "pending",
    skipReason: null,
    reason: "ai_paused",
    sentMessageId: null,
    aiAgentId: null,
    createdAt: new Date("2026-01-05T09:00:00Z"),
    resolvedAt: null,
  },
})

/** The input the composer handed to the send queue on its last submit. */
const lastQueuedInput = () => {
  const [, updater] = storeState.updateSendQueue.mock.calls.at(-1) ?? []
  const queue = updater(createSendQueue())
  return queue.waiting[0]?.input
}

describe("MessageInput — AI draft", () => {
  let container: HTMLDivElement
  let root: Root

  const button = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === label,
    )
  const textarea = () => container.querySelector("textarea")
  const submit = () => {
    act(() => {
      // Enter in the composer is the real send path (`onKeyDown` → sendMessage).
      textarea()?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }),
      )
    })
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    storeState.updateSendQueue.mockClear()
    storeState.appendMessage.mockClear()
    state.latestDraft = latestDraft()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <MessageInput />
        </NextIntlClientProvider>,
      )
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("Use fills the composer and sends the draft as used", () => {
    act(() => {
      button("Use")?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(textarea()?.value).toBe(DRAFT_TEXT)

    submit()

    expect(storeState.appendMessage).toHaveBeenCalled()
    expect(lastQueuedInput()?.aiDraftResolution).toEqual({
      draftId: "123",
      status: "used",
    })
  })

  test("a draft edited before sending is attributed as edited", () => {
    act(() => {
      button("Use")?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    act(() => {
      const field = textarea()
      if (!field) {
        return
      }
      // React tracks the controlled value internally; the native setter is
      // what makes the following `input` event look like a real keystroke.
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set
      setValue?.call(field, `${DRAFT_TEXT} Anh cần thêm gì không?`)
      field.dispatchEvent(new Event("input", { bubbles: true }))
    })

    submit()

    expect(lastQueuedInput()?.aiDraftResolution).toEqual({
      draftId: "123",
      status: "edited",
    })
  })
})
